import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import {
  newestPickupEvents,
  pickupTabDate,
  pickupYear,
  dateForPickup,
} from "../src/lib/pickup/event-order";
const script = readFileSync("public/pickup-outbox.js", "utf8");
const request = {
  id: "household",
  action: "checkin",
  token: "original-token-1234",
  arrival: { number: "007", line: "blue" },
};
const context = {
  eventId: "november",
  eventLabel: "11/21/26",
  name: "Test Household",
};
const ack = {
  checkedInAt: "2026-11-21T18:00:00Z",
  arrival: request.arrival,
  job: { id: "one-label" },
};
function fixture() {
  const data = new Map();
  let connected = false,
    clock = 1000000,
    failStorage = false;
  const attempts: unknown[] = [];
  let transport = async (_method: string, input: unknown) => {
    attempts.push(structuredClone(input));
    return ack;
  };
  const storage = {
    list: async () => structuredClone([...data.values()]),
    put: async (entry: { token: string }) => {
      if (failStorage) throw Error("Disk full");
      data.set(entry.token, structuredClone(entry));
    },
    remove: async (token: string) => {
      data.delete(token);
    },
  };
  const sandbox = vm.createContext({});
  new vm.Script(script).runInContext(sandbox);
  const make = () =>
    sandbox.FrfsOutbox.create({
      storage,
      send: (...args: [string, unknown]) => transport(...args),
      online: () => connected,
      now: () => clock,
    });
  return {
    make,
    data,
    attempts,
    connect: () => {
      connected = true;
    },
    advance: () => {
      clock += 11 * 60 * 1000;
    },
    failStorage: () => {
      failStorage = true;
    },
    transport: (fn: typeof transport) => {
      transport = fn;
    },
  };
}
test("offline intent survives a new client instance, then replays original token exactly once", async () => {
  const f = fixture(),
    client = f.make();
  await client.bind("ipad");
  assert.equal(
    (await client.submit("requestAction", request, context)).queued,
    true,
  );
  assert.equal(f.attempts.length, 0);
  assert.equal(f.data.size, 1);
  const restored = f.make();
  await restored.bind("ipad");
  f.connect();
  await Promise.all([restored.flush(), restored.flush()]);
  assert.equal(f.attempts.length, 1);
  assert.deepEqual(f.attempts[0], request);
  assert.equal(f.data.size, 0);
});
test("lost acknowledgement retains the token and safely retries rather than inventing a new request", async () => {
  const f = fixture(),
    client = f.make();
  await client.bind("ipad");
  f.connect();
  let count = 0;
  f.transport(async (_method, input) => {
    f.attempts.push(structuredClone(input));
    if (++count === 1) throw Error("Wi-Fi lost after send");
    return ack;
  });
  assert.equal(
    (await client.submit("requestAction", request, context)).queued,
    true,
  );
  await client.flush();
  assert.equal(f.attempts.length, 2);
  assert.deepEqual(f.attempts[0], f.attempts[1]);
  assert.equal(f.data.size, 0);
});
test("old intents require review; a different sign-in sends them only after review", async () => {
  const f = fixture(),
    client = f.make();
  await client.bind("ipad");
  await client.submit("requestAction", request, context);
  f.advance();
  f.connect();
  await client.flush();
  assert.equal(f.data.get(request.token).state, "review");
  assert.equal(f.attempts.length, 0);
  const other = f.make();
  await other.bind("another-ipad");
  await other.flush();
  assert.equal(f.attempts.length, 0, "never sent automatically");
  assert.equal(f.data.size, 1);
  await client.retry(request.token);
  assert.equal(f.attempts.length, 1);
  assert.equal(f.data.size, 0);
});
test("a check-in saved before the sign-in changed is adopted on review, not stranded", async () => {
  const f = fixture(),
    coordinator = f.make();
  await coordinator.bind("user:coordinator");
  await coordinator.submit("requestAction", request, context);
  assert.equal(f.data.get(request.token).owner, "user:coordinator");
  // The coordinator session expires; the paired iPad identity takes over.
  const device = f.make();
  await device.bind("device:ipad");
  f.connect();
  await device.flush();
  assert.equal(f.attempts.length, 0, "never sent automatically");
  await assert.rejects(f.make().retry(request.token), /Reconnect/);
  await device.retry(request.token);
  assert.equal(f.attempts.length, 1);
  assert.equal(f.data.size, 0);
  await assert.rejects(device.retry(request.token), /already sent/);
});
test("validation conflicts stop retrying until reviewed and storage failure never sends", async () => {
  const f = fixture(),
    client = f.make();
  await client.bind("ipad");
  f.connect();
  f.transport(async () => {
    throw Object.assign(Error("Registration changed"), { status: 409 });
  });
  await client.submit("requestAction", request, context);
  assert.equal(f.data.get(request.token).state, "review");
  await client.flush();
  assert.equal(f.data.size, 1);
  const g = fixture(),
    broken = g.make();
  await broken.bind("ipad");
  g.connect();
  g.failStorage();
  await assert.rejects(
    broken.submit("requestAction", request, context),
    /Disk full/,
  );
  assert.equal(g.attempts.length, 0);
});
test("walk-up intents retain their event, identity and original token through reconnect", async () => {
  const f = fixture(),
    client = f.make();
  await client.bind("ipad");
  const walkup = {
    ...request,
    eventId: "november",
    name: "Walk Up",
    householdSize: 3,
  };
  await client.submit("addWalkIn", walkup, context);
  f.connect();
  await client.flush();
  assert.deepEqual(f.attempts[0], walkup);
  assert.equal(f.data.size, 0);
});
test("latest dated tab comes first across numeric/month labels and year boundaries", () => {
  const events = ["Oct 17", "11/7/2026", "11/21/26", "1/2/2027", "Notes"].map(
    (label, i) => ({ label, id: String(i), sourceSheetId: i, enabled: true }),
  );
  assert.deepEqual(
    newestPickupEvents(events, 2026).map((e) => e.label),
    ["1/2/2027", "11/21/26", "11/7/2026", "Oct 17", "Notes"],
  );
  assert.equal(pickupTabDate("2/30/26", 2026), -1);
});

