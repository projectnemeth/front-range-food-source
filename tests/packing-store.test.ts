import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, getDoc } from "firebase/firestore";
import { NextRequest } from "next/server";
import headers from "../src/lib/fulfillment/form-response-headers.json";
import { adminAuth, adminDb } from "../src/lib/firebase-admin";
import { createPairing, deviceCookie, pairDevice } from "../src/lib/pickup/auth";
import { POST as login } from "../src/app/api/pickup/session/route";
import { GET, POST } from "../src/app/api/packing/route";
import { GET as print } from "../src/app/packing/print/route";

// Fictional households only. Runs against the Firestore and Auth emulators.
let env: RulesTestEnvironment;
let coordinator = "";
let tablet = "";

const req = (method: "GET" | "POST", path: string, cookie: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { Origin: "http://localhost", "Content-Type": "application/json", Cookie: cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const row = (rowNumber: number, overrides: Record<number, string>) => {
  const cells = Array<string>(39).fill("");
  cells[0] = "12/8/2026 10:00:00";
  for (const [i, v] of Object.entries(overrides)) cells[Number(i)] = v;
  return { rowNumber, cells };
};
const importBody = (rows: ReturnType<typeof row>[]) => ({
  action: "import",
  pickupDate: "2026-12-19",
  headers,
  rows,
});
const rows = () => [
  row(2, { 1: "0101", 2: "Zed Fictional", 3: "PRIVATE ADDRESS", 6: "PRIVATE PHONE", 23: "Rice/arroz, Tuna/Atún", 27: "Milk", 32: "Beef" }),
  row(3, { 1: "0102", 2: "Ana Example", 19: "Diapers/ Pañales", 21: "4", 23: "Ramen", 26: "Juice" }),
];

before(async () => {
  assert.equal(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, "demo-food-source");
  env = await initializeTestEnvironment({
    projectId: "demo-food-source",
    firestore: { host: "127.0.0.1", port: 8080, rules: readFileSync("firestore.rules", "utf8") },
  });
  process.env.PICKUP_HOSTED_ENABLED = "true";
});

after(async () => {
  await env.cleanup();
  await adminDb.terminate();
});

beforeEach(async () => {
  process.env.PACKING_ENABLED = "true";
  await env.clearFirestore();
  const email = "packing-admin@example.test", password = "FictionalPassword123!";
  try {
    await adminAuth.createUser({ uid: "packing-admin", email, password, emailVerified: true });
  } catch {}
  await adminDb.doc("users/packing-admin").set({ role: "ADMIN" });
  const signed = await fetch(
    "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }) },
  );
  const token = (await signed.json()).idToken;
  const response = await login(
    new NextRequest("http://localhost/api/pickup/session", {
      method: "POST",
      headers: { origin: "http://localhost", "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify({ action: "login" }),
    }),
  );
  assert.equal(response.status, 200, await response.clone().text());
  coordinator = response.headers.get("set-cookie")!.split(";")[0];
  const pairing = await createPairing("Packing iPad", { id: "user:packing-admin", admin: true });
  const session = await pairDevice(pairing.code, req("POST", "/api/pickup", ""));
  tablet = `${deviceCookie()}=${session.credential}`;
});

test("coordinator imports, tablet packs, summary and print reflect it", async () => {
  // Only a coordinator may import.
  assert.equal((await POST(req("POST", "/api/packing", tablet, importBody(rows())))).status, 401);
  const imported = await POST(req("POST", "/api/packing", coordinator, importBody(rows())));
  assert.equal(imported.status, 200, await imported.clone().text());
  assert.deepEqual(await imported.json(), { added: 2, updated: 0, changedAfterPacking: 0, unchanged: 0, missing: 0, families: 2 });

  const stored = (await adminDb.collection("packingOrders").get()).docs.map((d) => d.data());
  assert.equal(JSON.stringify(stored).includes("PRIVATE"), false);

  let summary = await (await GET(req("GET", "/api/packing?view=summary&date=2026-12-19", coordinator))).json();
  assert.deepEqual(summary.orders.map((o: { name: string }) => o.name), ["Ana Example", "Zed Fictional"]);
  assert.equal(summary.packed, 0);
  assert.deepEqual(summary.totals[0], { heading: "Row 2: baby", items: [{ name: "Diapers", families: 1 }] });
  // A tablet can't read the coordinator summary.
  assert.equal((await GET(req("GET", "/api/packing?view=summary&date=2026-12-19", tablet))).status, 401);

  const zed = summary.orders.find((o: { name: string }) => o.name === "Zed Fictional");
  const order = await (await GET(req("GET", `/api/packing?code=${zed.code.toLowerCase()}`, tablet))).json();
  assert.equal(order.name, "Zed Fictional");
  assert.deepEqual(order.dry, [
    { heading: "Row 2: pantry", items: [{ key: "0:0", name: "Rice", unrecognized: false }, { key: "0:1", name: "Tuna", unrecognized: false }] },
  ]);
  assert.deepEqual(order.saturday, { fresh: 1, frozen: 1 });

  const start = await POST(req("POST", "/api/packing", tablet, { action: "start", code: zed.code, packer: "Pat Packer" }));
  assert.equal(start.status, 200);
  assert.equal((await POST(req("POST", "/api/packing", tablet, { action: "finish", code: zed.code, packer: "Pat", boxes: 2, ticked: [] }))).status, 400);
  const done = await POST(req("POST", "/api/packing", tablet, { action: "finish", code: zed.code, packer: "Pat Packer", boxes: 2, ticked: ["0:0"] }));
  assert.equal(done.status, 200, await done.clone().text());
  const record = await done.json();
  assert.deepEqual([record.by, record.boxes, record.unticked, record.device], ["Pat Packer", 2, ["Tuna"], "Packing iPad"]);

  summary = await (await GET(req("GET", "/api/packing?view=summary&date=2026-12-19", coordinator))).json();
  assert.deepEqual([summary.packed, summary.boxes], [1, 2]);

  // Zed changes their order after packing; Ana's response is gone from the file.
  const changed = rows().slice(0, 1);
  changed[0].cells[23] = "Rice/arroz";
  const again = await (await POST(req("POST", "/api/packing", coordinator, importBody(changed)))).json();
  assert.deepEqual(again, { added: 0, updated: 1, changedAfterPacking: 1, unchanged: 0, missing: 1, families: 1 });
  summary = await (await GET(req("GET", "/api/packing?view=summary&date=2026-12-19", coordinator))).json();
  const flagged = Object.fromEntries(
    summary.orders.map((o: { name: string; changedAfterPacking: boolean; missingFromLatestImport: boolean; packed: unknown }) => [o.name, [o.changedAfterPacking, o.missingFromLatestImport, !!o.packed]]),
  );
  assert.deepEqual(flagged, { "Ana Example": [false, true, false], "Zed Fictional": [true, false, true] });
  assert.equal(summary.families, 1);

  // Ana is (back) on the list after a full re-import, packed on paper and recorded
  // by a second iPad user who notes one item left unticked.
  await POST(req("POST", "/api/packing", coordinator, importBody(rows())));
  const ana = summary.orders.find((o: { name: string }) => o.name === "Ana Example");
  const anaOrder = await (await GET(req("GET", `/api/packing?code=${ana.code}`, tablet))).json();
  const babyKey = anaOrder.dry[0].items[0].key;
  const paper = await POST(
    req("POST", "/api/packing", tablet, { action: "paper", code: ana.code, packer: "M.", recordedBy: "Sam Scanner", boxes: 3, unticked: [babyKey] }),
  );
  assert.equal(paper.status, 200, await paper.clone().text());
  // The coordinator page records one without naming a recorder; its sign-in is used.
  const marked = await POST(req("POST", "/api/packing", coordinator, { action: "paper", code: zed.code, packer: "", boxes: 1, unticked: [] }));
  assert.equal(marked.status, 200, await marked.clone().text());
  summary = await (await GET(req("GET", "/api/packing?view=summary&date=2026-12-19", coordinator))).json();
  const packed = Object.fromEntries(summary.orders.map((o: { name: string; packed: unknown }) => [o.name, o.packed]));
  assert.deepEqual(
    [packed["Ana Example"].by, packed["Ana Example"].boxes, packed["Ana Example"].method, packed["Ana Example"].recordedBy, packed["Ana Example"].unticked],
    ["M.", 3, "paper", "Sam Scanner", ["Diapers"]],
  );
  assert.deepEqual(
    [packed["Zed Fictional"].by, packed["Zed Fictional"].method, packed["Zed Fictional"].recordedBy],
    ["On paper", "paper", "packing-admin@example.test"],
  );
  assert.equal(packed["Zed Fictional"].unticked.length, 0);

  // Print: coordinator only, current orders only.
  await POST(req("POST", "/api/packing", coordinator, importBody(changed)));
  const page = await print(req("GET", "/packing/print?date=2026-12-19&layout=B", coordinator));
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes("Zed Fictional"));
  assert.equal(html.includes("Ana Example"), false);
  assert.ok(html.includes(`http://localhost/pack?c=${zed.code}`) || html.includes("<svg"));
  const denied = await print(req("GET", "/packing/print?date=2026-12-19", tablet));
  assert.equal(denied.status, 307);
});

test("switched off by default, cross-site posts refused, clients can't read orders", async () => {
  await POST(req("POST", "/api/packing", coordinator, importBody(rows())));
  const cross = new NextRequest("http://localhost/api/packing", {
    method: "POST",
    headers: { Origin: "https://elsewhere.test", "Content-Type": "application/json", Cookie: coordinator },
    body: JSON.stringify(importBody(rows())),
  });
  assert.equal((await POST(cross)).status, 403);
  const [first] = (await adminDb.collection("packingOrders").limit(1).get()).docs;
  await assertFails(getDoc(doc(env.authenticatedContext("packing-admin").firestore(), `packingOrders/${first.id}`)));
  delete process.env.PACKING_ENABLED;
  assert.equal((await GET(req("GET", `/api/packing?code=${first.id}`, tablet))).status, 404);
  assert.equal((await print(req("GET", "/packing/print?date=2026-12-19", coordinator))).status, 404);
});
