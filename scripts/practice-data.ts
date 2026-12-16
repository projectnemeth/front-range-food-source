// Practice data in the LIVE database: fictional families, a practice pickup on a past
// Saturday, and a check-in list, so the team can rehearse the real app end to end
// (real logins, real packing screens, real labels) and then remove every trace.
//
//   npm run practice:status    what is there now
//   npm run practice:load      add the practice families and pickup
//   npm run practice:no-shows  put three practice families on the No Show list
//                              (load does this too; for data loaded before it did)
//   npm run practice:remove    delete everything practice (including any demo orders
//                              the practice families placed in a real pickup)
//
// Needs the live Firebase key: .env.practice (git-ignored) names it, see docs/practice-data.md. The practice families'
// password is generated on load and written to .practice-logins.txt (git-ignored):
// this repository is public, so it is never written anywhere that is committed.
//
// Everything it writes is marked `practice: true` or uses a practice- id, and removal
// only ever touches those. The practice check-in list never reaches Google Sheets
// (see PickupEvent.practice).
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { Temporal } from "@js-temporal/polyfill";
import type { Firestore, Query } from "firebase-admin/firestore";
import { adminAuth, adminDb } from "../src/lib/firebase-admin";
import { denverInstant } from "../src/lib/dates";
import headers from "../src/lib/fulfillment/form-response-headers.json";
import { key, normalize } from "../src/lib/pickup/model";
import { nameKey } from "../src/lib/pickup/no-show";
import { reservationId, reservationValue } from "../src/lib/server/profiles";
import { demoFamilies, formRows, orderFor, previousDistributions, rand } from "./demo-data";

// A Saturday that is never a distribution (the 2nd Saturday), so it can't mix with a real
// pickup. Packing accepts the practice families' rows (IDs PRACTICE-…) for a pickup
// marked practice, and real pickups never take them.
const DATE = "2027-01-09";
const BATCH_ID = `BATCH_practice_${DATE}`;
const EVENT_ID = `practice-${DATE}`;
const SHEET_ID = 900_010_109; // no real tab has this id
const LABEL = "PRACTICE Jan 9";
const ROOT = process.cwd();
// A rehearsal against the emulators must never overwrite the live logins.
const LOGINS = path.join(
  ROOT,
  process.env.FIRESTORE_EMULATOR_HOST ? ".practice-logins.emulator.txt" : ".practice-logins.txt",
);
const CSV = path.resolve(ROOT, "..", "Practice form responses - Jan 9 (fictional).csv");

const families = demoFamilies({
  uid: (n) => `practice-family-${n}`,
  email: (n) => `practice-family${n}@example.test`,
  foodBankId: (i) => `PRACTICE-${String(i + 1).padStart(2, "0")}`,
});
const UIDS = families.map((f) => f.uid);
const ordered = families.filter((_, j) => j % 3 !== 2); // 16 of 24

const project = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
// The live key, or (for rehearsing this script) the local emulators with a demo- project.
const emulated = !!process.env.FIRESTORE_EMULATOR_HOST;
if (!project || (emulated ? !project.startsWith("demo-") : !process.env.FIREBASE_SERVICE_ACCOUNT_KEY && !process.env.GOOGLE_APPLICATION_CREDENTIALS)) {
  console.error("Run this through npm run practice:<status|load|remove>, with the live key set up as docs/practice-data.md says.");
  process.exit(1);
}

async function deleteAll(query: Query) {
  let n = 0;
  for (;;) {
    const snap = await query.limit(400).get();
    if (snap.empty) return n;
    const batch = adminDb.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    n += snap.size;
  }
}
const chunks = <T,>(list: T[], size = 30) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

async function status(db: Firestore = adminDb) {
  const count = async (q: Query) => (await q.count().get()).data().count;
  let orders = 0;
  for (const c of chunks(UIDS)) orders += await count(db.collection("orders").where("userId", "in", c));
  const users = (await db.getAll(...UIDS.map((u) => db.doc(`users/${u}`)))).filter((d) => d.exists).length;
  return {
    families: users,
    orders,
    practicePickup: (await db.doc(`batches/${BATCH_ID}`).get()).exists,
    packingOrders: await count(db.collection("packingOrders").where("pickupDate", "==", DATE)),
    checkInList: await count(db.collection("pickupRegistrations").where("eventId", "==", EVENT_ID)),
    labels: await count(db.collection("pickupJobs").where("eventId", "==", EVENT_ID)),
    noShowList: await count(db.collection("noShowList").where("practice", "==", true)),
  };
}

