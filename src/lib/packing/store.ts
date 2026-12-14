import type { Firestore } from "firebase-admin/firestore";
import { PickupError } from "../pickup/model";
import { requestTotals, type OrderSheet } from "../fulfillment/order-sheet";
import {
  dryItemKeys,
  newCode,
  planImport,
  type PackedRecord,
  type PackingOrder,
} from "./model";

// Server-only collections (Firestore rules deny all client access by default):
//   packingOrders/{code}  one family's order for one distribution
//   packingDays/{date}    last import of that distribution
// Same shape as pickup errors, so the shared error response shows the message.
export class PackingError extends PickupError {}

export class PackingStore {
  constructor(
    private readonly db: Firestore,
    private readonly clock = () => new Date().toISOString(),
  ) {}

  private orders() {
    return this.db.collection("packingOrders");
  }

  async ordersFor(pickupDate: string) {
    const snap = await this.orders().where("pickupDate", "==", pickupDate).get();
    return snap.docs
      .map((d) => d.data() as PackingOrder)
      .sort(
        (a, b) =>
          a.content.name.localeCompare(b.content.name, "en", { sensitivity: "base" }) ||
          a.code.localeCompare(b.code),
      );
  }

  /** Re-runnable: unchanged rows are untouched and packing work is never erased. */
  async importSheets(
    pickupDate: string,
    sheets: OrderSheet[],
    meta: { by: string; choicesVerified: boolean; otherDates: number; undated: number },
  ) {
    const existing = await this.ordersFor(pickupDate);
    const plan = planImport(pickupDate, sheets, existing);
    const now = this.clock();
    let writes: [string, Record<string, unknown>, boolean][] = [];
    const taken = new Set<string>();
    for (const c of plan.create) {
      const code = await this.freeCode(taken);
      const order: PackingOrder = {
        code,
        pickupDate,
        sourceKey: c.sourceKey,
        fingerprint: c.fingerprint,
        content: c.content,
        importedAt: now,
        started: null,
        packed: null,
        history: [],
        changedAfterPacking: false,
        missingFromLatestImport: false,
      };
      writes.push([code, order, false]);
    }
    for (const u of plan.update)
      writes.push([
        u.code,
        {
          content: u.content,
          fingerprint: u.fingerprint,
          importedAt: now,
          missingFromLatestImport: false,
          ...(u.changedAfterPacking ? { changedAfterPacking: true } : {}),
        },
        true,
      ]);
    for (const code of plan.returned) writes.push([code, { missingFromLatestImport: false }, true]);
    for (const code of plan.missing) writes.push([code, { missingFromLatestImport: true }, true]);
    while (writes.length) {
      const batch = this.db.batch();
      for (const [code, data, merge] of writes.slice(0, 400)) {
        const ref = this.orders().doc(code);
        if (merge) batch.set(ref, data, { merge: true });
        else batch.create(ref, data);
      }
      await batch.commit();
      writes = writes.slice(400);
    }
    const summary = {
      added: plan.create.length,
      updated: plan.update.length,
      changedAfterPacking: plan.update.filter((u) => u.changedAfterPacking).length,
      unchanged: plan.unchanged.length + plan.returned.length,
      missing: plan.missing.length,
    };
    await this.db
      .collection("packingDays")
      .doc(pickupDate)
      .set({ pickupDate, importedAt: now, importedBy: meta.by, ...meta, summary }, { merge: true });
    return summary;
  }

  private async freeCode(taken: Set<string>) {
    for (let i = 0; i < 20; i++) {
      const code = newCode();
      if (taken.has(code) || (await this.orders().doc(code).get()).exists) continue;
      taken.add(code);
      return code;
    }
    throw new PackingError(503, "Could not create an order code. Try the import again.");
  }

  /** Whether this date is a practice pickup loaded by scripts/practice-data.ts. */
  async isPractice(pickupDate: string) {
    const snap = await this.db
      .collection("batches")
      .where("pickupDate", "==", pickupDate)
      .where("practice", "==", true)
      .limit(1)
      .get();
    return !snap.empty;
  }

