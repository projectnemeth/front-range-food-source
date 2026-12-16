// Fills the local sandbox database (Firebase emulators only) with fictional families,
// two past pickups, the current pickup with orders, packing progress and a check-in
// list. Run through `npm run sandbox`; it refuses to touch anything but the emulators.
//
// Sandbox logins (test values for the local emulators only, never real accounts):
//   administrator:  sandbox-admin@example.test
//   families:       family01@example.test … family24@example.test
//   password (all): Sandbox-Demo-2026!
import { createHash } from "node:crypto";
import { Temporal } from "@js-temporal/polyfill";
import { adminAuth, adminDb } from "../src/lib/firebase-admin";
import { denverInstant, suggestedPickup } from "../src/lib/dates";
import { buildOrderSheets } from "../src/lib/fulfillment/order-sheet";
import headers from "../src/lib/fulfillment/form-response-headers.json";
import { NoShowStore } from "../src/lib/pickup/no-show";
import { PackingStore } from "../src/lib/packing/store";
import { dryItemKeys } from "../src/lib/packing/model";
import { key, normalize } from "../src/lib/pickup/model";
import { reservationId, reservationValue } from "../src/lib/server/profiles";
import { between, demoFamilies, formRows, orderFor, pick, previousDistributions, rand } from "./demo-data";

export const SANDBOX_PASSWORD = "Sandbox-Demo-2026!";
export const ADMIN_EMAIL = "sandbox-admin@example.test";

if (
  !process.env.FIRESTORE_EMULATOR_HOST ||
  !process.env.FIREBASE_AUTH_EMULATOR_HOST ||
  !process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.startsWith("demo-")
) {
  console.error("Refusing to seed: this only runs against the local sandbox emulators.");
  process.exit(1);
}

const families = demoFamilies({
  uid: (n) => `sandbox-family-${n}`,
  email: (n) => `family${n}@example.test`,
  foodBankId: (i) => `R${1001 + i}`,
});

/** Empties the emulators (their own reset endpoints; nothing else is reachable). */
async function resetAll() {
  const project = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  for (const url of [
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`,
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${project}/accounts`,
  ]) {
    const response = await fetch(url, { method: "DELETE" });
    if (!response.ok) throw new Error(`Could not clear the sandbox (${response.status}).`);
  }
}

async function seedAccounts() {
  await adminAuth.createUser({ uid: "sandbox-admin", email: ADMIN_EMAIL, password: SANDBOX_PASSWORD, emailVerified: true, displayName: "Sandbox Admin" });
  await adminDb.doc("users/sandbox-admin").set({
    uid: "sandbox-admin", email: ADMIN_EMAIL, firstName: "Sandbox", lastName: "Admin", displayName: "Sandbox Admin",
    role: "ADMIN", phone: "3035550199", address: "4881 Cherokee Dr, Castle Rock, CO 80109", county: "Douglas",
    foodBankId: "ADMIN", familySize: { adults: 1, children: 0, seniors: 0, total: 1 }, createdAt: "2026-06-01T15:00:00.000Z",
  });
  for (const [i, f] of families.entries()) {
    await adminAuth.createUser({ uid: f.uid, email: f.email, password: SANDBOX_PASSWORD, emailVerified: true, displayName: f.name });
    // A few joined recently, so "New families (21 days)" has something to show.
    const created = new Date(Date.now() - (i < 3 ? (i + 2) * 86400000 : (40 + i * 9) * 86400000)).toISOString();
    await adminDb.doc(`users/${f.uid}`).set({
      uid: f.uid, email: f.email, firstName: f.first, lastName: f.last, displayName: f.name, role: "USER",
      phone: f.phone, address: f.address, county: f.county, foodBankId: f.foodBankId, familySize: f.familySize, createdAt: created,
    });
    for (const kind of ["phone", "address", "foodBankId"] as const)
      await adminDb
        .doc(`profileReservations/${reservationId(kind, reservationValue(kind, f[kind]))}`)
        .set({ uid: f.uid });
  }
}

