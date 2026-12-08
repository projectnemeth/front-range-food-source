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
} from "../tools/print-bridge/bridge.mjs";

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
