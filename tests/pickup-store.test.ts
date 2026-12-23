import { LOOKUP_VERSION } from "../src/lib/pickup/dated-attendance";
import { displayGrid, applyCells } from "./helpers/pickup-sheet";
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment,
  assertFails,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { NextRequest } from "next/server";
import { adminDb, adminAuth } from "../src/lib/firebase-admin";
import { PickupStore, printerHealth } from "../src/lib/pickup/store";
import { NoShowStore } from "../src/lib/pickup/no-show";
import { key, normalize, type Registration } from "../src/lib/pickup/model";
import {
  createPairing,
  pairDevice,
  device,
  deviceCookie,
  coordinatorRole,
  coordinatorCookie,
} from "../src/lib/pickup/auth";
import {
  grantCoordinator,
  listCoordinators,
  revokeCoordinator,
} from "../src/lib/pickup/coordinators";
import { POST } from "../src/app/api/pickup/route";
import { POST as bridgePost } from "../src/app/api/pickup/bridge/route";
import { PrintBridge, claimPace } from "../src/lib/pickup/bridge";
import { GET as worker } from "../src/app/api/pickup/worker/route";
let env: RulesTestEnvironment;
const store = new PickupStore(adminDb),
  originalFetch = globalThis.fetch;
const request = (method: string, args: unknown[] = [], cookie = "") =>
  new NextRequest("http://localhost/api/pickup", {
    method: "POST",
    headers: {
      Origin: "http://localhost",
      "Content-Type": "application/json",
      Cookie: cookie,
    },
    body: JSON.stringify({ method, args }),
  });
const registration: Registration = {
  id: "sheet:source:12:R1",
  eventId: "sheet-12",
  sourceKind: "sheets",
  sourceSheetId: 12,
  externalId: "R1",
  revision: 1,
  ...normalize({ name: "Test Household", phone: "No phone", householdSize: 4 }),
};
const action = (extra: object = {}) => ({
  id: registration.id,
  revision: 1,
  action: "checkin" as const,
  copies: 1,
  token: "checkin-request-0001",
  arrival: { number: "007", line: "blue" as const, vehicle: "Green van" },
  ...extra,
});
let sends = 0,
  printMode = "success",
  googleRows: unknown[][] = [],
  putRows: unknown[][] = [],
  failGoogle = false;
