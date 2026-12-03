import { ReconciliationStore } from "./reconciliation-store";
import { coordinatorAccess } from "./coordinator-access";
import {
  allocationWorkUnstarted,
  type PackingAllocationDraft,
  type PackingCandidate,
} from "./packing-allocation";
import {
  proposeAllocation,
  validateAllocation,
  type AllocationDraft,
  type AllocationSummary,
} from "./allocation";
import type { Firestore, Transaction } from "firebase-admin/firestore";
import {
  coordinatorCommandSchema,
  coordinatorReadSchema,
  type CoordinatorCommand,
  type EventConfig,
  type ImportDraft,
  type ImportRow,
  type CoordinatorView,
} from "./coordinator-contracts";
import { createFulfillmentOrder, type FulfillmentOrder } from "./model";
import { fulfillmentKey } from "./store";
import { applyCommand, WorkflowError } from "./workflow";
// Pure reads must not take the pessimistic locks of a read-write transaction.
const READ_ONLY = { readOnly: true } as const;

function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw new WorkflowError(code);
}
// Require the complete untouched state, not just an absence of boxes.
function unstarted(order: FulfillmentOrder) {
  if (order.lastReconciliationId || !order.manifest.lines.length) return false;
  return (
    fulfillmentKey(order) ===
    fulfillmentKey({
      ...createFulfillmentOrder(order.manifest),
      version: order.version,
    })
  );
}
export class CoordinatorStore {
  constructor(
    private readonly db: Firestore,
    private readonly clock = () => new Date().toISOString(),
  ) {}
  private event(id: string) {
    return this.db.collection("fulfillmentEvents").doc(id);
  }
  private async coordinator(tx: Transaction, eventId: string, uid: string) {
    const config = await coordinatorAccess(this.db, tx, eventId, uid);
    return config.data() as EventConfig;
  }
  async read(uid: string, input: unknown): Promise<CoordinatorView> {
    const { eventId } = coordinatorReadSchema.parse(input);
    return this.db.runTransaction(async (tx) => {
      const event = await this.coordinator(tx, eventId, uid);
      const staff = await tx.get(
        this.event(eventId).collection("staff").limit(201),
      );
      const locations = await tx.get(
        this.event(eventId).collection("locations").limit(201),
      );
      check(staff.size <= 200 && locations.size <= 200, "setupLimitExceeded");
      const allocations = await tx.get(
        this.event(eventId).collection("allocationItems").limit(201),
      );
      check(allocations.size <= 200, "setupLimitExceeded");
      const reviews = await tx.get(
        this.event(eventId)
          .collection("reconciliations")
          .where("status", "==", "open")
          .limit(201),
      );
      check(reviews.size <= 200, "setupLimitExceeded");
      const claims = await tx.get(
        this.db
          .collection("fulfillmentOrders")
          .where("manifest.eventId", "==", eventId)
          .where("portions.advanceDry.state", "==", "picking")
          .limit(201),
      );
      check(claims.size <= 200, "setupLimitExceeded");
      return {
        claims: claims.docs.map((doc) => {
          const order = doc.data() as FulfillmentOrder;
          return {
            orderId: doc.id,
            household: order.manifest.householdLabel,
            version: order.version,
            control: order.control,
            owner: order.portions.advanceDry.owner,
          };
        }),
        reconciliations: reviews.docs.map((doc) => ({
          id: doc.id,
          orderId: doc.data().orderId,
          household: doc.data().household,
          reason: doc.data().reason,
        })),
        allocations: allocations.docs.map(
          (doc) => doc.data() as AllocationSummary,
        ),
        event: {
          id: eventId,
          label: event.label,
          pickupDate: event.pickupDate,
          enabled: event.enabled,
          status: event.status,
          version: event.version,
          sourceScope: event.sourceScope,
          mappingVersion: event.mappingVersion,
        },
        staff: staff.docs.map((doc) => ({
          uid: doc.id,
          role: doc.data().role,
          active: doc.data().active,
        })),
        locations: locations.docs.map((doc) => ({
          code: doc.data().code,
          capacity: doc.data().capacity,
          count: doc.data().count,
          active: doc.data().active,
        })),
      };
    }, READ_ONLY);
  }
  async execute(uid: string, input: unknown) {
    const command = coordinatorCommandSchema.parse(input);
    if (
      command.action === "reconciliationRead" ||
      command.action === "reconciliationStart" ||
      command.action === "reconciliationPreview" ||
      command.action === "reconciliationApply" ||
      command.action === "reconciliationCancel"
    )
      return new ReconciliationStore(this.db, this.clock).execute(uid, command);
    if (command.action === "releaseClaim")
      return this.releaseClaim(uid, command);
    if (command.action === "preview") return this.preview(uid, command);
    if (command.action === "apply") return this.apply(uid, command);
    if (
      command.action === "allocationPreview" ||
      command.action === "allocationApprove" ||
      command.action === "allocationRead"
    )
      return this.allocation(uid, command);
    if (
      command.action === "packingAllocationPreview" ||
      command.action === "packingAllocationApply"
    )
      return this.packingAllocation(uid, command);
    const event = this.event(command.eventId);
    const receipt = event
      .collection("setupOperations")
      .doc(fulfillmentKey([uid, command.operationId]));
    const fingerprint = fulfillmentKey(command);
    const now = this.clock();
    return this.db.runTransaction(async (tx) => {
      if (command.action === "createEvent") {
        const [admin, existing, prior] = await tx.getAll(
          this.db.collection("users").doc(uid),
          event,
          receipt,
        );
        check(admin.data()?.role === "ADMIN", "forbidden");
        if (prior.exists) {
          check(prior.data()!.fingerprint === fingerprint, "operationConflict");
          return { eventId: command.eventId, replayed: true };
        }
        check(!existing.exists, "eventExists");
        tx.create(event, {
          id: command.eventId,
          label: command.label,
          pickupDate: command.pickupDate,
          sourceScope: command.sourceScope,
          mappingVersion: command.mappingVersion,
          version: 0,
          enabled: false,
          status: "CLOSED",
        });
        tx.create(event.collection("staff").doc(uid), {
          role: "coordinator",
          active: true,
        });
      } else {
        const config = await this.coordinator(tx, command.eventId, uid);
        const prior = await tx.get(receipt);
        if (prior.exists) {
          check(prior.data()!.fingerprint === fingerprint, "operationConflict");
          return { eventId: command.eventId, replayed: true };
        }
        check(config.version === command.expectedVersion, "staleVersion");
        if (command.action === "staff") {
          const ref = event.collection("staff").doc(command.uid);
          const [existing, grants, target] = await Promise.all([
            tx.get(ref),
            tx.get(event.collection("staff").limit(201)),
            tx.get(this.db.collection("users").doc(command.uid)),
          ]);
          // Coordinators may add another administrator as coordinator (to cover an
          // absence) and remove other coordinators, but never change their own grant.
          check(command.uid !== uid, "coordinatorProtected");
          check(
            command.role !== "coordinator" ||
              !command.active ||
              target.data()?.role === "ADMIN",
            "coordinatorRequiresAdmin",
          );
          check(existing.exists || grants.size < 200, "setupLimitExceeded");
          tx.set(ref, { role: command.role, active: command.active });
        } else if (command.action === "location") {
          const ref = event
            .collection("locations")
            .doc(fulfillmentKey(command.code));
          const [existing, locations] = await Promise.all([
            tx.get(ref),
            tx.get(event.collection("locations").limit(201)),
          ]);
          check(existing.exists || locations.size < 200, "setupLimitExceeded");
          const count = existing.data()?.count ?? 0;
          check(Number.isInteger(count) && count >= 0, "invalidLocation");
          check(
            command.capacity >= count && (command.active || count === 0),
            "locationOccupied",
          );
          tx.set(ref, {
            code: command.code,
            capacity: command.capacity,
            active: command.active,
            count,
            orderId: existing.data()?.orderId ?? null,
          });
        } else if (command.enabled) {
          const locations = await tx.get(
            event.collection("locations").where("active", "==", true).limit(1),
          );
          check(!locations.empty, "locationRequired");
        }
        tx.update(event, {
          version: config.version + 1,
          ...(command.action === "setEnabled"
            ? {
                enabled: command.enabled,
                status: command.enabled ? "OPEN" : "CLOSED",
              }
            : {}),
        });
      }
      tx.create(receipt, {
        fingerprint,
        actor: uid,
        at: now,
        action: command.action,
      });
      tx.create(
        event
          .collection("activity")
          .doc(fulfillmentKey([uid, command.operationId])),
        { actor: uid, at: now, command },
      );
      return { eventId: command.eventId, replayed: false };
    });
  }