  async summary(pickupDate: string) {
    const [orders, day, practice] = await Promise.all([
      this.ordersFor(pickupDate),
      this.db.collection("packingDays").doc(pickupDate).get(),
      this.isPractice(pickupDate),
    ]);
    const current = orders.filter((o) => !o.missingFromLatestImport);
    return {
      pickupDate,
      practice,
      day: day.exists ? day.data() : null,
      families: current.length,
      packed: current.filter((o) => o.packed).length,
      boxes: current.reduce((n, o) => n + (o.packed?.boxes ?? 0), 0),
      totals: requestTotals(
        current.map((o) => ({ ...o.content, rowNumber: 0, timestamp: "", pickupDate })),
      ),
      orders: orders.map((o) => ({
        code: o.code,
        name: o.content.name,
        foodBankId: o.content.foodBankId,
        counts: o.content.counts,
        issues: o.content.issues,
        started: o.started,
        packed: o.packed && {
          by: o.packed.by,
          at: o.packed.at,
          boxes: o.packed.boxes,
          unticked: o.packed.unticked,
          method: o.packed.method ?? "tablet",
          recordedBy: o.packed.recordedBy ?? null,
        },
        changedAfterPacking: o.changedAfterPacking,
        missingFromLatestImport: o.missingFromLatestImport,
      })),
    };
  }

  /** What the packing tablet shows: dry list only, plus counts for Saturday. */
  async forTablet(code: string) {
    const snap = await this.orders().doc(code).get();
    if (!snap.exists) throw new PackingError(404, "No order has that code. Check the code on the sheet.");
    const o = snap.data() as PackingOrder;
    const c = o.content;
    return {
      code: o.code,
      pickupDate: o.pickupDate,
      name: c.name,
      foodBankId: c.foodBankId,
      household: c.household,
      glutenFree: c.glutenFree,
      vegan: c.vegan,
      babyDetails: c.babyDetails,
      note: c.note,
      dry: c.dry.map((s, si) => ({
        heading: s.heading,
        items: s.items.map((item, ii) => ({ key: `${si}:${ii}`, name: item.name, unrecognized: !!item.unrecognized })),
      })),
      saturday: { fresh: c.counts.fresh, frozen: c.counts.frozen },
      started: o.started,
      packed: o.packed,
      changedAfterPacking: o.changedAfterPacking,
      missingFromLatestImport: o.missingFromLatestImport,
    };
  }

  async start(code: string, packer: string) {
    const ref = this.orders().doc(code);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new PackingError(404, "No order has that code.");
      const o = snap.data() as PackingOrder;
      const previous = o.started;
      if (!o.packed) tx.update(ref, { started: { by: packer, at: this.clock() } });
      return { previous };
    });
  }

  /** A box packed from the paper sheet, recorded when someone scans it afterwards. */
  async recordPaper(
    code: string,
    input: { packer: string; recordedBy: string; boxes: number; unticked: string[]; device: string },
  ) {
    const ref = this.orders().doc(code);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new PackingError(404, "No order has that code.");
      const o = snap.data() as PackingOrder;
      const missing = new Set(input.unticked);
      const record: PackedRecord = {
        by: input.packer || "On paper",
        at: this.clock(),
        boxes: input.boxes,
        unticked: dryItemKeys(o.content)
          .filter((i) => missing.has(i.key))
          .map((i) => i.name),
        device: input.device,
        method: "paper",
        recordedBy: input.recordedBy,
      };
      tx.update(ref, {
        packed: record,
        history: [...(o.history ?? []), ...(o.packed ? [o.packed] : [])].slice(-10),
        changedAfterPacking: false,
      });
      return record;
    });
  }

  async finish(code: string, input: { packer: string; boxes: number; ticked: string[]; device: string }) {
    const ref = this.orders().doc(code);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new PackingError(404, "No order has that code.");
      const o = snap.data() as PackingOrder;
      const ticked = new Set(input.ticked);
      const record: PackedRecord = {
        by: input.packer,
        at: this.clock(),
        boxes: input.boxes,
        unticked: dryItemKeys(o.content)
          .filter((i) => !ticked.has(i.key))
          .map((i) => i.name),
        device: input.device,
        method: "tablet",
      };
      tx.update(ref, {
        packed: record,
        history: [...(o.history ?? []), ...(o.packed ? [o.packed] : [])].slice(-10),
        // Re-packing after a change is how the coordinator clears the flag.
        changedAfterPacking: false,
      });
      return record;
    });
  }
}