let sourceGrid: unknown[][] = [];
let lookupRows: unknown[][] = [];
let lookupExists = false;
const displayed = () => displayGrid(sourceGrid, lookupRows);
let attendanceExists = true;
before(async () => {
  assert.equal(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, "demo-food-source");
  env = await initializeTestEnvironment({
    projectId: "demo-food-source",
    firestore: {
      host: "127.0.0.1",
      port: 8080,
      rules: readFileSync("firestore.rules", "utf8"),
    },
  });
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.PICKUP_GOOGLE_SERVICE_ACCOUNT_KEY = JSON.stringify({
    client_email: "test@example.test",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  });
  process.env.PICKUP_SOURCE_SPREADSHEET_ID = "source";
  process.env.PICKUP_HOSTED_ENABLED = "true";
  process.env.PICKUP_PRINTER_CONFIG = JSON.stringify({
    id: 12,
    dpi: 203,
    widthIn: 3,
    heightIn: 2,
  });
  process.env.PRINTNODE_API_KEY = "fake-print-key";
});
beforeEach(async () => {
  globalThis.fetch = originalFetch;
  await env.clearFirestore();
  sends = 0;
  printMode = "success";
  googleRows = [];
  putRows = [];
  failGoogle = false;
  attendanceExists = true;
  lookupRows = [];
  lookupExists = false;
  sourceGrid = [
    ["", "ID#", "First & Last Name", "Phone Number", "Total in Family"],
    ["today", "R1", "Test Household", "No phone", "4"],
    ["today", "R2", "Second Household", "No phone", "2"],
  ];
  await adminDb.doc(`pickupEvents/${key("sheet-12")}`).set({
    id: "sheet-12",
    label: "Saturday",
    sourceSheetId: 12,
    enabled: true,
  });
  await store.reg(registration.id).set(registration);
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith("https://api.printnode.com/printjobs")) {
      if (init?.method === "POST") {
        sends++;
        if (printMode === "timeout") throw Error("timeout");
        if (printMode === "badKey")
          return Response.json(
            { code: "BadRequest", message: "API Key not found" },
            { status: 401 },
          );
        return Response.json(12345, { status: 201 });
      }
      return Response.json([
        [
          {
            printJobId: 12345,
            state: "done",
            createTimestamp: new Date().toISOString(),
          },
        ],
      ]);
    }
    if (url === "https://oauth2.googleapis.com/token")
      return Response.json({
        access_token: "fake-google-token",
        expires_in: 3600,
      });
    if (url.startsWith("https://sheets.googleapis.com/")) {
      if (failGoogle) return Response.json({}, { status: 503 });
      if (url.endsWith(":batchUpdate") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)),
          replies: unknown[] = [];
        for (const r of body.requests) {
          if (r.addSheet) {
            const lookup =
              r.addSheet.properties.title === "FRFS Attendance Data";
            if (lookup) lookupExists = true;
            else attendanceExists = true;
            replies.push({
              addSheet: {
                properties: {
                  sheetId: lookup ? 100 : 99,
                  gridProperties: {
                    rowCount: 10002,
                    columnCount: lookup ? 19 : 17,
                  },
                },
              },
            });
          } else {
            replies.push({});
            if (r.repeatCell?.range.sheetId === 100) lookupRows = [];
            if (r.copyPaste) {
              const { source, destination } = r.copyPaste;
              const current = displayed();
              for (
                let row = source.startRowIndex;
                row < source.endRowIndex;
                row++
              ) {
                sourceGrid[row] ||= [];
                sourceGrid[row][destination.startColumnIndex] =
                  current[row]?.[source.startColumnIndex] || "";
              }
            }
            if (r.updateCells) {
              const op = r.updateCells,
                start = op.start || {
                  sheetId: op.range.sheetId,
                  rowIndex: op.range.startRowIndex,
                  columnIndex: op.range.startColumnIndex,
                };
              if (start.sheetId === 12)
                assert.ok(
                  start.columnIndex >= 5,
                  "Never overwrite Form answers",
                );
              applyCells(
                start.sheetId === 100 ? lookupRows : sourceGrid,
                op.rows,
                start.rowIndex,
                start.columnIndex,
              );
            }
            if (r.appendCells)
              applyCells(sourceGrid, r.appendCells.rows, sourceGrid.length, 0);
          }
        }
        return Response.json({ replies });
      }
      if (url.includes("?fields="))
        return Response.json({
          sheets: [
            ...(lookupExists
              ? [
                  {
                    properties: {
                      sheetId: 100,
                      title: "FRFS Attendance Data",
                      gridProperties: { rowCount: 10002, columnCount: 19 },
                    },
                  },
                ]
              : []),
            {
              properties: {
                sheetId: 12,
                title: "Saturday",
                gridProperties: { rowCount: 100, columnCount: 24 },
              },
            },
            {
              properties: {
                sheetId: 99,
                title: "FRFS Attendance",
                gridProperties: { rowCount: 1000, columnCount: 26 },
              },
            },
          ].filter(
            (s) => attendanceExists || s.properties.title !== "FRFS Attendance",
          ),
        });
      if (init?.method === "PUT") {
        putRows = JSON.parse(String(init.body)).values;
        return Response.json({ updatedRows: putRows.length });
      }
      if (decodeURIComponent(url).includes("FRFS Attendance Data"))
        return Response.json({ values: lookupRows });
      if (decodeURIComponent(url).includes("FRFS Attendance"))
        return Response.json({ values: googleRows });
      const range = decodeURIComponent(url).split("!")[1]?.split("?")[0] || "";
      if (/^A1:[A-Z]+1$/.test(range))
        return Response.json({ values: [displayed()[0]] });
      if (range.startsWith("A1:"))
        return Response.json({ values: structuredClone(displayed()) });
      return Response.json({ values: structuredClone(displayed().slice(1)) });
    }
    throw Error("Unexpected network request: " + url);
  };
});
after(async () => {
  globalThis.fetch = originalFetch;
  await env.cleanup();
  await adminDb.terminate();
});
test("concurrent iPads create one arrival and exactly one PrintNode send", async () => {
  const results = await Promise.all([
    store.action(action(), "device:1"),
    store.action(action({ token: "another-request-0002" }), "device:2"),
  ]);
  assert.equal(sends, 1);
  assert.ok(results.every((r) => r.checkedInAt));
  assert.equal((await adminDb.collection("pickupJobs").get()).size, 1);
  assert.equal((await store.list("sheet-12"))[0].arrival!.number, "007");
  assert.equal(
    (await adminDb.doc("pickupSync/attendance").get()).data()?.dirty,
    true,
  );
});
test("uncertain dispatch is never retried by a repeated check-in or worker", async () => {
  printMode = "timeout";
  const first = await store.action(
    action({ prepackedReason: "noShow" }),
    "device:1",
  );
  assert.equal(first.job?.status, "Outcome unknown");
  await store.action(action(), "device:1");
  await store.worker();
  assert.equal(sends, 1);
  const r = (await store.reg(registration.id).get()).data();
  assert.equal(r?.previousNoShow, true);
  assert.ok(r?.checkedInAt);
});
test("prepared jobs recover after interruption and outdated source is blocked", async () => {
  await store.action(action({ action: "advance" }), "device:1");
  const j = (await adminDb.collection("pickupJobs").get()).docs[0];
  await j.ref.update({ status: "Prepared" });
  sends = 0;
  await store.reg(registration.id).update({ revision: 2 });
  await store.worker();
  assert.equal(sends, 0);
  assert.equal((await j.ref.get()).data()?.status, "Failed");
});
test("pairing is single use and cookies survive renewed access until revoked", async () => {
  const pairing = await createPairing("Car-line iPad", {
    id: "user:admin",
    admin: true,
  });
  assert.match(pairing.code, /^\d{6}$/);
  const session = await pairDevice(pairing.code, request("enrollDevice"));
  const cookie = deviceCookie() + "=" + session.credential;
  assert.equal(
    (await device(request("getStation", [], cookie))).label,
    "Car-line iPad",
  );
  const id = session.credential.split(".")[0];
  await adminDb
    .doc(`pickupDevices/${id}`)
    .update({ expiresAt: Date.now() + 3600000, lastSeenAt: 0 });
  await device(request("getStation", [], cookie));
  assert.ok(
    (await adminDb.doc(`pickupDevices/${id}`).get()).data()!.expiresAt >
      Date.now() + 170 * 86400000,
  );
  await assert.rejects(
    pairDevice(pairing.code, request("enrollDevice")),
    /already-used/,
  );
  const response = await POST(request("getStation", [], cookie));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie")!, /HttpOnly/);
  assert.match(response.headers.get("set-cookie")!, /SameSite=strict/);
  assert.ok(!(await response.text()).includes(session.credential));
  const staleCoordinator = await POST(
    request(
      "getStation",
      [],
      cookie + "; " + coordinatorCookie() + "=expired-session",
    ),
  );
  assert.equal(staleCoordinator.status, 200);
  assert.equal((await staleCoordinator.json()).admin, false);
  await adminDb.doc(`pickupDevices/${id}`).update({ revokedAt: Date.now() });
  assert.equal((await POST(request("getStation", [], cookie))).status, 401);
});
test("unpaired devices, cross-origin mutations and direct Firestore access are denied", async () => {
  assert.equal(
    (await POST(request("listRegistrations", ["sheet-12"]))).status,
    401,
  );
  const foreign = new NextRequest("http://localhost/api/pickup", {
    method: "POST",
    headers: {
      Origin: "https://other.test",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method: "getStation", args: [] }),
  });
  assert.equal((await POST(foreign)).status, 403);
  await assertFails(
    getDoc(
      doc(
        env.unauthenticatedContext().firestore(),
        "pickupRegistrations",
        key(registration.id),
      ),
    ),
  );
  await assertFails(
    setDoc(
      doc(
        env.authenticatedContext("someone").firestore(),
        "pickupDevices",
        "fake",
      ),
      { active: true },
    ),
  );
});
test("device credentials cannot reach coordinator import, export or pairing controls", async () => {
  const pin = await createPairing("iPad", { id: "user:admin", admin: true }),
    session = await pairDevice(pin.code, request("enrollDevice")),
    cookie = deviceCookie() + "=" + session.credential;
  for (const method of [
    "syncResponses",
    "syncAttendanceToSource",
    "createDeviceEnrollment",
    "configurePickupEvent",
  ])
    assert.equal((await POST(request(method, [], cookie))).status, 401);
  assert.equal((await POST(request("getBootstrap", [], cookie))).status, 200);
});
test("Google import keeps a saved arrival while adding registrations, without printing", async () => {
  await store.action(
    action({ action: "checkinOnly", prepackedReason: "noShow" }),
    "device:1",
  );
  const result = await store.importSource();
  assert.equal(result.imported, 2);
  assert.equal(sends, 0);
  const r = (await store.reg(registration.id).get()).data();
  assert.ok(r?.checkedInAt);
  assert.equal(r?.previousNoShow, true);
});
test("attendance export mirrors dated tabs, preserves answers and retains summary history", async () => {
  await store.action(action({ action: "checkinOnly" }), "device:1");
  await store.exportAttendance();
  assert.equal(putRows[1][8], "Arrived");
  assert.equal(sourceGrid[0][5], "FRFS Attendance");
  assert.equal(displayed()[1][5], "Arrived");
  assert.deepEqual(sourceGrid[1].slice(0, 5), [
    "today",
    "R1",
    "Test Household",
    "No phone",
    "4",
  ]);
  assert.equal(putRows[1][12], "007");
  googleRows = putRows;
  await store.addWalkIn(
    {
      eventId: "sheet-12",
      name: "Walk Up",
      phone: "",
      householdSize: 2,
      copies: 1,
      token: "walk-up-token-001",
      arrival: { number: "008", line: "orange", vehicle: "" },
      print: false,
    },
    "device:1",
  );
  await store.exportAttendance();
  assert.equal(putRows.length, 3);
  googleRows = putRows;
  await store.reg(registration.id).delete();
  await store.exportAttendance();
  assert.equal(putRows.length, 3);
});
test("Google outage leaves arrivals saved and export dirty for later retry", async () => {
  await store.action(action({ action: "checkinOnly" }), "device:1");
  await adminDb
    .doc("pickupSync/attendance")
    .set({ enabled: true }, { merge: true });
  failGoogle = true;
  const result = await store.worker();
  assert.equal(result.attendance, "retry pending");
  assert.ok((await store.reg(registration.id).get()).data()?.checkedInAt);
  assert.equal(
    (await adminDb.doc("pickupSync/attendance").get()).data()?.dirty,
    true,
  );
  assert.equal(sends, 0);
});
test("coordinator grants are separate from client profiles and can be revoked", async () => {
  const verified = { email: "other@example.test", email_verified: true };
  await assert.rejects(coordinatorRole("other", verified), /access/);
  await adminDb
    .doc("pickupCoordinators/other")
    .set({ active: true, email: "other@example.test" });
  assert.equal((await coordinatorRole("other", verified)).admin, true);
  assert.equal(
    (
      await coordinatorRole("other", {
        ...verified,
        email: "Other@Example.test",
      })
    ).admin,
    true,
  );
  // The grant is for an address: an unverified one, or a different one (the account's
  // email changed after the grant), does not carry it.
  await assert.rejects(
    coordinatorRole("other", { ...verified, email_verified: false }),
    /Confirm your email/,
  );
  await assert.rejects(
    coordinatorRole("other", {
      email: "attacker@example.test",
      email_verified: true,
    }),
    /Confirm your email/,
  );
  // A grant made before addresses were recorded must be renewed by an administrator.
  await adminDb.doc("pickupCoordinators/legacy").set({ active: true });
  await assert.rejects(
    coordinatorRole("legacy", {
      email: "legacy@example.test",
      email_verified: true,
    }),
    /needs to be renewed/,
  );
  // Administrators need no grant.
  await adminDb.doc("users/boss").set({ role: "ADMIN" });
  assert.equal((await coordinatorRole("boss", {})).owner, true);
  await adminDb.doc("pickupCoordinators/other").update({ active: false });
  await assert.rejects(coordinatorRole("other", verified), /access/);
});
test("unauthenticated worker cannot dispatch jobs or sync Google Sheets", async () => {
  process.env.CRON_SECRET = "test-worker-secret";
  assert.equal(
    (await worker(new Request("http://localhost/api/pickup/worker"))).status,
    401,
  );
});
test("print-state diagnostics read the provider response without resending", async () => {
  const first = await store.action(action(), "device:1");
  const result = await store.checkPrintStatus(first.job!.id);
  assert.equal(result.providerState, "done");
  assert.equal(result.status, "Submitted");
  assert.equal(sends, 1);
});