/**
 * Three practice families on the No Show list, so check-in and packing show all three
 * cases: the same name (flagged), the same phone and a misspelled name (both "possible",
 * for the coordinator to confirm or set aside). Real families never match practice entries.
 */
async function loadNoShows() {
  const missed = ["2026-12-19"];
  const [same, phone, typo] = [families[0], families[1], families[3]];
  const entries = [
    { id: "practice-noshow-1", name: same.name, phoneSearch: "" },
    { id: "practice-noshow-2", name: "Practice Spouse", phoneSearch: phone.phone },
    // Last letter dropped: a typo.
    { id: "practice-noshow-3", name: typo.name.slice(0, -1), phoneSearch: "" },
  ];
  for (const e of entries)
    await adminDb.doc(`noShowList/${e.id}`).set({
      ...e, nameKey: nameKey(e.name), missed, active: true, source: "list",
      addedAt: new Date().toISOString(), addedBy: "practice-data", practice: true,
    });
  console.log(`No Show list: ${entries.map((e) => e.name).join(", ")} (practice)`);
}

function csvCell(v: string) {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

async function load() {
  const before = await status();
  if (before.families || before.practicePickup || before.checkInList || before.packingOrders) {
    console.error("Practice data is already there:", before, "\nRun npm run practice:remove first.");
    process.exit(1);
  }
  const password = `Practice-${randomBytes(6).toString("base64url")}`;
  writeFileSync(
    LOGINS,
    [
      "Practice family logins for the live site (fictional families; git-ignored, do not commit).",
      `Password for all of them: ${password}`,
      "",
      ...families.map((f) => `${f.email}  ${f.name}${ordered.includes(f) ? "  (has a Jan 9 practice order)" : ""}`),
      "",
    ].join("\n"),
    { mode: 0o600 },
  );

  for (const [i, f] of families.entries()) {
    await adminAuth.createUser({ uid: f.uid, email: f.email, password, emailVerified: true, displayName: f.name });
    await adminDb.doc(`users/${f.uid}`).create({
      uid: f.uid, email: f.email, firstName: f.first, lastName: f.last, displayName: f.name, role: "USER",
      phone: f.phone, address: f.address, county: f.county, foodBankId: f.foodBankId, familySize: f.familySize,
      createdAt: new Date(Date.now() - (40 + i * 9) * 86400000).toISOString(), practice: true,
    });
    // create(), never set(): a practice value must not take over a real family's.
    for (const kind of ["phone", "address", "foodBankId"] as const)
      await adminDb
        .doc(`profileReservations/${reservationId(kind, reservationValue(kind, f[kind]))}`)
        .create({ uid: f.uid, practice: true });
  }

  // The practice pickup: ordering closed, 16 orders in, not the app's current pickup.
  // Ordering ran from Monday Dec 7 to the Tuesday before, so the orders are already in.
  const [prev] = previousDistributions(DATE, 3);
  const open = denverInstant(`${Temporal.PlainDate.from(prev).add({ days: 2 })}T09:00`);
  const close = denverInstant(`${Temporal.PlainDate.from(DATE).subtract({ days: 4 })}T09:00`);
  await adminDb.doc(`batches/${BATCH_ID}`).create({
    id: BATCH_ID, name: `PRACTICE pickup ${DATE}`, pickupDate: DATE, scheduledOpen: open, scheduledClose: close,
    status: "CLOSED", createdAt: new Date(Date.parse(open) - 86400000).toISOString(), practice: true,
  });
  const span = Math.min(Date.parse(close), Date.now()) - Date.parse(open);
  for (const f of ordered) {
    const createdAt = new Date(Date.parse(open) + Math.floor(rand() * span)).toISOString();
    const ref = adminDb.collection("orders").doc();
    await ref.create({ ...orderFor(f, BATCH_ID, DATE, createdAt, false), practice: true });
    await adminDb.doc(`orderReservations/${BATCH_ID}/users/${f.uid}`).create({ orderId: ref.id, practice: true });
  }

  // The same 16 families as Google Form responses, for the packing import.
  const rows = formRows(ordered, (i) => `12/${8 + (i % 6)}/2026 ${9 + (i % 9)}:${String((i * 7) % 60).padStart(2, "0")}:00`);
  writeFileSync(CSV, [headers, ...rows.map((r) => r.cells)].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n");

  // The Saturday check-in list: all 24 (8 never ordered, as happens).
  await adminDb.doc(`pickupEvents/${key(EVENT_ID)}`).create({
    id: EVENT_ID, label: LABEL, sourceSheetId: SHEET_ID, sourceTitle: LABEL, pickupDate: DATE, enabled: true, practice: true,
  });
  for (const [i, f] of families.entries()) {
    const regId = `sheet:practice:${SHEET_ID}:${f.foodBankId}`;
    await adminDb.doc(`pickupRegistrations/${key(regId)}`).create({
      id: regId, eventId: EVENT_ID, sourceKind: "sheets", sourceSheetId: SHEET_ID, externalId: f.foodBankId,
      sourceRow: i + 2, revision: 1, practice: true,
      fingerprint: createHash("sha256").update(regId).digest("hex"),
      ...normalize({ name: f.name, phone: f.phone.replace(/(\d{3})(\d{3})(\d{4})/, "($1) $2-$3"), householdSize: f.familySize.total }),
    });
  }
  await loadNoShows();
  console.log("Loaded:", await status());
  console.log(`Logins: ${path.relative(ROOT, LOGINS)}\nForm responses for the packing import: ${CSV}`);
}

async function remove() {
  // Demo orders the practice families placed anywhere, and their one-order-per-pickup locks.
  let orders = 0;
  for (const c of chunks(UIDS)) {
    const snap = await adminDb.collection("orders").where("userId", "in", c).get();
    for (const d of snap.docs) {
      const { batchId, userId } = d.data();
      await adminDb.doc(`orderReservations/${batchId}/users/${userId}`).delete();
      await d.ref.delete();
      orders++;
    }
  }
  orders += await deleteAll(adminDb.collection("orders").where("batchId", "==", BATCH_ID));
  await deleteAll(adminDb.collection(`orderReservations/${BATCH_ID}/users`));
  await adminDb.doc(`batches/${BATCH_ID}`).delete();

  let reservations = 0;
  for (const c of chunks(UIDS)) reservations += await deleteAll(adminDb.collection("profileReservations").where("uid", "in", c));
  for (const u of UIDS) await adminDb.doc(`users/${u}`).delete();
  const auth = await adminAuth.deleteUsers(UIDS);

  const packing = await deleteAll(adminDb.collection("packingOrders").where("pickupDate", "==", DATE));
  await adminDb.doc(`packingDays/${DATE}`).delete();

  // Check-in: registrations (walk-ups too), label jobs and their request tokens.
  const regIds = (await adminDb.collection("pickupRegistrations").where("eventId", "==", EVENT_ID).get()).docs.map((d) => d.data().id as string);
  for (const c of chunks(regIds)) await deleteAll(adminDb.collection("pickupRequests").where("registrationId", "in", c));
  const labels = await deleteAll(adminDb.collection("pickupJobs").where("eventId", "==", EVENT_ID));
  const registrations = await deleteAll(adminDb.collection("pickupRegistrations").where("eventId", "==", EVENT_ID));
  await adminDb.doc(`pickupEvents/${key(EVENT_ID)}`).delete();
  const noShows = await deleteAll(adminDb.collection("noShowList").where("practice", "==", true));

  console.log("Removed:", {
    families: UIDS.length - auth.failureCount, orders, reservations, packing, registrations, labels, noShows,
  });
  console.log("Left:", await status());
}

const command = process.argv[2];
(command === "load"
  ? load()
  : command === "remove"
    ? remove()
    : command === "no-shows"
      ? loadNoShows()
      : status().then((s) => console.log(`Practice data in ${project}:`, s)))
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => adminDb.terminate());