  /** Returns an abandoned dry claim (e.g. a revoked or absent packer) to the
   * queue. Only the assignment changes; see the "release" workflow command. */
  private async releaseClaim(
    uid: string,
    command: Extract<CoordinatorCommand, { action: "releaseClaim" }>,
  ) {
    const event = this.event(command.eventId);
    const ref = this.db.collection("fulfillmentOrders").doc(command.orderId);
    const key = fulfillmentKey([uid, command.operationId]);
    const receipt = event.collection("setupOperations").doc(key);
    const fingerprint = fulfillmentKey(command);
    const now = this.clock();
    return this.db.runTransaction(async (tx) => {
      await this.coordinator(tx, command.eventId, uid);
      const [prior, snapshot] = await tx.getAll(receipt, ref);
      if (prior.exists) {
        check(prior.data()!.fingerprint === fingerprint, "operationConflict");
        return {
          eventId: command.eventId,
          orderId: command.orderId,
          replayed: true,
        };
      }
      check(
        snapshot.exists &&
          snapshot.data()!.manifest.eventId === command.eventId,
        "orderNotFound",
      );
      const current = snapshot.data() as FulfillmentOrder;
      const release = {
        type: "release" as const,
        stage: "advanceDry" as const,
        reason: command.reason,
      };
      const next = applyCommand(
        current,
        command.expectedVersion,
        { id: uid, eventId: command.eventId, role: "coordinator" },
        release,
        now,
      );
      const previousOwner = current.portions.advanceDry.owner;
      tx.set(ref, next);
      tx.create(receipt, {
        fingerprint,
        actor: uid,
        at: now,
        action: command.action,
      });
      tx.create(ref.collection("activity").doc(`release-${key}`), {
        type: "release",
        command: release,
        actor: uid,
        at: now,
        previousOwner,
        previousVersion: current.version,
        version: next.version,
      });
      tx.create(event.collection("activity").doc(key), {
        actor: uid,
        at: now,
        command,
        previousOwner,
      });
      return {
        eventId: command.eventId,
        orderId: command.orderId,
        replayed: false,
      };
    });
  }