test("an arrival during Google export leaves the mirror dirty for a fresh retry", async () => {
  const fetchBefore = globalThis.fetch;
  let changed = false;
  globalThis.fetch = async (input, init) => {
    if (
      String(input).startsWith("https://sheets.googleapis.com/") &&
      init?.method === "PUT" &&
      !changed
    ) {
      changed = true;
      await store.action(action({ action: "checkinOnly" }), "device:late");
    }
    return fetchBefore(input, init);
  };
  await store.exportAttendance();
  assert.equal(putRows[1][8], "Expected");
  assert.equal(
    (await adminDb.doc("pickupSync/attendance").get()).data()?.dirty,
    true,
  );
  await store.exportAttendance();
  assert.equal(putRows[1][8], "Arrived");
  assert.equal(sourceGrid[0][5], "FRFS Attendance");
  assert.equal(displayed()[1][5], "Arrived");
  assert.deepEqual(sourceGrid[1].slice(0, 5), [
    "today",
    "R1",
    "Test Household",
    "No phone",
    "4",
  ]);
  assert.equal(
    (await adminDb.doc("pickupSync/attendance").get()).data()?.dirty,
    false,
  );
});
test("physical confirmation is preserved when a delayed print-service response arrives", async () => {
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (
      String(input) === "https://api.printnode.com/printjobs" &&
      init?.method === "POST"
    ) {
      const jobs = await adminDb.collection("pickupJobs").get();
      await store.confirmPrinted(jobs.docs[0].id);
    }
    return fetchBefore(input, init);
  };
  const result = await store.action(action(), "device:1");
  assert.equal(result.job?.status, "Confirmed by staff");
  assert.equal(sends, 1);
});

test("practice pickups never reach Google Sheets on import or export", async () => {
  await adminDb.doc(`pickupEvents/${key("practice-2026-12-12")}`).set({
    id: "practice-2026-12-12",
    label: "PRACTICE Dec 12",
    sourceSheetId: 999,
    enabled: true,
    practice: true,
  });
  await store.reg("sheet:source:999:P1").set({
    ...registration,
    id: "sheet:source:999:P1",
    eventId: "practice-2026-12-12",
    sourceSheetId: 999,
    externalId: "P1",
    ...normalize({ name: "Practice Family", phone: "No phone", householdSize: 3 }),
  });
  await store.action(
    action({ id: "sheet:source:999:P1", token: "practice-checkin-01" }),
    "device:1",
  );
  const imported = await store.importSource();
  assert.equal(imported.imported, 2);
  const result = await store.exportAttendance();
  assert.equal(putRows.length, 3); // header + the two real households
  assert.ok(!JSON.stringify(putRows).includes("Practice Family"));
  assert.ok(!JSON.stringify(sourceGrid).includes("Practice Family"));
  assert.equal(result.dated.warnings.length, 0);
});
test("first attendance export creates its dedicated tab before writing the report", async () => {
  attendanceExists = false;
  await store.exportAttendance();
  assert.equal(attendanceExists, true);
  assert.equal(putRows[0][0], "Registration ID");
  assert.equal(putRows[1][8], "Expected");
});
test("an old never-dispatched label expires instead of printing late", async () => {
  await store.action(action({ action: "advance" }), "device:1");
  const ref = (await adminDb.collection("pickupJobs").get()).docs[0].ref;
  await ref.update({
    status: "Prepared",
    createdAt: new Date(Date.now() - 10 * 60000).toISOString(),
  });
  sends = 0;
  await store.worker();
  assert.equal(sends, 0);
  assert.equal((await ref.get()).data()?.status, "Failed");
});

test("coordinator login works with a role-only admin or a pickup grant and confirms its cookie", async () => {
  const { POST: login, GET: check } =
    await import("../src/app/api/pickup/session/route");
  for (const [uid, role] of [
    ["role-only-admin", "admin"],
    ["pickup-only-coordinator", "coordinator"],
  ]) {
    const email = uid + "@example.test",
      password = "FictionalPassword123!";
    await adminAuth.createUser({
      uid,
      email,
      password,
      emailVerified: role === "coordinator",
    });
    if (role === "admin")
      await adminDb.doc(`users/${uid}`).set({ role: "ADMIN" });
    else
      await adminDb
        .doc(`pickupCoordinators/${uid}`)
        .set({ active: true, email });
    const signed = await originalFetch(
      "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, returnSecureToken: true }),
      },
    );
    const token = (await signed.json()).idToken;
    assert.ok(token);
    const response = await login(
      new NextRequest("http://localhost/api/pickup/session", {
        method: "POST",
        headers: {
          origin: "http://localhost",
          "content-type": "application/json",
          authorization: "Bearer " + token,
        },
        body: JSON.stringify({ action: "login" }),
      }),
    );
    assert.equal(response.status, 200, await response.clone().text());
    const cookie = response.headers.get("set-cookie")!.split(";")[0];
    const confirmation = await check(
      new NextRequest("http://localhost/api/pickup/session", {
        headers: { Cookie: cookie },
      }),
    );
    assert.equal(confirmation.status, 200);
    const confirmed = await confirmation.json();
    assert.equal(confirmed.owner, role === "admin");
    assert.equal(confirmed.email, email);
  }
});

async function emulatorIdToken(email: string, password: string) {
  const signed = await originalFetch(
    "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    },
  );
  return (await signed.json()).idToken as string;
}
async function pickupLogin(token: string) {
  const { POST } = await import("../src/app/api/pickup/session/route");
  return POST(
    new NextRequest("http://localhost/api/pickup/session", {
      method: "POST",
      headers: {
        origin: "http://localhost",
        "content-type": "application/json",
        authorization: "Bearer " + token,
      },
      body: JSON.stringify({ action: "login" }),
    }),
  );
}

