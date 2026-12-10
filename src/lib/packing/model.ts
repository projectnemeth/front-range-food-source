import { createHash, randomInt } from "node:crypto";
import { z } from "zod";
import type { OrderSheet } from "../fulfillment/order-sheet";

// Digital dry prepacking: one record per family per distribution, found by a short
// code printed (and QR-encoded) on the family's Saturday sheet.

// No 0/O, 1/I/L, 2/Z, 5/S or 8/B: a volunteer types these from paper.
export const CODE_ALPHABET = "34679ACDEFGHJKMNPQRTUVWXY";
export const codeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(new RegExp(`^[${CODE_ALPHABET}]{4}$`));
export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export function newCode() {
  return Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
}

export const packerSchema = z
  .string()
  .transform((s) => s.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim())
  .pipe(z.string().min(3).max(60).regex(/\S+ \S+/, "First and last name"));

export const finishSchema = z
  .object({
    action: z.literal("finish"),
    code: codeSchema,
    packer: packerSchema,
    boxes: z.number().int().min(1).max(20),
    /** Item keys ("section:item") the packer ticked. */
    ticked: z.array(z.string().max(20)).max(300),
  })
  .strict();
/**
 * A family packed from the paper sheet, recorded afterwards by someone with an iPad
 * (or the coordinator) who scans the sheet on the finished box.
 */
export const paperSchema = z
  .object({
    action: z.literal("paper"),
    code: codeSchema,
    /** Whatever the packer wrote on the sheet; often a first name or initials. */
    packer: z
      .string()
      .transform((s) => s.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim())
      .pipe(z.string().max(60)),
    /** Who is recording it. The coordinator page sends none and is named from its sign-in. */
    recordedBy: packerSchema.optional(),
    boxes: z.number().int().min(1).max(20),
    /** Item keys left unticked on the sheet, if the recorder noted any. */
    unticked: z.array(z.string().max(20)).max(300),
  })
  .strict();
export const startSchema = z
  .object({ action: z.literal("start"), code: codeSchema, packer: packerSchema })
  .strict();

/** The family's sheet content, as stored and shown. Contact columns never get here. */
export type PackingContent = Omit<OrderSheet, "rowNumber" | "timestamp" | "pickupDate">;

export type PackedRecord = {
  by: string;
  at: string;
  boxes: number;
  /** Names of dry items left unticked when the packer finished anyway. */
  unticked: string[];
  device: string;
  /** How it was packed. Older records, from before paper packing, were all on the iPad. */
  method?: "tablet" | "paper";
  /** For paper: who scanned the finished box (the packer is in `by`). */
  recordedBy?: string;
};

export type PackingOrder = {
  code: string;
  pickupDate: string;
  /** Distribution date + response row: stable across re-imports of the same tab. */
  sourceKey: string;
  fingerprint: string;
  content: PackingContent;
  importedAt: string;
  started: { by: string; at: string } | null;
  packed: PackedRecord | null;
  history: PackedRecord[];
  changedAfterPacking: boolean;
  missingFromLatestImport: boolean;
};

export function contentOf(sheet: OrderSheet): PackingContent {
  // Strip the source locators; keep everything shown on the sheet.
  const { rowNumber, timestamp, pickupDate, ...content } = sheet;
  void rowNumber;
  void timestamp;
  void pickupDate;
  return content;
}
export const fingerprint = (content: PackingContent) =>
  createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 32);

/** Item keys for the dry list, in display order. */
export function dryItemKeys(content: PackingContent) {
  return content.dry.flatMap((section, s) =>
    section.items.map((item, i) => ({ key: `${s}:${i}`, name: item.name })),
  );
}

export type ImportPlan = {
  create: { sourceKey: string; content: PackingContent; fingerprint: string }[];
  update: { code: string; content: PackingContent; fingerprint: string; changedAfterPacking: boolean }[];
  unchanged: string[];
  missing: string[];
  returned: string[];
};

/**
 * Re-importing the same tab is safe: rows are matched by response row, unchanged
 * rows are left alone, and packing work is never erased. A packed order whose
 * answers changed keeps its packing record and is flagged for the coordinator.
 * Rows that disappeared are flagged, never deleted.
 */
export function planImport(
  pickupDate: string,
  sheets: OrderSheet[],
  existing: Pick<PackingOrder, "code" | "sourceKey" | "fingerprint" | "packed" | "missingFromLatestImport">[],
): ImportPlan {
  const bySource = new Map(existing.map((o) => [o.sourceKey, o]));
  const seen = new Set<string>();
  const plan: ImportPlan = { create: [], update: [], unchanged: [], missing: [], returned: [] };
  for (const sheet of sheets) {
    const sourceKey = `${pickupDate}:${sheet.rowNumber}`;
    seen.add(sourceKey);
    const content = contentOf(sheet);
    const print = fingerprint(content);
    const order = bySource.get(sourceKey);
    if (!order) plan.create.push({ sourceKey, content, fingerprint: print });
    else if (order.fingerprint !== print)
      plan.update.push({
        code: order.code,
        content,
        fingerprint: print,
        changedAfterPacking: order.packed !== null,
      });
    else if (order.missingFromLatestImport) plan.returned.push(order.code);
    else plan.unchanged.push(order.code);
  }
  for (const order of existing)
    if (!seen.has(order.sourceKey) && !order.missingFromLatestImport) plan.missing.push(order.code);
  return plan;
}