  private async allocation(
    uid: string,
    command: Extract<
      CoordinatorCommand,
      { action: "allocationPreview" | "allocationApprove" | "allocationRead" }
    >,
  ) {
    const event = this.event(command.eventId);
    const draftRef = event
      .collection("allocationDrafts")
      .doc(
        command.action === "allocationPreview"
          ? command.operationId
          : command.draftId,
      );
    const now = this.clock();
    return this.db.runTransaction(
      async (tx) => {
        const config = await this.coordinator(tx, command.eventId, uid);
        const snapshot = await tx.get(draftRef);
        if (command.action === "allocationRead") {
          check(snapshot.exists, "draftNotFound");
          const orders = await tx.get(
            this.db
              .collection("fulfillmentOrders")
              .where("manifest.eventId", "==", command.eventId)
              .limit(201),
          );
          check(orders.size <= 200, "packingCandidateLimit");
          const packingCandidates: PackingCandidate[] = orders.docs.map(
            (doc) => {
              const order = doc.data() as FulfillmentOrder;
              return {
                id: doc.id,
                household: order.manifest.householdLabel,
                version: order.version,
                unstarted: allocationWorkUnstarted(order),
                lines: order.manifest.lines,
              };
            },
          );
          return {
            allocationDraft: snapshot.data() as AllocationDraft,
            packingCandidates,
          };
        }
        const fingerprint = fulfillmentKey(command);
        if (command.action === "allocationPreview") {
          if (snapshot.exists) {
            check(
              snapshot.data()!.actor === uid &&
                snapshot.data()!.fingerprint === fingerprint,
              "operationConflict",
            );
            return { allocationDraft: snapshot.data() as AllocationDraft };
          }
          const item = await tx.get(
            event.collection("allocationItems").doc(command.input.itemId),
          );
          const draft: AllocationDraft = {
            id: draftRef.id,
            eventId: command.eventId,
            actor: uid,
            eventVersion: config.version,
            itemVersion: item.data()?.version ?? 0,
            fingerprint,
            createdAt: now,
            expiresAt: new Date(Date.parse(now) + 30 * 60 * 1000).toISOString(),
            approvedAt: null,
            input: command.input,
            proposed: proposeAllocation(command.input),
          };
          tx.create(draftRef, draft);
          return { allocationDraft: draft };
        }
        check(
          snapshot.exists && snapshot.data()!.actor === uid,
          "draftNotFound",
        );
        const draft = snapshot.data() as AllocationDraft;
        if (draft.approvedAt) {
          check(draft.approvalFingerprint === fingerprint, "operationConflict");
          return { allocationDraft: draft, replayed: true };
        }
        check(Date.parse(draft.expiresAt) > Date.parse(now), "draftExpired");
        check(draft.eventVersion === config.version, "stalePreview");
        const itemRef = event
          .collection("allocationItems")
          .doc(draft.input.itemId);
        const [item, items] = await Promise.all([
          tx.get(itemRef),
          tx.get(event.collection("allocationItems").limit(201)),
        ]);
        check(
          (item.data()?.version ?? 0) === draft.itemVersion,
          "staleAllocation",
        );
        check(item.exists || items.size < 200, "setupLimitExceeded");
        check(!item.data()?.packingPlanId, "allocationAlreadyReleased");
        const allocated = validateAllocation(draft, command.quantities);
        const approved = {
          ...draft,
          approved: command.quantities,
          approvedAt: now,
          approvalFingerprint: fingerprint,
        };
        tx.set(draftRef, approved);
        tx.set(itemRef, {
          itemId: draft.input.itemId,
          item: draft.input.item,
          unit: draft.input.unit,
          available: draft.input.available,
          allocated,
          version: draft.itemVersion + 1,
          draftId: draft.id,
        });
        tx.create(event.collection("activity").doc(`allocation-${draft.id}`), {
          type: "allocationApproved",
          actor: uid,
          at: now,
          draftId: draft.id,
          itemId: draft.input.itemId,
          previousDraftId: item.data()?.draftId ?? null,
        });
        return { allocationDraft: approved, replayed: false };
      },
      command.action === "allocationRead" ? READ_ONLY : undefined,
    );
  }