test("a squatted unverified account cannot use a coordinator grant until the mailbox owner sets a password", async () => {
  const stamp = Date.now(),
    email = `squatted-${stamp}@example.test`,
    squatter = "SquatterPassword123!";
  const account = await adminAuth.createUser({ email, password: squatter });
  const before = globalThis.fetch,
    emailed: string[] = [];
  globalThis.fetch = async (input, init) => {
    if (String(input).includes("accounts:sendOobCode")) {
      emailed.push(JSON.parse(String(init?.body)).email);
      return originalFetch(input, init); // the Auth emulator records the email
    }
    return before(input, init);
  };
  try {
    const granted = await grantCoordinator(
      { email },
      { id: "user:owner", admin: true, owner: true },
    );
    assert.equal(granted.created, false);
    assert.deepEqual(emailed, [email], "the mailbox owner is invited");
    // The administrator never receives a reset link for an existing account.
    assert.equal(
      "setPasswordLink" in granted ? granted.setPasswordLink : null,
      null,
    );
    assert.equal(granted.emailSent, true);
    assert.match(granted.message, /not yet confirmed/);
    assert.doesNotMatch(granted.message, /existing password/);
  } finally {
    globalThis.fetch = before;
  }
  assert.ok(
    (await adminAuth.getUser(account.uid)).tokensValidAfterTime,
    "existing sessions are revoked",
  );
  // The squatter's password no longer works, so they cannot sign in to change the
  // account's email to one they control and verify that instead.
  assert.equal(await emulatorIdToken(email, squatter), undefined);
  // The mailbox owner follows the emailed link; that verifies the address and sets
  // their own password.
  const codes = await (
    await originalFetch(
      "http://127.0.0.1:9099/emulator/v1/projects/demo-food-source/oobCodes",
    )
  ).json();
  const code = codes.oobCodes
    .filter(
      (c: { email: string; requestType: string }) =>
        c.email === email && c.requestType === "PASSWORD_RESET",
    )
    .at(-1).oobCode;
  const owner = "MailboxOwnerPassword123!";
  const reset = await originalFetch(
    "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:resetPassword?key=fake-api-key",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ oobCode: code, newPassword: owner }),
    },
  );
  assert.equal(reset.status, 200, await reset.clone().text());
  assert.equal((await adminAuth.getUser(account.uid)).emailVerified, true);
  assert.equal(await emulatorIdToken(email, squatter), undefined);
  const accepted = await pickupLogin(await emulatorIdToken(email, owner));
  assert.equal(accepted.status, 200, await accepted.clone().text());
});
test("a coordinator grant does not follow the account to a different email address", async () => {
  const stamp = Date.now(),
    email = `granted-${stamp}@example.test`,
    password = "GrantedPassword123!";
  const account = await adminAuth.createUser({
    email,
    password,
    emailVerified: true,
  });
  await grantCoordinator(
    { email },
    { id: "user:owner", admin: true, owner: true },
  );
  const ok = await pickupLogin(await emulatorIdToken(email, password));
  assert.equal(ok.status, 200, await ok.clone().text());
  const moved = `elsewhere-${stamp}@example.test`;
  await adminAuth.updateUser(account.uid, {
    email: moved,
    emailVerified: true,
  });
  const refused = await pickupLogin(await emulatorIdToken(moved, password));
  assert.equal(refused.status, 403);
  assert.match((await refused.json()).error, /Confirm your email/);
});
test("when the invitation cannot be emailed, an administrator gets a link only for a new account", async () => {
  const owner = { id: "user:owner", admin: true, owner: true },
    stamp = Date.now(),
    existing = `unverified-${stamp}@example.test`;
  await adminAuth.createUser({ email: existing, password: "Whatever123!" });
  const before = globalThis.fetch;
  globalThis.fetch = async (input, init) =>
    String(input).includes("accounts:sendOobCode")
      ? Response.json({}, { status: 400 })
      : before(input, init);
  try {
    const kept = await grantCoordinator({ email: existing }, owner);
    assert.equal(kept.emailSent, false);
    assert.equal("setPasswordLink" in kept ? kept.setPasswordLink : null, null);
    assert.match(kept.message, /Forgot password/);
    const made = await grantCoordinator(
      { email: `new-${stamp}@example.test` },
      owner,
    );
    assert.equal(made.created, true);
    assert.ok("setPasswordLink" in made && made.setPasswordLink);
  } finally {
    globalThis.fetch = before;
  }
});

test("the same household ID in another event cannot change this dated tab attendance", async () => {
  await store.exportDatedAttendance(
    [
      registration,
      {
        ...registration,
        id: "other-event-registration",
        eventId: "sheet-13",
        sourceSheetId: 13,
        checkedInAt: "2026-11-21T18:00:00Z",
      },
    ],
    [{ id: "sheet-12", label: "Saturday", sourceSheetId: 12, enabled: true }],
    "now",
  );
  assert.equal(displayed()[1][5], "Expected");
  assert.equal(displayed()[1][6], "");
});

test("a source sort detected before writing leaves arrivals queued without updating dated cells", async () => {
  await store.action(action({ action: "checkinOnly" }), "device:1");
  const fetch = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = async (input, init) => {
    const url = decodeURIComponent(String(input));
    if (url.includes("'Saturday'!A1:X100") && ++reads === 2) {
      [sourceGrid[1], sourceGrid[2]] = [sourceGrid[2], sourceGrid[1]];
    }
    return fetch(input, init);
  };
  await assert.rejects(store.exportAttendance(), /Source rows changed/);
  assert.equal(sourceGrid[0][5], undefined);
  assert.equal(
    (await adminDb.doc("pickupSync/attendance").get()).data()?.dirty,
    true,
  );
});

test("a walk-up is written to its dated tab by automatic attendance sync without enabling a schedule", async () => {
  const created = await store.addWalkIn(
    {
      eventId: "sheet-12",
      name: "Walk Up",
      phone: "",
      householdSize: 3,
      copies: 1,
      token: "automatic-walk-up-token",
      arrival: { number: "009", line: "blue", vehicle: "" },
      print: false,
    },
    "device:1",
  );
  assert.equal(await store.syncAttendance(), "synced");
  const row = displayed().find((row) => row.includes(created.id));
  assert.ok(row);
  assert.equal(row[5], "Arrived");
  assert.equal(row[8], "Pre-Packed / Walk Up");
  assert.equal(row[13], "Walk Up");
  assert.equal(row[15], 3);
  assert.equal(sends, 0);
});

test("closing a pickup event hides it from staff and keeps its attendance exporting", async () => {
  await store.action(action({ action: "checkinOnly" }), "device:1");
  const version = String(
    (await adminDb.doc("pickupSettings/config").get()).data()?.version || 0,
  );
  await assert.rejects(
    store.retireEvent({ eventId: "sheet-12", configVersion: "stale" }, "coord"),
    /Setup changed/,
  );
  const result = await store.retireEvent(
    { eventId: "sheet-12", configVersion: version },
    "coord",
  );
  assert.match(result.message, /Closed/);
  const saved = (
    await adminDb.doc(`pickupEvents/${key("sheet-12")}`).get()
  ).data();
  assert.equal(saved?.enabled, false);
  assert.equal(saved?.retiredBy, "coord");
  assert.equal((await store.events()).length, 0);
  await assert.rejects(
    store.list("sheet-12"),
    /Select an enabled pickup event/,
  );
  await assert.rejects(
    store.retireEvent(
      { eventId: "sheet-12", configVersion: String(Number(version) + 1) },
      "coord",
    ),
    /already closed/,
  );
  // Arrivals recorded before closing still export to the dated tab.
  assert.equal(
    (await adminDb.doc("pickupSync/attendance").get()).data()?.dirty,
    true,
  );
  await store.exportAttendance();
  assert.equal(displayed()[1][5], "Arrived");
  assert.ok((await store.reg(registration.id).get()).data()?.checkedInAt);
});
test("a large import writes every household but touches the sync marker only twice", async () => {
  sourceGrid = [
    sourceGrid[0],
    ...Array.from({ length: 45 }, (_, i) => [
      "today",
      `B${i}`,
      `Household ${i}`,
      "No phone",
      String((i % 5) + 1),
    ]),
  ];
  const before =
    (await adminDb.doc("pickupSync/attendance").get()).data()?.generation || 0;
  const result = await store.importSource();
  assert.equal(result.imported, 45);
  const sync = (await adminDb.doc("pickupSync/attendance").get()).data()!;
  assert.equal(sync.generation, before + 2);
  assert.equal(sync.dirty, true);
  const saved = await adminDb
    .collection("pickupRegistrations")
    .where("eventId", "==", "sheet-12")
    .get();
  const active = saved.docs.filter((d) => !d.data().inactive);
  assert.equal(active.length, 45);
  // R1, no longer in the source, is retired rather than deleted.
  assert.equal((await store.reg(registration.id).get()).data()?.inactive, true);
});
test("one source guessing pairing PINs cannot lock every other iPad out of pairing", async () => {
  const previous = process.env.VERCEL;
  process.env.VERCEL = "1";
  const from = (ip: string) =>
    new NextRequest("http://localhost/api/pickup", {
      method: "POST",
      headers: { "x-vercel-forwarded-for": ip },
    });
  try {
    for (let i = 0; i < 70; i++)
      await assert.rejects(
        pairDevice("000000", from("203.0.113.9")),
        (e: { status?: number }) => e.status === (i < 5 ? 401 : 429),
      );
    const pin = await createPairing("Second iPad", {
      id: "user:c",
      admin: true,
    });
    const paired = await pairDevice(pin.code, from("198.51.100.4"));
    assert.equal(paired.label, "Second iPad");
  } finally {
    if (previous === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previous;
  }
});
test("an import that fails partway still leaves attendance marked for export", async () => {
  sourceGrid = [
    sourceGrid[0],
    ...Array.from({ length: 25 }, (_, i) => [
      "today",
      `F${i}`,
      `Household ${i}`,
      "No phone",
      "2",
    ]),
  ];
  const before =
    (await adminDb.doc("pickupSync/attendance").get()).data()?.generation || 0;
  let rows = 0;
  const failing = new Proxy(adminDb, {
    get: (target, property) =>
      property === "runTransaction"
        ? (fn: never, options?: never) => {
            // Leases use transactions too; fail only the 15th registration write.
            if (++rows === 17) return Promise.reject(Error("row write failed"));
            return adminDb.runTransaction(fn, options);
          }
        : Reflect.get(target, property),
  });
  await assert.rejects(
    new PickupStore(failing).importSource(),
    /row write failed/,
  );
  const sync = (await adminDb.doc("pickupSync/attendance").get()).data()!;
  assert.equal(sync.generation, before + 2, "marked before and after");
  assert.equal(sync.dirty, true);
});
test("a failing automatic export backs off instead of retrying on every refresh", async () => {
  await adminDb
    .doc("pickupSync/attendance")
    .set({ dirty: true, lookupVersion: LOOKUP_VERSION });
  failGoogle = true;
  let sheetsCalls = 0;
  const mock = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith("https://sheets.googleapis.com/"))
      sheetsCalls++;
    return mock(input, init);
  };
  try {
    assert.equal(await store.syncAttendance(), "retry pending");
    let sync = (await adminDb.doc("pickupSync/attendance").get()).data()!;
    assert.equal(sync.failures, 1);
    assert.ok(sync.nextAttemptAt > Date.now() + 20000);
    const calls = sheetsCalls;
    assert.equal(await store.syncAttendance(), "waiting to retry");
    assert.equal(sheetsCalls, calls, "no Google calls while backing off");
    await adminDb
      .doc("pickupSync/attendance")
      .update({ nextAttemptAt: Date.now() - 1 });
    assert.equal(await store.syncAttendance(), "retry pending");
    sync = (await adminDb.doc("pickupSync/attendance").get()).data()!;
    assert.equal(sync.failures, 2);
    assert.ok(sync.nextAttemptAt > Date.now() + 50000, "the delay doubles");
    failGoogle = false;
    await adminDb
      .doc("pickupSync/attendance")
      .update({ nextAttemptAt: Date.now() - 1 });
    assert.equal(await store.syncAttendance(), "synced");
    sync = (await adminDb.doc("pickupSync/attendance").get()).data()!;
    assert.equal(sync.failures, 0);
    assert.equal(sync.nextAttemptAt, null);
  } finally {
    globalThis.fetch = mock;
  }
});
test("enabled pickup events default to the newest dated tab", async () => {
  await adminDb
    .doc(`pickupEvents/${key("sheet-12")}`)
    .update({ label: "Oct 17" });
  await adminDb.doc(`pickupEvents/${key("sheet-13")}`).set({
    id: "sheet-13",
    label: "11/21/26",
    sourceSheetId: 13,
    enabled: true,
  });
  assert.equal((await store.events())[0].id, "sheet-13");
});

