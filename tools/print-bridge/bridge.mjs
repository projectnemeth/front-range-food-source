#!/usr/bin/env node
// FRFS print bridge: runs on the packing Mac in place of PrintNode.
//
// It asks the hosted pickup app for labels over HTTPS (outbound only, so no router or
// firewall changes), checks the Zebra is ready, sends the ZPL to the printer on port 9100
// and reports what happened. It never resends a label on its own: anything uncertain is
// reported as "unknown" so staff check the printer and reprint on purpose.
//
// No dependencies beyond Node 20+. Configuration is a JSON file:
//   { "appUrl": "https://…", "secret": "…", "printerHost": "10.0.0.5", "printerPort": 9100 }
// Household names are never logged.
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const VERSION = "print-bridge-2026-12-07.1";
const HEARTBEAT_MS = 30000;
const IDLE_MS = 60000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...parts) => console.log(new Date().toISOString(), ...parts);

/**
 * Reads a Zebra `~HS` host status reply: three STX…ETX strings of comma-separated flags.
 * Returns whether a label can print now and, if not, what a volunteer should fix.
 */
export function parseHostStatus(raw) {
  const strings = [...String(raw).matchAll(/\x02([^\x03]*)\x03/g)].map((m) =>
    m[1].split(","),
  );
  if (strings.length < 2)
    return {
      ok: false,
      detail:
        "The label printer gave an unreadable status reply. Turn it off and on again.",
    };
  const [one, two] = strings,
    flag = (list, i) => list[i]?.trim() === "1";
  const problems = [];
  if (flag(one, 1)) problems.push("it is out of labels. Load a new roll");
  if (flag(two, 2)) problems.push("its lid is open. Close it");
  if (flag(two, 4) && flag(two, 3))
    problems.push("it is out of ribbon. Load a new ribbon");
  if (flag(one, 2))
    problems.push(
      "it is paused. Press the pause button so the light is steady",
    );
  if (flag(one, 5))
    problems.push("its memory is full. Turn it off and on again");
  if (flag(one, 10) || flag(one, 11))
    problems.push("its print head is too hot or too cold. Let it settle");
  if (problems.length)
    return {
      ok: false,
      detail: `The label printer can't print: ${problems.join("; ")}.`,
    };
  return { ok: true, detail: "Label printer ready." };
}

const unreachable = ({ printerHost, printerPort }) =>
  `Couldn't reach the label printer at ${printerHost}:${printerPort}. Check it is on and connected to the network.`;

/** Asks the printer for its status. Never throws. */
export function queryStatus(config, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let reply = "",
      done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(result);
    };
    const socket = net.connect({
      host: config.printerHost,
      port: config.printerPort,
    });
    socket.setTimeout(timeoutMs, () =>
      finish(
        reply
          ? parseHostStatus(reply)
          : {
              ok: false,
              detail:
                "The label printer accepted a connection but did not answer a status check. Turn it off and on again.",
            },
      ),
    );
    socket.on("connect", () => socket.write("~HS\r\n"));
    socket.on("data", (chunk) => {
      reply += chunk.toString("latin1");
      if ((reply.match(/\x03/g) || []).length >= 3)
        finish(parseHostStatus(reply));
    });
    socket.on("error", () =>
      finish({ ok: false, detail: unreachable(config) }),
    );
    socket.on("close", () =>
      finish(
        reply
          ? parseHostStatus(reply)
          : { ok: false, detail: unreachable(config) },
      ),
    );
  });
}

/**
 * Sends raw ZPL. "printed" means the printer took the whole label and closed the
 * connection cleanly; "failed" means nothing reached it; "unknown" means the connection
 * broke part way, so the label may or may not have printed.
 */
export function sendRaw(config, data, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let connected = false,
      flushed = false,
      broken = false,
      done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(result);
    };
    const partWay = (reason) => ({ outcome: "unknown", reason });
    const socket = net.connect({
      host: config.printerHost,
      port: config.printerPort,
    });
    socket.setTimeout(timeoutMs, () =>
      finish(
        flushed && !broken
          ? // Everything was handed over; this printer just keeps the connection open.
            { outcome: "printed" }
          : connected
            ? partWay(
                "The label printer stopped responding while receiving the label.",
              )
            : { outcome: "failed", reason: unreachable(config) },
      ),
    );
    socket.on("connect", () => {
      connected = true;
      socket.end(data, "utf8", (error) => {
        if (!error) flushed = true;
      });
    });
    socket.on("error", () => {
      broken = true;
      if (!connected)
        finish({ outcome: "failed", reason: unreachable(config) });
    });
    socket.on("close", (hadError) =>
      finish(
        !connected
          ? { outcome: "failed", reason: unreachable(config) }
          : flushed && !hadError && !broken
            ? { outcome: "printed" }
            : partWay(
                "The connection to the label printer broke while sending the label.",
              ),
      ),
    );
  });
}

