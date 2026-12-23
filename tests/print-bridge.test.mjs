import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import {
  parseHostStatus,
  queryStatus,
  sendRaw,
  printJob,
  printerLock,
  report,
  defaultConfigPath,
  keepWindowsAwake,
  loadConfig,
  check,
  awakeSwitch,
  describeError,
  nextClaimDelay,
  VERSION,
} from "../tools/print-bridge/bridge.mjs";
import { BRIDGE_MIN_VERSION } from "../src/lib/pickup/bridge.ts";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";

const status = ({ paperOut = 0, paused = 0, headUp = 0 } = {}) =>
  `\x02030,${paperOut},${paused},1245,000,0,0,0,000,0,0,0\x03\r\n` +
  `\x02001,0,${headUp},0,0,2,6,0,00000000,1,000\x03\r\n` +
  `\x021234,0\x03\r\n`;

/** A pretend Zebra: answers ~HS and records any label sent to it. */
async function fakePrinter(reply = status()) {
  const labels = [];
  const server = net.createServer((socket) => {
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk;
      if (data.includes("~HS")) socket.write(reply);
    });
    socket.on("end", () => {
      if (!data.includes("~HS")) labels.push(data);
      socket.end();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const config = {
    printerHost: "127.0.0.1",
    printerPort: server.address().port,
  };
  return { config, labels, close: () => server.close() };
}
const job = (extra = {}) => ({
  id: "a".repeat(64),
  claimId: "00000000-0000-4000-8000-000000000000",
  zpl: "^XA^FDTest^FS^XZ",
  notAfter: new Date(Date.now() + 60000).toISOString(),
  ...extra,
});

test("reads Zebra host status flags into a fix a volunteer can act on", () => {
  assert.deepEqual(parseHostStatus(status()), {
    ok: true,
    detail: "Label printer ready.",
  });
  assert.match(
    parseHostStatus(status({ paperOut: 1 })).detail,
    /out of labels/,
  );
  assert.match(parseHostStatus(status({ headUp: 1 })).detail, /lid is open/);
  assert.match(parseHostStatus(status({ paused: 1 })).detail, /paused/);
  assert.equal(parseHostStatus("garbage").ok, false);
});

test("prints a label to a ready printer and checks status first", async () => {
  const printer = await fakePrinter();
  try {
    assert.equal((await queryStatus(printer.config)).ok, true);
    const result = await printJob(job(), printer.config, printerLock());
    assert.deepEqual(result, { outcome: "printed" });
    assert.deepEqual(printer.labels, ["^XA^FDTest^FS^XZ"]);
  } finally {
    printer.close();
  }
});

test("never sends a label to a printer that is out of labels", async () => {
  const printer = await fakePrinter(status({ paperOut: 1 }));
  try {
    const result = await printJob(job(), printer.config, printerLock());
    assert.equal(result.outcome, "failed");
    assert.match(result.reason, /out of labels/);
    assert.deepEqual(printer.labels, []);
  } finally {
    printer.close();
  }
});

test("a label collected too late is refused, not printed", async () => {
  const printer = await fakePrinter();
  try {
    const result = await printJob(
      job({ notAfter: new Date(Date.now() - 1000).toISOString() }),
      printer.config,
      printerLock(),
    );
    assert.equal(result.outcome, "failed");
    assert.deepEqual(printer.labels, []);
  } finally {
    printer.close();
  }
});

test("an unreachable printer fails with the address to check", async () => {
  const server = net.createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  await new Promise((r) => server.close(r));
  const config = { printerHost: "127.0.0.1", printerPort: port };
  assert.match((await queryStatus(config)).detail, /127\.0\.0\.1/);
  const sent = await sendRaw(config, "^XA^XZ");
  assert.equal(sent.outcome, "failed");
  assert.match(sent.reason, /Couldn't reach the label printer/);
});

test("a connection that breaks part way is reported as unknown", async () => {
  const server = net.createServer((socket) => socket.destroy());
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const config = {
    printerHost: "127.0.0.1",
    printerPort: server.address().port,
  };
  try {
    // A large label so the reset arrives before everything is handed over.
    const result = await sendRaw(config, "^XA" + "x".repeat(4_000_000) + "^XZ");
    assert.equal(result.outcome, "unknown");
  } finally {
    server.close();
  }
});

test("the printer lock runs one conversation at a time", async () => {
  const lock = printerLock();
  const order = [];
  await Promise.all([
    lock(async () => {
      order.push("a start");
      await new Promise((r) => setTimeout(r, 20));
      order.push("a end");
    }),
    lock(async () => order.push("b")),
  ]);
  assert.deepEqual(order, ["a start", "a end", "b"]);
});

test("results are retried when the app is unreachable, but not after a 409", async () => {
  let calls = 0;
  const flaky = async () => {
    if (++calls < 3) throw Object.assign(new Error("offline"), {});
    return { ok: true };
  };
  assert.equal(
    await report(flaky, job(), { outcome: "printed" }, async () => {}),
    true,
  );
  assert.equal(calls, 3);
  let conflicts = 0;
  const answered = async () => {
    conflicts++;
    throw Object.assign(new Error("gone"), { status: 409 });
  };
  assert.equal(
    await report(answered, job(), { outcome: "printed" }, async () => {}),
    false,
  );
  assert.equal(conflicts, 1);
});

test("keeps its settings in the usual place on Windows and on a Mac", () => {
  assert.equal(
    defaultConfigPath("win32", { ProgramData: "D:\\Data" }),
    "D:\\Data\\frfs-print-bridge\\config.json",
  );
  assert.equal(
    defaultConfigPath("win32", {}),
    "C:\\ProgramData\\frfs-print-bridge\\config.json",
  );
  assert.match(
    defaultConfigPath("darwin", {}),
    /Library\/Application Support\/frfs-print-bridge\/config\.json$/,
  );
});

test("reads a settings file saved with a Windows byte-order mark", () => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-"));
  const file = join(dir, "config.json");
  writeFileSync(
    file,
    "\uFEFF" +
      JSON.stringify({
        appUrl: "https://app.example.org",
        secret: "s".repeat(64),
        printerHost: "10.0.0.5",
      }),
  );
  assert.deepEqual(loadConfig(file), {
    appUrl: "https://app.example.org",
    secret: "s".repeat(64),
    printerHost: "10.0.0.5",
    printerPort: 9100,
  });
});

const configFile = (extra) => {
  const file = join(mkdtempSync(join(tmpdir(), "bridge-")), "config.json");
  writeFileSync(
    file,
    JSON.stringify({
      appUrl: "https://app.example.org",
      secret: "s".repeat(64),
      ...extra,
    }),
  );
  return file;
};
const answer =
  (status, body = {}) =>
  async () =>
    new Response(JSON.stringify(body), { status });

test("--check tests the printer and the secret, with a code setup can act on", async () => {
  const ready = await fakePrinter();
  const empty = await fakePrinter(status({ paperOut: 1 }));
  try {
    const lines = [];
    const print = (line) => lines.push(line);
    const sent = [];
    const recordingApp = async (url, init) => {
      sent.push({
        url,
        auth: init.headers.Authorization,
        body: JSON.parse(init.body),
      });
      return new Response('{"ok":true}', { status: 200 });
    };
    assert.equal(await check(configFile(ready.config), recordingApp, print), 0);
    assert.equal(sent[0].url, "https://app.example.org/api/pickup/bridge");
    assert.equal(sent[0].auth, "Bearer " + "s".repeat(64));
    assert.equal(sent[0].body.op, "heartbeat");
    assert.match(sent[0].body.version, /-check$/);
    assert.match(lines.join("\n"), /accepted the bridge secret/);

    lines.length = 0;
    assert.equal(await check(configFile(empty.config), answer(200), print), 2);
    assert.match(lines.join("\n"), /out of labels/);

    lines.length = 0;
    assert.equal(
      await check(
        configFile(ready.config),
        answer(401, { error: "no" }),
        print,
      ),
      3,
    );
    assert.match(lines.join("\n"), /does not match PICKUP_BRIDGE_SECRET/);

    lines.length = 0;
    assert.equal(
      await check(
        configFile({ ...ready.config, appUrl: "http://example.org" }),
        answer(200),
        print,
      ),
      1,
    );
    assert.match(lines.join("\n"), /can't be used: appUrl must use https/);
  } finally {
    ready.close();
    empty.close();
  }
});

test("network failures name their cause in the log", () => {
  const e = new TypeError("fetch failed", {
    cause: Object.assign(new Error("x"), {
      code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    }),
  });
  assert.equal(
    describeError(e),
    "fetch failed (UNABLE_TO_GET_ISSUER_CERT_LOCALLY)",
  );
  assert.equal(
    describeError(new Error("App answered 500")),
    "App answered 500",
  );
});

test("on Windows, a hidden PowerShell holds off sleep until the bridge lets go", () => {
  const calls = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new EventEmitter(),
  });
  keepWindowsAwake((cmd, args, options) => {
    calls.push({ cmd, args, options });
    return child;
  }, "C:\\ProgramData\\frfs-print-bridge\\keep-awake.ps1");
  const [{ cmd, args, options }] = calls;
  assert.equal(cmd, "powershell.exe");
  assert.deepEqual(args.slice(-2), [
    "-File",
    "C:\\ProgramData\\frfs-print-bridge\\keep-awake.ps1",
  ]);
  assert.equal(options.windowsHide, true);
  assert.equal(options.stdio[0], "pipe");
});

test("the PC is kept awake only while a pickup is open", () => {
  let now = 0;
  const children = [];
  const awake = awakeSwitch(
    () => {
      const child = Object.assign(new EventEmitter(), {
        ended: false,
        killed: false,
        stdin: { end: () => (child.ended = true) },
        kill: () => (child.killed = true),
      });
      children.push(child);
      return child;
    },
    () => now,
  );
  awake.on();
  awake.on();
  assert.equal(children.length, 1);
  awake.off();
  assert.deepEqual([children[0].ended, children[0].killed], [true, true]);
  awake.off();
  awake.on();
  assert.equal(children.length, 2);
  // If it stops during a pickup it is started again, but at most every 5 minutes.
  children[1].emit("exit", 1);
  now += 60000;
  awake.on();
  assert.equal(children.length, 2);
  now += 5 * 60000;
  awake.on();
  assert.equal(children.length, 3);
  // A keep-awake that could not start at all follows the same rule.
  let tries = 0;
  const failing = awakeSwitch(
    () => {
      tries++;
      return null;
    },
    () => now,
  );
  failing.on();
  failing.on();
  assert.equal(tries, 1);
  now += 5 * 60000;
  failing.on();
  assert.equal(tries, 2);
});

test("asks for labels every few seconds while an event is open, and never long-polls", () => {
  assert.equal(nextClaimDelay({ job: { id: "x" }, idle: false }), 0);
  assert.equal(nextClaimDelay({ job: null, idle: false }), 3000);
  assert.equal(nextClaimDelay({ job: null, idle: true }), 60000);
  // The app sets the pace, within limits.
  assert.equal(nextClaimDelay({ job: null, idle: false, pollMs: 20000 }), 20000);
  assert.equal(nextClaimDelay({ job: null, idle: false, pollMs: 0 }), 1000);
  assert.equal(nextClaimDelay({ job: null, idle: false, pollMs: 1e9 }), 60000);
  assert.equal(nextClaimDelay({ job: { id: "x" }, pollMs: 20000 }), 0);
  assert.equal(nextClaimDelay({ job: null, idle: true, pollMs: 3000 }), 60000);
  assert.ok(
    VERSION.localeCompare(BRIDGE_MIN_VERSION, "en", { numeric: true }) >= 0,
    "the bridge is at least the version the setup check asks for",
  );
});