test("automatic attendance batches recent changes without clearing pending walk-ups", async () => {
  await adminDb.doc("pickupSync/attendance").set({
    dirty: true,
    lastSync: new Date().toISOString(),
    lookupVersion: LOOKUP_VERSION,
  });
  assert.equal(await store.syncAttendance(), "waiting for next refresh");
  assert.equal(
    (await adminDb.doc("pickupSync/attendance").get()).data()?.dirty,
    true,
  );
  assert.equal(putRows.length, 0);
});

test("an archived missing source tab cannot block attendance for the current pickup", async () => {
  const old = {
    ...registration,
    id: "walkin:historical",
    eventId: "archived",
    sourceKind: "walkin" as const,
    checkedInAt: "2026-10-17T18:00:00Z",
  };
  await store.reg(old.id).set(old);
  await adminDb.doc(`pickupEvents/${key("archived")}`).set({
    id: "archived",
    label: "Oct 17",
    sourceSheetId: 999,
    enabled: false,
  });
  await store.action(action({ action: "checkinOnly" }), "device:1");
  const result = await store.exportAttendance();
  assert.equal(displayed()[1][5], "Arrived");
  assert.ok(putRows.some((row) => row[0] === old.id));
  assert.equal(result.dated.warnings.length, 1);
  assert.equal(
    (await adminDb.doc("pickupSync/attendance").get()).data()?.dirty,
    false,
  );
});
test("a missing active tab leaves a visible retry warning while other events still export", async () => {
  await store.reg("walkin:missing").set({
    ...registration,
    id: "walkin:missing",
    eventId: "missing",
    sourceKind: "walkin",
  });
  await adminDb.doc(`pickupEvents/${key("missing")}`).set({
    id: "missing",
    label: "Missing pickup",
    sourceSheetId: 999,
    enabled: true,
  });
  await store.action(action({ action: "checkinOnly" }), "device:1");
  const result = await store.exportAttendance();
  assert.equal(displayed()[1][5], "Arrived");
  assert.equal(result.dated.retryRequired, true);
  assert.equal(
    (await adminDb.doc("pickupSync/attendance").get()).data()?.dirty,
    true,
  );
});
test("a sort immediately before the atomic write cannot move an arrival onto another household", async () => {
  await store.action(action({ action: "checkinOnly" }), "device:1");
  const fetch = globalThis.fetch;
  let sorted = false;
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith(":batchUpdate") && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      if (
        !sorted &&
        body.requests.some((r: { copyPaste?: unknown }) => r.copyPaste)
      ) {
        [sourceGrid[1], sourceGrid[2]] = [sourceGrid[2], sourceGrid[1]];
        sorted = true;
      }
    }
    return fetch(input, init);
  };
  await assert.rejects(store.exportAttendance(), /Source rows changed/);
  assert.equal(displayed()[1][1], "R2");
  assert.equal(displayed()[1][5], "Not imported");
  assert.equal(displayed()[2][1], "R1");
  assert.equal(displayed()[2][5], "Arrived");
  await store.exportAttendance();
  assert.equal(displayed()[2][5], "Arrived");
});
test("reviewed offline check-in uses the updated revision without a second print on retry", async () => {
  await store.reg(registration.id).update({ revision: 2 });
  await assert.rejects(
    store.action(action(), "device:1"),
    /Registration changed/,
  );
  await store.action(action({ revision: 2 }), "device:1");
  const again = await store.action(action({ revision: 2 }), "device:1");
  assert.equal(again.reused, true);
  assert.equal(sends, 1);
});
test("legacy pickup dates are anchored to event creation, rather than changing every January", async () => {
  await adminDb
    .doc(`pickupEvents/${key("sheet-12")}`)
    .update({ label: "Oct 17" });
  const event = (await store.events())[0];
  const created = (
    await adminDb.doc(`pickupEvents/${key("sheet-12")}`).get()
  ).createTime!.toDate();
  const year = Number(
    new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      timeZone: "America/Denver",
    }).format(created),
  );
  assert.equal(event.pickupDate, `${year}-10-17`);
});

test("the first post-deployment refresh upgrades clean legacy attendance without needing a new arrival", async () => {
  await adminDb
    .doc("pickupSync/attendance")
    .set({ dirty: false, lastSync: new Date().toISOString() });
  assert.equal(await store.syncAttendance(), "synced");
  assert.equal(
    (await adminDb.doc("pickupSync/attendance").get()).data()?.lookupVersion,
    LOOKUP_VERSION,
  );
  assert.equal(displayed()[0].includes("FRFS Lookup Row"), true);
  assert.equal(await store.syncAttendance(), "not pending");
});
test("resolving a repeated ID# does not make the next unchanged import report a changed registration", async () => {
  sourceGrid.push(["later", "R2", "Second Household", "No phone", "3"]);
  await store.importSource();
  const id = "sheet:source:12:R2";
  const held = (await store.reg(id).get()).data() as Registration;
  assert.equal(held.reviewRequired, true);
  const chosen = held.duplicateCandidates!.find((c) => c.householdSize === 3)!;
  await store.resolveDuplicate(
    {
      id,
      revision: held.revision,
      groupKey: held.groupKey,
      candidateKey: chosen.key,
      reason: "Confirmed by phone",
    },
    "user:coordinator",
  );
  const reviewed = (await store.reg(id).get()).data() as Registration;
  await store.importSource(); // source unchanged
  const after = (await store.reg(id).get()).data() as Registration;
  assert.equal(after.revision, reviewed.revision);
  assert.equal(after.householdSize, 3);
  await store.action(
    action({ id, revision: reviewed.revision, token: "dup-checkin-000001" }),
    "device:1",
  );
  assert.equal(sends, 1);
});
test("a job the print service rejected cannot be marked as printed", async () => {
  const result = await store.action(action(), "device:1");
  await store.job(result.job!.id).update({ status: "Failed" });
  await assert.rejects(
    store.confirmPrinted(result.job!.id),
    /failed and was not printed/,
  );
});
test("attendance summary keeps phone and name text exactly, without a visible quote prefix", async () => {
  await store
    .reg(registration.id)
    .update({ phone: "+1 303 555 0100", name: "=Not a formula" });
  await store.exportAttendance();
  const row = putRows.find((r) => r[0] === registration.id)!;
  assert.equal(row[6], "+1 303 555 0100");
  assert.equal(row[5], "=Not a formula");
});

