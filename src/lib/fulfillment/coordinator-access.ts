import type {
  DocumentSnapshot,
  Firestore,
  Transaction,
} from "firebase-admin/firestore";
import { WorkflowError } from "./workflow";

// Coordinator access to one fulfillment event. A coordinator grant is per event and
// holds only while the account is an application administrator, so demoting an
// administrator removes it everywhere. If no administrator holds an active coordinator
// grant on the event any more (the last one was demoted), any administrator with no
// grant of their own on it may act as its coordinator, so the event can be recovered.
// (If every administrator already has a grant on the event, recovery needs a Firestore
// console edit.) Dry packing (FulfillmentStore.authorize) deliberately stays grant-only:
// a recovering administrator restores it by adding another administrator as coordinator.
export async function coordinatorAccess(
  db: Firestore,
  tx: Transaction,
  eventId: string,
  uid: string,
): Promise<DocumentSnapshot> {
  const event = db.collection("fulfillmentEvents").doc(eventId);
  const [config, grant, user] = await tx.getAll(
    event,
    event.collection("staff").doc(uid),
    db.collection("users").doc(uid),
  );
  const admin = user.data()?.role === "ADMIN";
  if (!config.exists || !admin) throw new WorkflowError("forbidden");
  if (grant.data()?.active === true && grant.data()?.role === "coordinator")
    return config;
  // Someone whose access to this event was explicitly set (revoked, or a packer or
  // runner grant) is never let in by the recovery rule below.
  if (grant.exists) throw new WorkflowError("forbidden");
  const coordinators = await tx.get(
    event
      .collection("staff")
      .where("role", "==", "coordinator")
      .where("active", "==", true)
      .limit(201),
  );
  // An event holds at most 200 staff grants; never conclude "orphaned" from a partial list.
  if (coordinators.size > 200) throw new WorkflowError("forbidden");
  const users = coordinators.empty
    ? []
    : await tx.getAll(
        ...coordinators.docs.map((d) => db.collection("users").doc(d.id)),
      );
  if (users.some((u) => u.data()?.role === "ADMIN"))
    throw new WorkflowError("forbidden");
  return config;
}
