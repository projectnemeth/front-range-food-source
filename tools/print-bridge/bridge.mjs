#!/usr/bin/env node
// FRFS print bridge: runs on the packing computer (Mac or Windows) in place of PrintNode.
//
// It asks the hosted pickup app for labels over HTTPS (outbound only, so no router or
// firewall changes), checks the Zebra is ready, sends the ZPL to the printer on port 9100
// and reports what happened. It never resends a label on its own: anything uncertain is
// reported as "unknown" so staff check the printer and reprint on purpose.
//
// No dependencies beyond Node 20+. On Windows it ships with the official node.exe
// (tools/print-bridge/windows). Configuration is a JSON file:
//   { "appUrl": "https://…", "secret": "…", "printerHost": "10.0.0.5", "printerPort": 9100 }
// Household names are never logged.
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
} from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

export const VERSION = "print-bridge-2026-12-23.1";
const HEARTBEAT_MS = 30000;
const IDLE_MS = 60000;
// While a pickup event is open the bridge asks for a label every few seconds. Each ask
// returns at once: a request held open on the server is billed by Vercel for every second
// it waits, so a long poll kept a function busy around the clock while an event was open.
// The app says how soon to ask again (`pollMs`): quickly around a pickup date, slowly on
// other days. This is the pace when it doesn't say.
const POLL_MS = 3000;

/** How long to wait before asking again: at once after a label, slowly with no event open. */
export function nextClaimDelay(answer) {
  if (answer.job) return 0;
  if (answer.idle) return IDLE_MS;
  return Number.isFinite(answer.pollMs)
    ? Math.min(Math.max(answer.pollMs, 1000), IDLE_MS)
    : POLL_MS;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let logFile = null;
const log = (...parts) => {
  const line = [new Date().toISOString(), ...parts].join(" ");
  if (!logFile) return console.log(line);
  try {
    appendFileSync(logFile, line + "\r\n");
  } catch {
    console.log(line);
  }
};

/** Sends log lines to a file, starting a fresh one when the old one passes 5 MB. */
export function logToFile(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  try {
    if (statSync(file).size > 5 * 1024 * 1024) renameSync(file, file + ".old");
  } catch {}
  logFile = file;
}

/** Where the settings live when no --config is given. */
export function defaultConfigPath(
  platform = process.platform,
  env = process.env,
) {
  if (platform === "win32")
    return path.win32.join(
      env.ProgramData || "C:\\ProgramData",
      "frfs-print-bridge",
      "config.json",
    );
  return path.join(
    os.homedir(),
    "Library/Application Support/frfs-print-bridge/config.json",
  );
}

/** Why a call failed, including the network cause `fetch` hides in `cause`. */
export function describeError(e) {
  const cause = e?.cause?.code || e?.cause?.message;
  return cause && cause !== e.message
    ? `${e.message} (${cause})`
    : String(e?.message);
}

/**
 * Windows has no `caffeinate`: keep-awake.ps1, beside this file, asks Windows not to
 * sleep and waits on the bridge's stdin pipe, so it ends when that pipe closes or the
 * bridge exits. The display may still turn off; only sleep is blocked.
 */
export function keepWindowsAwake(
  spawnImpl = spawn,
  script = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "keep-awake.ps1",
  ),
) {
  try {
    const child = spawnImpl(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script,
      ],
      { stdio: ["pipe", "ignore", "ignore"], windowsHide: true },
    );
    child.stdin?.on("error", () => {});
    child.on("error", (e) => log("could not keep the PC awake:", e.message));
    child.on("exit", (code) => {
      if (code) log(`could not keep the PC awake (PowerShell exited ${code}).`);
    });
    return child;
  } catch (e) {
    log("could not keep the PC awake:", e.message);
    return null;
  }
}

/**
 * Holds off sleep only while a pickup event is open, so the PC can sleep normally on
 * other days. If the keep-awake stops during a pickup it is started again, at most once
 * every 5 minutes, so a failing one doesn't fill the log.
 */