test("administrators add, list and remove coordinators, creating missing accounts", async () => {
  const owner = { id: "user:owner", admin: true, owner: true },
    stamp = Date.now(),
    existing = `existing-${stamp}@example.test`,
    fresh = `Fresh-${stamp}@Example.test`;
  const adminUser = await adminAuth.createUser({
    email: `admin-${stamp}@example.test`,
  });
  await adminDb.doc(`users/${adminUser.uid}`).set({ role: "ADMIN" });
  const existingUser = await adminAuth.createUser({
    email: existing,
    emailVerified: true,
  });
  const before = globalThis.fetch,
    emailed: string[] = [];
  globalThis.fetch = async (input, init) => {
    if (String(input).includes("accounts:sendOobCode")) {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.requestType, "PASSWORD_RESET");
      emailed.push(body.email);
      return Response.json({ email: body.email });
    }
    return before(input, init);
  };
  try {
    const first = await grantCoordinator({ email: existing }, owner);
    assert.equal(first.created, false);
    assert.equal(emailed.length, 0);
    const second = await grantCoordinator({ email: fresh }, owner);
    assert.equal(second.created, true);
    assert.equal(second.emailSent, true);
    assert.deepEqual(emailed, [fresh.toLowerCase()]);
    const made = await adminAuth.getUserByEmail(fresh.toLowerCase());
    assert.equal(
      (await adminDb.doc(`pickupCoordinators/${made.uid}`).get()).data()?.email,
      fresh.toLowerCase(),
    );
    assert.equal(
      (
        await coordinatorRole(made.uid, {
          email: fresh.toLowerCase(),
          email_verified: true,
        })
      ).admin,
      true,
    );
    assert.equal(
      (await adminDb.doc(`users/${made.uid}`).get()).exists,
      false,
      "no food-ordering profile is created",
    );
    const listed = await listCoordinators();
    assert.ok(listed.administrators.some((p) => p.uid === adminUser.uid));
    assert.ok(listed.coordinators.some((p) => p.email === existing));
    assert.ok(!listed.coordinators.some((p) => p.uid === adminUser.uid));
    await revokeCoordinator({ uid: existingUser.uid }, owner);
    await assert.rejects(
      coordinatorRole(existingUser.uid, {
        email: existing,
        email_verified: true,
      }),
      /access/,
    );
    assert.ok(
      !(await listCoordinators()).coordinators.some(
        (p) => p.uid === existingUser.uid,
      ),
    );
    await assert.rejects(
      revokeCoordinator({ uid: adminUser.uid }, owner),
      /Administrators always have pickup access/,
    );
  } finally {
    globalThis.fetch = before;
  }
});
test("only administrators can manage coordinators through the pickup API", async () => {
  const coordinatorOnly = { id: "user:c", admin: true, owner: false };
  await assert.rejects(
    grantCoordinator({ email: "x@example.test" }, coordinatorOnly),
    /Only an application administrator/,
  );
  await assert.rejects(
    revokeCoordinator({ uid: "anyone" }, coordinatorOnly),
    /Only an application administrator/,
  );
  // A paired device cannot reach coordinator methods at all.
  const response = await POST(request("listCoordinators"));
  assert.equal(response.status, 401);
});

test("a rejected print job records what PrintNode said", async () => {
  printMode = "badKey";
  const result = await store.action(action(), "device:1");
  assert.equal(result.job?.status, "Failed");
  assert.match(result.job?.failureReason || "", /401 API Key not found/);
  assert.match(result.job?.failureReason || "", /API key/);
  assert.equal(sends, 1);
});

test("the setup check asks PrintNode whether the key and printer work", async () => {
  const fetchBefore = globalThis.fetch;
  let reply: () => Response = () => Response.json([]);
  globalThis.fetch = async (input, init) =>
    String(input) === "https://api.printnode.com/printers/12"
      ? reply()
      : fetchBefore(input, init);
  const printer = (state: string, computer: string) =>
    Response.json([
      {
        id: 12,
        name: "Packing Zebra",
        state,
        computer: { name: "Station laptop", state: computer },
      },
    ]);
  try {
    reply = () => printer("online", "connected");
    let health = await printerHealth();
    assert.equal(health.ok, true);
    assert.match(health.detail, /Packing Zebra \(ID 12\) is online/);

    reply = () =>
      Response.json({ message: "API Key not found" }, { status: 401 });
    health = await printerHealth();
    assert.equal(health.ok, false);
    assert.match(health.detail, /API key/);

    reply = () => Response.json([]);
    health = await printerHealth();
    assert.equal(health.ok, false);
    assert.match(
      health.detail,
      /Printer ID 12 is not on this PrintNode account/,
    );

    reply = () => printer("online", "disconnected");
    health = await printerHealth();
    assert.equal(health.ok, false);
    assert.match(health.detail, /Station laptop is not connected/);

    reply = () => {
      throw Error("offline");
    };
    health = await printerHealth();
    assert.equal(health.ok, false);
    assert.match(health.detail, /Could not reach PrintNode/);
  } finally {
    globalThis.fetch = fetchBefore;
  }
});

// ---- Print bridge (the packing Mac in place of PrintNode) ----
const bridge = new PrintBridge(adminDb);
const BRIDGE_SECRET = "b".repeat(64);
async function withBridge(run: () => Promise<void>) {
  process.env.PICKUP_PRINT_PROVIDER = "bridge";
  process.env.PICKUP_BRIDGE_SECRET = BRIDGE_SECRET;
  try {
    await run();
  } finally {
    delete process.env.PICKUP_PRINT_PROVIDER;
    delete process.env.PICKUP_BRIDGE_SECRET;
  }
}
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

test("with the print bridge, a check-in queues the label for the Mac and never calls PrintNode", () =>
  withBridge(async () => {
    const first = await store.action(action(), "device:1");
    assert.equal(sends, 0);
    assert.equal(first.job?.status, "Submitted");
    assert.equal(first.job?.providerState, "new");
    assert.equal("zpl" in first.job!, false);

    const claimed = await bridge.claim(0);
    assert.equal(claimed.job?.id, first.job!.id);
    assert.match(claimed.job!.zpl, /^\^XA/);
    assert.equal((await bridge.claim(0)).job, null, "handed out only once");
    assert.equal(
      (await store.checkPrintStatus(first.job!.id)).providerState,
      "sent_to_client",
    );

    await bridge.result({
      op: "result",
      id: claimed.job!.id,
      claimId: claimed.job!.claimId,
      outcome: "printed",
    });
    const done = await store.checkPrintStatus(first.job!.id);
    assert.equal(done.status, "Submitted");
    assert.equal(done.providerState, "done");
    assert.equal("claimId" in done, false);
  }));

test("two Macs asking at once never both get the same label", () =>
  withBridge(async () => {
    await store.action(action(), "device:1");
    const answers = await Promise.all([bridge.claim(0), bridge.claim(0)]);
    assert.equal(answers.filter((a) => a.job).length, 1);
  }));

test("a label the Mac never collected expires instead of printing late", () =>
  withBridge(async () => {
    const first = await store.action(action(), "device:1");
    await store.job(first.job!.id).update({ queuedAt: ago(180000) });
    assert.equal((await bridge.claim(0)).job, null);
    const job = await store.checkPrintStatus(first.job!.id);
    assert.equal(job.providerState, "expired");
  }));

test("a collected label with no answer becomes Outcome unknown, and a late answer still counts", () =>
  withBridge(async () => {
    const first = await store.action(action(), "device:1");
    const claimed = (await bridge.claim(0)).job!;
    await store.job(first.job!.id).update({ claimedAt: ago(60000) });
    const silent = await store.checkPrintStatus(first.job!.id);
    assert.equal(silent.status, "Outcome unknown");
    assert.equal((await bridge.claim(0)).job, null, "never handed out again");

    await assert.rejects(
      bridge.result({
        op: "result",
        id: claimed.id,
        claimId: "00000000-0000-4000-8000-000000000000",
        outcome: "printed",
      }),
      /no longer waiting/,
    );
    await bridge.result({
      op: "result",
      id: claimed.id,
      claimId: claimed.claimId,
      outcome: "printed",
    });
    const late = await store.checkPrintStatus(first.job!.id);
    assert.equal(late.status, "Submitted");
    assert.equal(late.providerState, "done");
  }));