test("repeated offline taps for the same household retain the first car and token", async () => {
  const f = fixture(),
    client = f.make();
  await client.bind("ipad");
  await client.submit("requestAction", request, context);
  await client.submit(
    "requestAction",
    {
      ...request,
      token: "second-token-5678",
      arrival: { number: "008", line: "orange" },
    },
    context,
  );
  assert.equal(f.data.size, 1);
  f.connect();
  await client.flush();
  assert.deepEqual(f.attempts[0], request);
});

test("an already supplied box can sync after a long outage without creating a late label", async () => {
  const f = fixture(),
    client = f.make();
  await client.bind("ipad");
  const walkup = {
    ...request,
    eventId: "november",
    name: "Box supplied",
    householdSize: 3,
    print: false,
  };
  await client.submit("addWalkIn", walkup, context);
  f.advance();
  f.connect();
  await client.flush();
  assert.deepEqual(f.attempts[0], walkup);
  assert.equal(f.data.size, 0);
});

test("reviewing a refreshed registration updates its revision and keeps the original idempotency token", async () => {
  const f = fixture(),
    client = f.make();
  await client.bind("ipad");
  f.connect();
  const sent: { revision: number; token: string }[] = [];
  f.transport(async (_method, input) => {
    const value = input as { revision: number; token: string };
    sent.push({ ...value });
    if (value.revision !== 2)
      throw Object.assign(Error("Registration changed"), { status: 409 });
    return ack;
  });
  await client.submit("requestAction", { ...request, revision: 1 }, context);
  assert.equal(f.data.get(request.token).state, "review");
  await client.retry(request.token, { revision: 2 });
  assert.equal(f.data.size, 0);
  assert.deepEqual(
    sent.map((q) => q.revision),
    [1, 2],
  );
  assert.deepEqual(
    sent.map((q) => q.token),
    [request.token, request.token],
  );
});
test("immutable pickup dates prevent yearless historical labels from jumping ahead at New Year", () => {
  const events = [
    {
      id: "old",
      label: "Oct 17",
      pickupDate: "2026-10-17",
      sourceSheetId: 1,
      enabled: true,
    },
    {
      id: "new",
      label: "January pickup",
      pickupDate: "2027-01-02",
      sourceSheetId: 2,
      enabled: true,
    },
  ];
  assert.equal(newestPickupEvents(events, 2027)[0].id, "new");
  assert.equal(newestPickupEvents(events, 2028)[0].id, "new");
});