  private async packingAllocation(
    uid: string,
    command: Extract<
      CoordinatorCommand,
      { action: "packingAllocationPreview" | "packingAllocationApply" }
    >,
  ) {
    const event = this.event(command.eventId);
    const ref = event
      .collection("packingAllocationDrafts")
      .doc(
        command.action === "packingAllocationPreview"
          ? command.operationId
          : command.draftId,
      );
    const now = this.clock();
    return this.db.runTransaction(async (tx) => {
      const config = await this.coordinator(tx, command.eventId, uid);
      const saved = await tx.get(ref);
      if (command.action === "packingAllocationPreview" && saved.exists) {
        check(
          saved.data()!.actor === uid &&
            saved.data()!.fingerprint === fulfillmentKey(command),
          "operationConflict",
        );
        return { packingDraft: saved.data() as PackingAllocationDraft };
      }
      if (command.action === "packingAllocationApply") {
        check(saved.exists && saved.data()!.actor === uid, "draftNotFound");
        const draft = saved.data() as PackingAllocationDraft;
        if (draft.appliedAt) return { packingApplied: true, replayed: true };
        check(Date.parse(draft.expiresAt) > Date.parse(now), "draftExpired");
        check(draft.eventVersion === config.version, "stalePreview");
        const [planDoc, item] = await tx.getAll(
          event.collection("allocationDrafts").doc(draft.planId),
          event.collection("allocationItems").doc(draft.itemId),
        );
        const plan = planDoc.data() as AllocationDraft | undefined;
        check(
          plan?.approvedAt &&
            plan.approved &&
            item.data()?.draftId === draft.planId &&
            item.data()?.version === draft.planVersion,
          "staleAllocation",
        );
        check(!item.data()?.packingPlanId, "allocationAlreadyReleased");
        const orderRefs = draft.rows.map((row) =>
          this.db.collection("fulfillmentOrders").doc(row.orderId),
        );
        const orders = await tx.getAll(...orderRefs);
        const bindingRefs = draft.rows.map((row) =>
          event
            .collection("allocationHouseholds")
            .doc(fulfillmentKey(row.householdKey)),
        );
        const bindings = await tx.getAll(...bindingRefs);
        for (const [i, row] of draft.rows.entries()) {
          const order = orders[i].data() as FulfillmentOrder;
          check(
            !bindings[i].exists || bindings[i].data()!.orderId === row.orderId,
            "packingHouseholdMismatch",
          );
          check(
            orders[i].exists &&
              fulfillmentKey(order) === row.orderFingerprint &&
              allocationWorkUnstarted(order),
            "stalePreview",
          );
        }
        for (const [i, row] of draft.rows.entries()) {
          const order = orders[i].data() as FulfillmentOrder;
          const allocation = {
            planId: plan.id,
            itemId: draft.itemId,
            householdKey: row.householdKey,
            quantity: row.quantity,
            approvedBy: plan.actor,
            appliedBy: uid,
            appliedAt: now,
          };
          if (!bindings[i].exists)
            tx.create(bindingRefs[i], {
              householdKey: row.householdKey,
              orderId: row.orderId,
            });
          tx.update(orderRefs[i], {
            allocations: { ...order.allocations, [row.line.id]: allocation },
            version: order.version + 1,
          });
          tx.create(
            orderRefs[i]
              .collection("activity")
              .doc(`packing-allocation-${draft.id}`),
            {
              type: "packingAllocationApplied",
              actor: uid,
              at: now,
              version: order.version + 1,
              lineId: row.line.id,
              previousQuantity: row.before,
              allocation,
              originalRequest: row.line.originalRequest,
            },
          );
        }
        tx.update(event.collection("allocationItems").doc(draft.itemId), {
          packingPlanId: draft.planId,
        });
        tx.update(ref, { appliedAt: now });
        tx.create(
          event.collection("activity").doc(`packing-allocation-${draft.id}`),
          {
            type: "packingAllocationApplied",
            actor: uid,
            at: now,
            planId: draft.planId,
            draftId: draft.id,
            count: draft.rows.length,
          },
        );
        return { packingApplied: true, replayed: false };
      }
      const planDoc = await tx.get(
        event.collection("allocationDrafts").doc(command.planId),
      );
      const plan = planDoc.data() as AllocationDraft | undefined;
      check(plan?.approvedAt && plan.approved, "allocationNotApproved");
      const item = await tx.get(
        event.collection("allocationItems").doc(plan.input.itemId),
      );
      check(item.data()?.draftId === plan.id, "staleAllocation");
      check(!item.data()?.packingPlanId, "allocationAlreadyReleased");
      check(
        command.links.length === plan.approved.length &&
          new Set(command.links.map((link) => link.householdKey)).size ===
            command.links.length &&
          new Set(command.links.map((link) => link.orderId)).size ===
            command.links.length,
        "allocationHouseholdsChanged",
      );
      const orders = await tx.getAll(
        ...command.links.map((link) =>
          this.db.collection("fulfillmentOrders").doc(link.orderId),
        ),
      );
      const bindings = await tx.getAll(
        ...command.links.map((link) =>
          event
            .collection("allocationHouseholds")
            .doc(fulfillmentKey(link.householdKey)),
        ),
      );
      const rows = command.links.map((link, index) => {
        const share = plan.approved!.find((q) => q.key === link.householdKey);
        const household = plan.input.households.find(
          (h) => h.key === link.householdKey,
        );
        check(share && household, "allocationHouseholdsChanged");
        const order = orders[index].data() as FulfillmentOrder | undefined;
        check(
          order && order.manifest.eventId === command.eventId,
          "packingOrderNotFound",
        );
        check(
          order.manifest.householdLabel === household.label,
          "packingHouseholdMismatch",
        );
        check(
          !bindings[index].exists ||
            bindings[index].data()!.orderId === link.orderId,
          "packingHouseholdMismatch",
        );
        check(
          Object.values(order.allocations ?? {}).every(
            (a) => a.householdKey === link.householdKey,
          ),
          "packingHouseholdMismatch",
        );
        check(allocationWorkUnstarted(order), "packingWorkStarted");
        const line = order.manifest.lines.find(
          (line) => line.id === link.lineId,
        );
        check(
          line &&
            line.item === plan.input.item &&
            line.unit === plan.input.unit &&
            order.manifest.lines.filter(
              (candidate) =>
                candidate.item === plan.input.item &&
                candidate.unit === plan.input.unit,
            ).length === 1,
          "packingItemMismatch",
        );
        check(
          !order.allocations || !Object.hasOwn(order.allocations, line.id),
          "packingLineAlreadyAllocated",
        );
        return {
          householdKey: link.householdKey,
          household: household.label,
          orderId: link.orderId,
          line,
          before: line.quantity,
          quantity: share.quantity,
          reason: share.reason,
          orderFingerprint: fulfillmentKey(order),
        };
      });
      const draft: PackingAllocationDraft = {
        id: ref.id,
        eventId: command.eventId,
        actor: uid,
        eventVersion: config.version,
        planId: plan.id,
        itemId: plan.input.itemId,
        planVersion: item.data()!.version,
        fingerprint: fulfillmentKey(command),
        expiresAt: new Date(Date.parse(now) + 30 * 60 * 1000).toISOString(),
        appliedAt: null,
        rows,
      };
      tx.create(ref, draft);
      return { packingDraft: draft };
    });
  }