test("a failed label shows the Mac's reason and can't be confirmed as printed", () =>
  withBridge(async () => {
    const first = await store.action(action(), "device:1");
    const claimed = (await bridge.claim(0)).job!;
    await bridge.result({
      op: "result",
      id: claimed.id,
      claimId: claimed.claimId,
      outcome: "failed",
      reason:
        "The label printer can't print: it is out of labels. Load a new roll.",
    });
    const job = await store.checkPrintStatus(first.job!.id);
    assert.equal(job.status, "Failed");
    assert.match(
      job.failureReason || "",
      /out of labels.*reprint with a reason/,
    );
    await assert.rejects(store.confirmPrinted(first.job!.id), /failed/);
  }));

test("labels sent through PrintNode are never collected by the bridge", async () => {
  await store.action(action(), "device:1");
  assert.equal(sends, 1);
  await withBridge(async () => {
    assert.equal((await bridge.claim(0)).job, null);
  });
});

test("the bridge endpoint needs the bridge secret", () =>
  withBridge(async () => {
    const call = (auth: string) =>
      bridgePost(
        new Request("http://localhost/api/pickup/bridge", {
          method: "POST",
          headers: { Authorization: auth, "Content-Type": "application/json" },
          body: JSON.stringify({ op: "claim", waitMs: 0 }),
        }),
      );
    assert.equal((await call("")).status, 401);
    assert.equal((await call("Bearer wrong")).status, 401);
    process.env.CRON_SECRET = "test-worker-secret";
    assert.equal((await call("Bearer test-worker-secret")).status, 401);
    const ok = await call("Bearer " + BRIDGE_SECRET);
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), {
      job: null,
      idle: false,
      pollMs: 3000,
    });
  }));

test("the bridge is told to ask quickly around a pickup date and slowly otherwise", () =>
  withBridge(async () => {
    const day = "2026-12-31";
    assert.equal(claimPace(["2026-12-31"], day), 3000);
    assert.equal(claimPace(["2027-01-01"], day), 3000, "the day before");
    assert.equal(claimPace(["2027-01-02"], day), 20000);
    assert.equal(claimPace(["2026-12-30"], day), 20000, "a past pickup");
    assert.equal(claimPace(["2026-12-05", "2027-01-01"], day), 3000);
    assert.equal(claimPace([undefined], day), 3000, "no known date");

    const event = adminDb.doc(`pickupEvents/${key("sheet-12")}`);
    await event.update({ pickupDate: "2020-01-04" });
    const quiet = await bridge.claim(0);
    assert.equal(quiet.pollMs, 20000);
    assert.equal(quiet.idle, false, "an open event still keeps the PC awake");
    // A label is still handed out on a quiet day.
    const sent = await store.action(action(), "device:1");
    assert.equal((await bridge.claim(0)).job?.id, sent.job!.id);
    await event.update({ enabled: false });
    assert.equal((await bridge.claim(0)).idle, true);
  }));

test("the setup check reports when the packing Mac last checked in", () =>
  withBridge(async () => {
    let health = await printerHealth(adminDb);
    assert.equal(health.ok, false);
    assert.match(health.detail, /never checked in/);

    await bridge.heartbeat({
      op: "heartbeat",
      version: "test",
      host: "Packing-Mac",
      printer: { ok: true, detail: "Label printer ready." },
    });
    health = await printerHealth(adminDb);
    assert.equal(health.ok, true);
    assert.match(health.detail, /Packing-Mac\) checked in/);

    await bridge.heartbeat({
      op: "heartbeat",
      version: "print-bridge-2026-12-17.2",
      host: "Packing-Mac",
      printer: { ok: true, detail: "Label printer ready." },
    });
    health = await printerHealth(adminDb);
    assert.equal(health.ok, false);
    assert.match(health.detail, /old print bridge \(print-bridge-2026-12-17\.2\)/);

    await bridge.heartbeat({
      op: "heartbeat",
      version: "test",
      host: "Packing-Mac",
      printer: { ok: false, detail: "it is out of labels" },
    });
    health = await printerHealth(adminDb);
    assert.equal(health.ok, false);
    assert.match(health.detail, /needs attention: it is out of labels/);

    await adminDb
      .doc("pickupBridge/status")
      .update({ lastSeenAt: ago(300000) });
    health = await printerHealth(adminDb);
    assert.equal(health.ok, false);
    assert.match(health.detail, /has not checked in for 5 minutes/);
  }));

const hexOf = (text: string) =>
  Array.from(Buffer.from(text, "utf8"))
    .map((b) => "_" + b.toString(16).padStart(2, "0").toUpperCase())
    .join("");
const noShows = new NoShowStore(adminDb);

test("a No Show on the list checks in as one, prints a NO SHOW label and leaves the list", async () => {
  await adminDb.doc(`pickupEvents/${key("sheet-12")}`).update({ pickupDate: "2026-12-19" });
  await noShows.addPasted({ text: "test household, 12/5/2026\nSecond Housold, 12/5/2026\nLater Person, 12/19/2026" }, "coordinator");
  const [listed] = await store.list("sheet-12");
  assert.equal(listed.noShow?.status, "flagged");
  // The iPad sent no reason (a stale list): the server still makes it a No Show.
  const result = await store.action(action(), "device:1");
  assert.ok(result.checkedInAt);
  const r = (await store.reg(registration.id).get()).data() as Registration;
  assert.equal(r.prepackedReason, "noShow");
  assert.equal(r.previousNoShow, true);
  const job = (await adminDb.collection("pickupJobs").get()).docs[0].data();
  assert.ok(job.zpl.includes(hexOf("NO SHOW - PRE-PACKED BOX")));
  // Used up: the next pickup no longer flags them. The others are still listed;
  // "Later Person" missed this very pickup, so it does not apply to it.
  const left = await noShows.active();
  assert.deepEqual(left.map((e) => e.name).sort(), ["Later Person", "Second Housold"]);
  const used = (await adminDb.collection("noShowList").where("active", "==", false).get()).docs[0].data();
  assert.equal(used.usedFor.registrationId, registration.id);
});

test("Friday review: flag by hand, confirm or dismiss a possible match, record who didn't come", async () => {
  await noShows.addPasted({ text: "Tess Household" }, "coordinator");
  let [r] = await store.list("sheet-12");
  assert.equal(r.noShow?.status, "possible");
  const entryId = r.noShow!.possible[0].id;
  await store.dismissNoShow({ id: r.id, revision: r.revision, entryId }, "coordinator");
  [r] = await store.list("sheet-12");
  assert.equal(r.noShow, null);
  // An iPad still holding the old revision must refresh before checking in.
  await assert.rejects(store.action(action(), "device:1"), /changed/);
  await store.flagNoShow({ id: r.id, revision: r.revision, note: "spouse of a No Show" }, "coordinator");
  [r] = await store.list("sheet-12");
  assert.equal(r.noShow?.status, "flagged");
  assert.equal(r.noShow?.flag?.note, "spouse of a No Show");
  // Re-importing the sheet keeps the decision.
  googleRows = [];
  await store.importSource().catch(() => undefined);
  const kept = (await store.reg(registration.id).get()).data() as Registration;
  assert.equal(kept.noShowFlag?.note, "spouse of a No Show");
  await store.clearNoShow({ id: r.id, revision: kept.revision }, "coordinator");
  [r] = await store.list("sheet-12");
  assert.equal(r.noShow, null);
  // After the pickup: families still expected go on the list with the pickup date.
  await adminDb.doc(`pickupEvents/${key("sheet-12")}`).update({ pickupDate: "2026-12-19" });
  const recorded = await store.recordNoShows({ eventId: "sheet-12", ids: [registration.id] }, "coordinator");
  assert.equal(recorded.added, 1);
  const entry = (await noShows.active()).find((e) => e.name === "Test Household");
  assert.deepEqual(entry?.missed, ["2026-12-19"]);
  assert.equal(entry?.source, "pickup");
  assert.equal((await adminDb.collection("pickupAudit").where("type", "==", "no-show").get()).size, 3);
});