async function seedPickups() {
  const current = suggestedPickup();
  const past = previousDistributions(current.pickupDate, 2);
  const now = Date.now();
  const batches = [
    ...past.map((date) => {
      // Past windows: Monday after the one before, to the Tuesday before.
      const [prev] = previousDistributions(date, 1);
      const open = denverInstant(`${Temporal.PlainDate.from(prev).add({ days: 2 })}T09:00`);
      const close = denverInstant(`${Temporal.PlainDate.from(date).subtract({ days: 4 })}T09:00`);
      return { id: `BATCH_sandbox_${date}`, date, open, close, status: "CLOSED" };
    }),
    {
      id: `BATCH_sandbox_${current.pickupDate}`,
      date: current.pickupDate,
      open: denverInstant(current.open),
      close: denverInstant(current.close),
      status: Date.parse(denverInstant(current.open)) <= now ? "OPEN" : "SCHEDULED",
    },
  ];
  for (const [i, b] of batches.entries()) {
    await adminDb.doc(`batches/${b.id}`).set({
      id: b.id, name: `Pickup ${b.date}`, pickupDate: b.date, scheduledOpen: b.open, scheduledClose: b.close,
      status: b.status, createdAt: new Date(Date.parse(b.open) - 86400000).toISOString(),
    });
    const isCurrent = i === batches.length - 1;
    // Past pickups: most families ordered. Current pickup: about two thirds so far,
    // leaving some families free to place an order during a demo.
    const who = isCurrent ? families.filter((_, j) => j % 3 !== 2) : pick(families, between(17, 21));
    const openMs = Date.parse(b.open);
    const span = Math.max(3600000, Math.min(Date.parse(b.close), now) - openMs);
    for (const f of who) {
      const createdAt = new Date(openMs + Math.floor(rand() * span)).toISOString();
      const ref = adminDb.collection("orders").doc();
      await ref.set(orderFor(f, b.id, b.date, createdAt, !isCurrent));
      await adminDb.doc(`orderReservations/${b.id}/users/${f.uid}`).set({ orderId: ref.id });
    }
  }
  const currentBatch = batches.at(-1)!;
  await adminDb.doc("settings/global").set(
    currentBatch.status === "SCHEDULED"
      ? { currentBatchId: batches[1].id, pendingBatchId: currentBatch.id, isFormOpen: null }
      : { currentBatchId: currentBatch.id, pendingBatchId: null, isFormOpen: null },
  );
  return { current: current.pickupDate, who: families.filter((_, j) => j % 3 !== 2) };
}

async function seedPacking(date: string, who: typeof families) {
  const store = new PackingStore(adminDb);
  const { sheets } = buildOrderSheets({
    snapshot: { sheetTitle: "2025", columnCount: 39, headers },
    pickupDate: date,
    rows: formRows(who, () => "12/8/2026 10:00:00"),
  });
  await store.importSheets(date, sheets, { by: ADMIN_EMAIL, choicesVerified: true, otherDates: 0, undated: 0 });
  const orders = await store.ordersFor(date);
  // Some families already packed on the iPad, one with an item left out, two on paper,
  // and one opened but not finished. The rest are waiting.
  for (const [i, o] of orders.slice(0, 5).entries()) {
    const keys = dryItemKeys(o.content).map((k) => k.key);
    await store.finish(o.code, { packer: i % 2 ? "Linda Park" : "Joe Alvarez", boxes: keys.length > 9 ? 2 : 1, ticked: i === 2 ? keys.slice(1) : keys, device: "Sandbox iPad" });
  }
  for (const o of orders.slice(5, 7))
    await store.recordPaper(o.code, { packer: "Ruth", recordedBy: "Joe Alvarez", boxes: 1, unticked: [], device: "Sandbox iPad" });
  if (orders[7]) await store.start(orders[7].code, "Linda Park");
}

async function seedCheckIn(date: string) {
  const id = `sandbox-${date}`;
  const label = new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
  await adminDb.doc(`pickupEvents/${key(id)}`).set({ id, label, sourceSheetId: 1, sourceTitle: label, pickupDate: date, enabled: true });
  for (const f of families) {
    const regId = `sheet:source:1:${f.foodBankId}`;
    await adminDb.doc(`pickupRegistrations/${key(regId)}`).set({
      id: regId, eventId: id, sourceKind: "sheets", sourceSheetId: 1, externalId: f.foodBankId,
      sourceRow: families.indexOf(f) + 2, revision: 1,
      fingerprint: createHash("sha256").update(regId).digest("hex"),
      ...normalize({ name: f.name, phone: f.phone.replace(/(\d{3})(\d{3})(\d{4})/, "($1) $2-$3"), householdSize: f.familySize.total }),
    });
  }
  // The No Show list: one same name (flagged), one same phone and one typo (possible).
  const [same, phone, typo] = [families[10], families[4], families[7]]; // all three ordered
  await new NoShowStore(adminDb).add(
    [
      { name: same.name, phoneSearch: "", missed: previousDistributions(date, 1)[0] },
      { name: "Pat Spouse", phoneSearch: phone.phone, missed: previousDistributions(date, 1)[0] },
      { name: typo.name.slice(0, -1), phoneSearch: "", missed: previousDistributions(date, 1)[0] },
      { name: "Moved Away", phoneSearch: "", missed: null },
    ],
    { by: ADMIN_EMAIL, source: "list", practice: false },
  );
  // No Google Sheet behind the sandbox: keep the attendance export switched off.
  await adminDb.doc("pickupSync/attendance").set({ enabled: false });
}

async function main() {
  const ifEmpty = process.argv.includes("--if-empty");
  if (ifEmpty && (await adminDb.doc("users/sandbox-admin").get()).exists) {
    console.log("Sandbox data already there; keeping it. (npm run sandbox:reset starts over.)");
    return;
  }
  await resetAll();
  await seedAccounts();
  const { current, who } = await seedPickups();
  await seedPacking(current, who);
  await seedCheckIn(current);
  console.log(`Sandbox seeded: ${families.length} fictional families, current pickup ${current}.`);
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => adminDb.terminate());