test("yearless date anchoring uses the Denver year at the UTC year boundary", () => {
  assert.equal(pickupYear(new Date("2027-01-01T01:00:00Z")), 2026);
  assert.equal(pickupYear(new Date("2027-01-01T09:00:00Z")), 2027);
});
test("a yearless tab takes the year of its upcoming pickup, across New Year in either direction", () => {
  const dec = new Date("2026-12-03T18:00:00Z");
  assert.equal(dateForPickup("1/7", dec), "2027-01-07");
  assert.equal(dateForPickup("Jan 7", dec), "2027-01-07");
  assert.equal(dateForPickup("12/20", dec), "2026-12-20");
  assert.equal(dateForPickup("Oct 17", dec), "2026-10-17", "recent past stays");
  const jan = new Date("2027-01-04T18:00:00Z");
  assert.equal(dateForPickup("12/28", jan), "2026-12-28");
  assert.equal(dateForPickup("1/9", jan), "2027-01-09");
  const apr = new Date("2027-04-20T18:00:00Z");
  assert.equal(dateForPickup("Oct 17", apr), "2027-10-17");
  // Explicit years and invalid dates are unaffected.
  assert.equal(dateForPickup("1/7/2026", dec), "2026-01-07");
  assert.equal(
    dateForPickup("2/29", new Date("2027-12-03T18:00:00Z")),
    "2028-02-29",
  );
  assert.equal(dateForPickup("2/30", dec), undefined);
  assert.equal(dateForPickup("Setup", dec), undefined);
});
test("a check-in saved during an in-flight sync pass is sent in the same submit, not left waiting", async () => {
  const f = fixture(),
    client = f.make();
  await client.bind("ipad");
  await client.submit("requestAction", request, context); // offline: saved only
  f.connect();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  f.transport(async (_method, input) => {
    f.attempts.push(structuredClone(input));
    if (f.attempts.length === 1) await gate; // first send is slow
    return ack;
  });
  const background = client.flush(); // timer pass starts with only the first entry
  await new Promise((resolve) => setImmediate(resolve));
  const second = {
    ...request,
    id: "household-2",
    token: "second-token-123456",
  };
  const submitted = client.submit("requestAction", second, context);
  await new Promise((resolve) => setImmediate(resolve));
  release();
  await background;
  const result = await submitted;
  assert.equal(result.queued, undefined);
  assert.equal(result.checkedInAt, ack.checkedInAt);
  assert.deepEqual(
    f.attempts.map((a) => (a as { token: string }).token),
    [request.token, second.token],
  );
  assert.equal(f.data.size, 0);
});
test("attendance retries back off from 30 seconds to at most 15 minutes", async () => {
  const { retryDelay } = await import("../src/lib/pickup/store");
  assert.deepEqual(
    [1, 2, 3, 5, 6, 20].map(retryDelay),
    [30000, 60000, 120000, 480000, 900000, 900000],
  );
});
test("a stranded request that staff already re-entered can be discarded instead of sent", async () => {
  const f = fixture(),
    before = f.make();
  await before.bind("user:coordinator");
  await before.submit("requestAction", request, context);
  const now = f.make();
  await now.bind("device:ipad");
  f.connect();
  await now.flush();
  await now.discard(request.token);
  assert.equal(f.data.size, 0);
  assert.equal(f.attempts.length, 0, "nothing is sent");
  // A request this sign-in is still sending automatically cannot be discarded.
  const g = fixture(),
    own = g.make();
  await own.bind("device:ipad");
  await own.submit("requestAction", request, context);
  assert.equal(g.data.get(request.token).state, "waiting");
  await assert.rejects(own.discard(request.token), /still being sent/);
  assert.equal(g.data.size, 1);
});
