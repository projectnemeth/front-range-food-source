/**
 * Releases a phone or address profile reservation claimed by the wrong account.
 * Dry run by default: prints the reservation id and owning uid. Pass --apply to delete it.
 *
 *   npm run release-reservation -- --kind phone --value "(303) 555-1234"
 *   npm run release-reservation -- --kind address --value "1 Main St" --apply
 *
 * The value is normalized exactly as registration does. Releasing a reservation alone does
 * not edit the owning profile, but registration also rejects a value still stored on an
 * existing users/* document. When the owner claimed it wrongly, add --clear-owner-field to
 * blank that field on the owner's profile in the same transaction:
 *
 *   npm run release-reservation -- --kind phone --value "(303) 555-1234" --apply --clear-owner-field
 */
import { adminDb } from "../src/lib/firebase-admin";
import { reservationId, reservationValue } from "../src/lib/server/profiles";
async function main() {
  const option = (name: string) => {
    const i = process.argv.indexOf(name);
    return i < 0 ? undefined : process.argv[i + 1];
  };
  const kind = option("--kind");
  const raw = option("--value");
  if ((kind !== "phone" && kind !== "address") || !raw?.trim())
    throw new Error(
      "Usage: npm run release-reservation -- --kind phone|address --value <value> [--apply]",
    );
  const apply = process.argv.includes("--apply");
  const value = reservationValue(kind, raw);
  if (!value) throw new Error("Value is empty after normalization");
  const id = reservationId(kind, value);
  const ref = adminDb.doc(`profileReservations/${id}`);
  const snap = await ref.get();
  const uid = snap.exists ? snap.data()?.uid : undefined;
  console.log(
    JSON.stringify(
      {
        mode: apply ? "apply" : "dry-run",
        kind,
        normalizedValue: value,
        reservationId: id,
        exists: snap.exists,
        ownerUid: uid ?? null,
        ownerProfileExists: uid
          ? (await adminDb.doc(`users/${uid}`).get()).exists
          : false,
      },
      null,
      2,
    ),
  );
  if (!snap.exists) {
    console.error("No reservation found; nothing to release.");
    process.exitCode = 1;
  } else if (apply) {
    const clearOwner = process.argv.includes("--clear-owner-field");
    await adminDb.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      // Abort if the reservation changed since the dry-run details printed above.
      if (!current.updateTime?.isEqual(snap.updateTime!))
        throw new Error("Reservation changed since it was read; rerun.");
      const owner = uid ? adminDb.doc(`users/${uid}`) : null;
      const profile = owner && clearOwner ? await tx.get(owner) : null;
      tx.delete(ref);
      if (owner && profile?.exists) tx.update(owner, { [kind]: "" });
    });
    console.log(
      clearOwner
        ? `Reservation released and ${kind} cleared on the owner's profile.`
        : "Reservation released. The owner's profile still holds the value; add --clear-owner-field if it was claimed wrongly.",
    );
  } else console.log("Dry run only. Rerun with --apply to delete it.");
}
main()
  .catch((error) => {
    console.error(
      error instanceof Error ? error.message : "Release reservation failed",
    );
    process.exitCode = 1;
  })
  .finally(() => adminDb.terminate());