/** Only one conversation with the printer at a time. */
export function printerLock() {
  let tail = Promise.resolve();
  return (task) => {
    const run = tail.then(task, task);
    tail = run.catch(() => {});
    return run;
  };
}

/** Decides what to do with one collected label and returns the result to report. */
export async function printJob(
  job,
  config,
  withPrinter,
  nowMs = () => Date.now(),
) {
  if (nowMs() > Date.parse(job.notAfter))
    return {
      outcome: "failed",
      reason: "The packing Mac collected this label too late to print it.",
    };
  return withPrinter(async () => {
    const status = await queryStatus(config);
    if (!status.ok) return { outcome: "failed", reason: status.detail };
    return sendRaw(config, job.zpl);
  });
}

export function loadConfig(file) {
  const config = JSON.parse(readFileSync(file, "utf8"));
  const url = new URL(config.appUrl);
  if (
    url.protocol !== "https:" &&
    !["localhost", "127.0.0.1"].includes(url.hostname)
  )
    throw new Error("appUrl must use https.");
  if (typeof config.secret !== "string" || config.secret.length < 32)
    throw new Error("secret must be at least 32 characters.");
  if (typeof config.printerHost !== "string" || !config.printerHost)
    throw new Error("printerHost is required.");
  return {
    appUrl: url.origin,
    secret: config.secret,
    printerHost: config.printerHost,
    printerPort: Number(config.printerPort) || 9100,
  };
}

export function client(config, fetchImpl = fetch) {
  return async function call(body, timeoutMs = 35000) {
    const response = await fetchImpl(config.appUrl + "/api/pickup/bridge", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + config.secret,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `App answered ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return data;
  };
}

/** Reports a result, retrying for about a minute if the app can't be reached. */
export async function report(call, job, result, wait = sleep) {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await call({ op: "result", id: job.id, claimId: job.claimId, ...result });
      return true;
    } catch (e) {
      // 409: the app already has an answer for this label.
      if (e.status === 409 || e.status === 400) return false;
      await wait(Math.min(2000 * 2 ** attempt, 20000));
    }
  }
  return false;
}

export async function run(config) {
  const call = client(config);
  const withPrinter = printerLock();
  const host = os.hostname().replace(/\.local$/, "");
  log(
    `${VERSION} starting: app ${config.appUrl}, printer ${config.printerHost}:${config.printerPort}`,
  );

  const beat = async () => {
    const printer = await withPrinter(() => queryStatus(config));
    try {
      await call({ op: "heartbeat", version: VERSION, host, printer }, 15000);
    } catch (e) {
      log("heartbeat failed:", e.message);
    }
  };
  await beat();
  setInterval(beat, HEARTBEAT_MS);

  let backoff = 5000;
  for (;;) {
    let answer;
    try {
      answer = await call({ op: "claim", waitMs: 20000 });
      backoff = 5000;
    } catch (e) {
      log("could not reach the app:", e.message);
      if (e.status === 401)
        log("the secret does not match PICKUP_BRIDGE_SECRET in Vercel.");
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 60000);
      continue;
    }
    if (answer.job) {
      const job = answer.job;
      const result = await printJob(job, config, withPrinter);
      const sent = await report(call, job, result);
      log(
        `label ${job.id.slice(0, 8)}: ${result.outcome}${result.reason ? ` (${result.reason})` : ""}${sent ? "" : " (result not recorded)"}`,
      );
    } else if (answer.idle) {
      await sleep(IDLE_MS);
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const flag = process.argv.indexOf("--config");
  const file =
    flag > 0
      ? process.argv[flag + 1]
      : process.env.FRFS_BRIDGE_CONFIG ||
        path.join(
          os.homedir(),
          "Library/Application Support/frfs-print-bridge/config.json",
        );
  if (process.argv.includes("--check")) {
    // Setup aid: show what the printer says without contacting the app.
    const config = loadConfig(file);
    console.log((await queryStatus(config)).detail);
  } else {
    run(loadConfig(file)).catch((e) => {
      log("stopped:", e.message);
      process.exit(1);
    });
  }
}