test("packing sees a No Show through the family's ID#, or by name when not on the check-in list", async () => {
  await adminDb.doc(`pickupEvents/${key("sheet-12")}`).update({ pickupDate: "2026-12-19" });
  await noShows.addPasted({ text: "Test Household, 12/5/2026\nNot Checking In, 12/5/2026" }, "coordinator");
  const lookup = await store.noShowLookup("2026-12-19");
  assert.equal(lookup({ foodBankId: "R1", name: "Different Spelling" })?.status, "flagged");
  assert.equal(lookup({ foodBankId: "R9", name: "not checking in" })?.status, "flagged");
  assert.equal(lookup({ foodBankId: "R9", name: "Someone Else" }), null);
  // Practice entries never touch a real pickup.
  await adminDb.doc("noShowList/practice-x").set({
    id: "practice-x", name: "Someone Else", nameKey: "someone else", phoneSearch: "",
    missed: [], active: true, source: "list", addedAt: "", addedBy: "", practice: true,
  });
  assert.equal((await store.noShowLookup("2026-12-19"))({ name: "Someone Else" }), null);
});

test("a name pasted twice becomes one entry with both dates", async () => {
  const result = await noShows.addPasted(
    { text: "# from the sheet\nAmy Poe, 11/21/2026\namy  poe, 12/5/2026" },
    "coordinator",
  );
  assert.deepEqual(result, { added: 1, updated: 0, unchanged: 0 });
  const [e] = await noShows.active();
  assert.equal(e.name, "Amy Poe");
  assert.deepEqual(e.missed, ["2026-11-21", "2026-12-05"]);
  assert.equal(e.active, true);
});

// A fake No Show List tab, on top of the fake workbook the other tests use.
function fakeNoShowTab() {
  const tab: { grid: unknown[][] | null; calls: string[] } = { grid: null, calls: [] };
  const base = globalThis.fetch;
  const col = (c: string) => c.charCodeAt(0) - 65;
  globalThis.fetch = async (input, init) => {
    const url = String(input),
      body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const mine =
      url.includes("No%20Show%20List") ||
      body?.requests?.some((r: { addSheet?: { properties: { title: string } } }) =>
        r.addSheet?.properties.title === "No Show List") ||
      body?.requests?.some((r: { repeatCell?: { range: { sheetId: number } } }) => r.repeatCell?.range.sheetId === 500) ||
      body?.data?.some((d: { range: string }) => d.range.startsWith("'No Show List'"));
    if (url.includes("?fields=")) {
      const listed = await (await base(input, init)).json();
      if (tab.grid)
        listed.sheets.push({
          properties: { sheetId: 500, title: "No Show List", gridProperties: { rowCount: 1000, columnCount: 7 } },
        });
      return Response.json(listed);
    }
    if (!mine) return base(input, init);
    tab.calls.push((init?.method || "GET") + " " + decodeURIComponent(url.split("/spreadsheets/source")[1]));
    if (url.endsWith(":batchUpdate") && !url.includes("/values")) {
      if (body.requests[0].addSheet) {
        tab.grid = [];
        return Response.json({ replies: [{ addSheet: { properties: { sheetId: 500 } } }] });
      }
      return Response.json({ replies: [] });
    }
    const grid = tab.grid!;
    if (url.includes("/values:batchUpdate")) {
      for (const d of body.data) {
        const [, c, r] = /!([A-Z])(\d+)$/.exec(d.range)!;
        (grid[Number(r) - 1] ||= [])[col(c)] = d.values[0][0];
      }
      return Response.json({});
    }
    if (url.includes(":append")) {
      grid.push(...body.values);
      return Response.json({});
    }
    if (init?.method === "PUT") {
      grid[0] = body.values[0];
      return Response.json({});
    }
    const range = decodeURIComponent(url).split("!")[1].split("?")[0];
    return Response.json({
      values: range.startsWith("A1:A") ? grid.map((r) => [r?.[0] ?? ""]) : grid,
    });
  };
  return tab;
}

function ready<T extends { missing: boolean }>(p: T) {
  assert.equal(p.missing, false);
  return p as Extract<T, { added: string[] }>;
}
test("the No Show List tab: refresh with preview, Row IDs, Box given at check-in, new rows after a pickup", async () => {
  const { NoShowSheet } = await import("../src/lib/pickup/no-show-sheet");
  const sheet = new NoShowSheet(adminDb),
    tab = fakeNoShowTab();
  await adminDb.doc(`pickupEvents/${key("sheet-12")}`).update({ pickupDate: "2026-12-19" });
  assert.equal((await sheet.refresh(false, "coordinator")).missing, true);
  assert.equal(tab.grid, null, "a preview writes nothing");
  await sheet.refresh(true, "coordinator");
  assert.deepEqual(tab.grid![0], ["Row ID", "Date missed", "Name", "ID#", "Phone", "Box given", "Note"]);
  // People type rows: the family by another name with its ID#, someone else, a bad row.
  tab.grid!.push(
    ["", 46361, "Spouse Of Test", "R1", "", "", "registered under spouse"],
    ["", "12/5/2026", "Second Household"],
    ["", "12/40", "Bad Date Row"],
  );
  const preview = ready(await sheet.refresh(false, "coordinator"));
  assert.deepEqual(
    [preview.added, preview.problems],
    [["Spouse Of Test", "Second Household"], ["Row 4: “12/40” is not a date."]],
  );
  assert.equal(tab.grid![1][0], "", "a preview assigns no Row IDs");
  await sheet.refresh(true, "coordinator");
  const spouseId = String(tab.grid![1][0]);
  assert.match(spouseId, /^ns-[0-9a-f]{10}$/);
  assert.equal(tab.grid![3][0], "", "an unreadable row is left alone");
  // The ID# flags the registration although the name differs.
  const [listed] = await store.list("sheet-12");
  assert.equal(listed.noShow?.status, "flagged");
  assert.equal(listed.noShow?.entries[0].why, "same ID#");
  await store.action(action(), "device:1");
  const used = (await adminDb.doc(`noShowList/${spouseId}`).get()).data()!;
  assert.equal(used.active, false);
  assert.equal(used.sheetPending, true);
  assert.equal(await sheet.sync(), "synced");
  assert.match(String(tab.grid![1][5]), /^\d{1,2}\/\d{1,2}\/\d{4}$/, "Box given filled in");
  assert.equal((await adminDb.doc(`noShowList/${spouseId}`).get()).data()!.sheetPending, false);
  assert.equal(await sheet.sync(), "not pending");
  // Someone sorts the tab: Box given still lands on the right row next time.
  tab.grid = [tab.grid![0], tab.grid![3], tab.grid![2], tab.grid![1]];
  const second = String(tab.grid[2][0]);
  await new NoShowStore(adminDb).remove(second, "coordinator");
  await sheet.sync();
  assert.match(String(tab.grid[2][5]), /^Taken off /);
  assert.equal(tab.grid[1][5], undefined);
  // After the pickup: a family that did not come becomes a new row, once.
  await adminDb.doc(`pickupRegistrations/${key("sheet:source:12:R2")}`).set({
    ...registration,
    id: "sheet:source:12:R2",
    externalId: "R2",
    ...normalize({ name: "Third Household", phone: "303-555-0199", householdSize: 2 }),
  });
  const ids = ["sheet:source:12:R2"];
  assert.equal((await store.recordNoShows({ eventId: "sheet-12", ids }, "coordinator")).added, 1);
  assert.equal((await store.recordNoShows({ eventId: "sheet-12", ids }, "coordinator")).added, 0);
  await sheet.sync();
  const row = tab.grid.at(-1)!;
  assert.deepEqual(row.slice(1), ["12/19/2026", "Third Household", "R2", "'3035550199", "", ""]);
  // Deleting a row in the tab takes the family off at the next refresh.
  tab.grid = tab.grid.filter((r) => r !== row);
  const after = ready(await sheet.refresh(true, "coordinator"));
  assert.deepEqual(after.removed, ["Third Household"]);
  assert.equal(after.active, 0);
  // Setup never offers the tab as a pickup.
  await assert.rejects(
    store.configureEvent({ sourceSheetId: 500, label: "No Show", configVersion: "0" }),
    /Choose a source pickup tab/,
  );
});