  private async preview(
    uid: string,
    command: Extract<CoordinatorCommand, { action: "preview" }>,
  ): Promise<{ draft: ImportDraft }> {
    const event = this.event(command.eventId);
    const draftRef = event.collection("importDrafts").doc(command.operationId);
    const fingerprint = fulfillmentKey(command);
    const now = this.clock();
    return this.db.runTransaction(async (tx) => {
      const config = await this.coordinator(tx, command.eventId, uid);
      const prior = await tx.get(draftRef);
      if (prior.exists) {
        check(
          prior.data()!.fingerprint === fingerprint &&
            prior.data()!.actor === uid,
          "operationConflict",
        );
        return { draft: prior.data() as ImportDraft };
      }
      const sourceRefs = command.manifests.map((manifest) =>
        event
          .collection("sources")
          .doc(fulfillmentKey([manifest.source.kind, manifest.source.key])),
      );
      const sources = await tx.getAll(...sourceRefs);
      const manifests = command.manifests.map((manifest, i) => ({
        ...manifest,
        id:
          sources[i].data()?.orderId ??
          `F_${fulfillmentKey([command.eventId, manifest.source.kind, manifest.source.key]).slice(0, 32)}`,
      }));
      const orders = await tx.getAll(
        ...manifests.map((manifest) =>
          this.db.collection("fulfillmentOrders").doc(manifest.id),
        ),
      );
      const rows: ImportRow[] = manifests.map((manifest, i) => {
        let reason = "";
        if (manifest.eventId !== command.eventId) reason = "Wrong pickup event";
        else if (
          manifest.source.kind !== "googleSheet" ||
          !manifest.source.key.startsWith(`${config.sourceScope}/`) ||
          manifest.source.key.length <= config.sourceScope.length + 1
        )
          reason = "Source does not match this event";
        else if (manifest.mappingVersion !== config.mappingVersion)
          reason = "Mapping version does not match this event";
        else if (
          sourceRefs.filter((ref) => ref.path === sourceRefs[i].path).length > 1
        )
          reason = "Duplicate source identity in this preview";
        else if (sources[i].exists !== orders[i].exists)
          reason = "Source identity requires reconciliation";
        const previous = orders[i].data() as FulfillmentOrder | undefined;
        if (
          !reason &&
          previous &&
          (previous.manifest?.eventId !== command.eventId ||
            previous.manifest?.id !== manifest.id ||
            previous.manifest?.source.kind !== manifest.source.kind ||
            previous.manifest?.source.key !== manifest.source.key)
        )
          reason = "Source identity requires reconciliation";
        const changed =
          previous &&
          fulfillmentKey(previous.manifest) !== fulfillmentKey(manifest);
        if (!reason && changed && !unstarted(previous))
          reason =
            "Existing work has started or is on hold; preserve it and reconcile separately";
        return {
          manifest,
          status: reason
            ? "blocked"
            : changed
              ? "update"
              : orders[i].exists
                ? "unchanged"
                : "new",
          reason:
            reason ||
            (changed ? "Replaces an unstarted order after review" : ""),
          ...(!reason && changed
            ? {
                previousManifest: previous.manifest,
                previousFingerprint: fulfillmentKey(previous),
              }
            : {}),
        };
      });
      const draft: ImportDraft = {
        id: command.operationId,
        eventId: command.eventId,
        actor: uid,
        eventVersion: config.version,
        fingerprint,
        expiresAt: new Date(Date.parse(now) + 30 * 60 * 1000).toISOString(),
        appliedAt: null,
        rows,
      };
      tx.create(draftRef, draft);
      return { draft };
    });
  }
  private async apply(
    uid: string,
    command: Extract<CoordinatorCommand, { action: "apply" }>,
  ) {
    const event = this.event(command.eventId);
    const draftRef = event.collection("importDrafts").doc(command.draftId);
    const now = this.clock();
    return this.db.runTransaction(async (tx) => {
      const config = await this.coordinator(tx, command.eventId, uid);
      const snapshot = await tx.get(draftRef);
      check(snapshot.exists && snapshot.data()!.actor === uid, "draftNotFound");
      const draft = snapshot.data() as ImportDraft;
      if (draft.appliedAt)
        return {
          applied: true,
          replayed: true,
          count: draft.rows.filter((row) => row.status === "new").length,
          updated: draft.rows.filter((row) => row.status === "update").length,
        };
      check(Date.parse(draft.expiresAt) > Date.parse(now), "draftExpired");
      check(draft.eventVersion === config.version, "stalePreview");
      check(
        draft.rows.every((row) => row.status !== "blocked"),
        "previewBlocked",
      );
      const refs = draft.rows.map((row) =>
        this.db.collection("fulfillmentOrders").doc(row.manifest.id),
      );
      const sourceRefs = draft.rows.map((row) =>
        event
          .collection("sources")
          .doc(
            fulfillmentKey([row.manifest.source.kind, row.manifest.source.key]),
          ),
      );
      const records = await tx.getAll(...refs, ...sourceRefs);
      for (const [index, row] of draft.rows.entries()) {
        const existing = records[index],
          source = records[index + refs.length];
        if (row.status === "new")
          check(!existing.exists && !source.exists, "stalePreview");
        else if (row.status === "update") {
          check(
            existing.exists &&
              source.data()?.orderId === row.manifest.id &&
              fulfillmentKey(existing.data()) === row.previousFingerprint &&
              unstarted(existing.data() as FulfillmentOrder),
            "stalePreview",
          );
        } else
          check(
            existing.exists &&
              source.data()?.orderId === row.manifest.id &&
              fulfillmentKey(existing.data()!.manifest) ===
                fulfillmentKey(row.manifest),
            "stalePreview",
          );
      }
      for (const [index, row] of draft.rows.entries())
        if (row.status === "new") {
          tx.create(refs[index], createFulfillmentOrder(row.manifest));
          tx.create(sourceRefs[index], {
            orderId: row.manifest.id,
            source: row.manifest.source,
          });
          tx.create(
            refs[index].collection("activity").doc(`import-${command.draftId}`),
            {
              type: "import",
              actor: uid,
              at: now,
              version: 0,
              draftId: command.draftId,
            },
          );
        }
      for (const [index, row] of draft.rows.entries()) {
        if (row.status !== "update") continue;
        const version = records[index].data()!.version + 1;
        tx.set(refs[index], {
          ...createFulfillmentOrder(row.manifest),
          version,
        });
        tx.update(sourceRefs[index], { source: row.manifest.source });
        tx.create(
          refs[index].collection("activity").doc(`import-${command.draftId}`),
          {
            type: "sourceUpdate",
            actor: uid,
            at: now,
            version,
            draftId: command.draftId,
            previousManifest: row.previousManifest,
            manifest: row.manifest,
          },
        );
      }
      tx.update(draftRef, { appliedAt: now });
      tx.create(event.collection("activity").doc(`import-${command.draftId}`), {
        type: "import",
        actor: uid,
        at: now,
        draftId: command.draftId,
        count: draft.rows.filter((row) => row.status === "new").length,
        updated: draft.rows.filter((row) => row.status === "update").length,
      });
      return {
        applied: true,
        replayed: false,
        count: draft.rows.filter((row) => row.status === "new").length,
        updated: draft.rows.filter((row) => row.status === "update").length,
      };
    });
  }
}