export function awakeSwitch(
  start = keepWindowsAwake,
  nowMs = () => Date.now(),
) {
  let child = null,
    startedAt = 0,
    dead = false;
  const RETRY_MS = 5 * 60000;
  return {
    on() {
      if (child && !dead) return;
      if (child && nowMs() - startedAt < RETRY_MS) return;
      startedAt = nowMs();
      dead = false;
      child = start() || null;
      if (!child) {
        child = {};
        dead = true;
      } else child.on?.("exit", () => (dead = true));
    },
    off() {
      // Closing its input lets the script end; killing it makes sure the request is gone.
      child?.stdin?.end?.();
      if (!dead) child?.kill?.();
      child = null;
      dead = false;
    },
  };
}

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
      reason: "The packing computer collected this label too late to print it.",
    };
  return withPrinter(async () => {
    const status = await queryStatus(config);
    if (!status.ok) return { outcome: "failed", reason: status.detail };
    return sendRaw(config, job.zpl);
  });
}

export function loadConfig(file) {
  // Windows editors often save JSON with a byte-order mark; JSON.parse rejects it.
  const config = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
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
  const awake = process.platform === "win32" ? awakeSwitch() : null;
  log(
    `${VERSION} starting: app ${config.appUrl}, printer ${config.printerHost}:${config.printerPort}`,
  );

  const beat = async () => {
    const printer = await withPrinter(() => queryStatus(config));
    try {
      await call({ op: "heartbeat", version: VERSION, host, printer }, 15000);
    } catch (e) {
      log("heartbeat failed:", describeError(e));
    }
  };
  await beat();
  setInterval(beat, HEARTBEAT_MS);

  let backoff = 5000;
  for (;;) {
    let answer;
    try {
      answer = await call({ op: "claim", waitMs: 0 }, 15000);
      backoff = 5000;
    } catch (e) {
      log("could not reach the app:", describeError(e));
      if (e.status === 401)
        log("the secret does not match PICKUP_BRIDGE_SECRET in Vercel.");
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 60000);
      continue;
    }
    if (answer.idle) awake?.off();
    else awake?.on();
    if (answer.job) {
      const job = answer.job;
      const result = await printJob(job, config, withPrinter);
      const sent = await report(call, job, result);
      log(
        `label ${job.id.slice(0, 8)}: ${result.outcome}${result.reason ? ` (${result.reason})` : ""}${sent ? "" : " (result not recorded)"}`,
      );
    }
    const delay = nextClaimDelay(answer);
    if (delay) await sleep(delay);
  }
}

/**
 * Setup aid: checks the settings, the printer, and that the app accepts the secret.
 * Exit codes: 0 all good, 1 settings unreadable, 2 printer not ready, 3 app or secret.
 */
export async function check(file, fetchImpl = fetch, print = console.log) {
  let config;
  try {
    config = loadConfig(file);
  } catch (e) {
    print(`The settings in ${file} can't be used: ${e.message}`);
    return 1;
  }
  const printer = await queryStatus(config);
  print(printer.detail);
  try {
    await client(config, fetchImpl)(
      {
        op: "heartbeat",
        // Marked, so a setup check is easy to tell apart from the running bridge.
        version: VERSION + "-check",
        host: os.hostname().replace(/\.local$/, ""),
        printer,
      },
      15000,
    );
    print(`The app at ${config.appUrl} accepted the bridge secret.`);
  } catch (e) {
    print(
      e.status === 401
        ? "The app rejected the bridge secret: it does not match PICKUP_BRIDGE_SECRET in Vercel."
        : `Couldn't reach the app at ${config.appUrl}: ${describeError(e)}`,
    );
    return 3;
  }
  return printer.ok ? 0 : 2;
}

/** Command line: [--config file] [--log file] [--check]. */
export async function main(args = process.argv.slice(2)) {
  const value = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const file =
    value("--config") || process.env.FRFS_BRIDGE_CONFIG || defaultConfigPath();
  if (args.includes("--check")) return check(file);
  if (value("--log")) logToFile(value("--log"));
  // Under Task Scheduler there is no console: make sure a crash reaches the log file.
  const crashed = (e) => {
    log("crashed:", e?.stack || String(e));
    process.exit(1);
  };
  process.on("uncaughtException", crashed);
  process.on("unhandledRejection", crashed);
  try {
    await run(loadConfig(file));
  } catch (e) {
    log("stopped:", e.message);
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().then((code) => code && process.exit(code));
