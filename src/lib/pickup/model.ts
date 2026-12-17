import { createHash } from "node:crypto";
import { z } from "zod";
export const BUILD = "hosted-2026-12-08.1";
export const key = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const clean = (value: unknown) =>
  String(value ?? "")
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
export const arrivalSchema = z
  .object({
    number: z.string().regex(/^\d{3}$/),
    line: z.enum(["blue", "orange"]),
    vehicle: z.string().max(30).default(""),
  })
  .strict();
export type Arrival = z.infer<typeof arrivalSchema>;
export const printerSchema = z.object({
  // PrintNode's printer ID. The print bridge talks to one printer, so it needs none.
  id: z.number().int().positive().optional(),
  dpi: z.union([z.literal(203), z.literal(300)]),
  widthIn: z.number().min(1.5).max(4.1),
  heightIn: z.number().min(1).max(4),
});
export type Printer = z.infer<typeof printerSchema>;
export interface Candidate {
  key: string;
  name: string;
  phone: string;
  phoneSearch: string;
  householdSize: number | null;
  errors: string[];
  submittedAt: string;
  sourceRow: number;
}
export interface Registration {
  id: string;
  eventId: string;
  revision: number;
  name: string;
  phone: string;
  phoneSearch: string;
  householdSize: number | null;
  errors: string[];
  sourceKind: "sheets" | "walkin";
  sourceSheetId?: number;
  externalId?: string;
  sourceRow?: number;
  sourceSubmittedAt?: string;
  fingerprint?: string;
  groupKey?: string;
  duplicateCandidates?: Candidate[];
  duplicateReview?: {
    groupKey: string;
    candidateKey: string;
    reason: string;
    actor: string;
    reviewedAt: string;
  } | null;
  reviewRequired?: boolean;
  inactive?: boolean;
  sourceMissing?: boolean;
  checkedInAt?: string;
  checkedInBy?: string;
  arrival?: Arrival | null;
  arrivalJobId?: string;
  walkIn?: boolean;
  walkInToken?: string;
  pickupType?: string;
  prepackedReason?: "noShow" | "walkUp" | null;
  previousNoShow?: boolean;
  /** A coordinator marked this family a No Show for this pickup (see no-show.ts). */
  noShowFlag?: import("./no-show").NoShowFlag | null;
  /** No Show list entries a coordinator said are a different person. */
  noShowDismissed?: string[];
}
export interface PickupEvent {
  id: string;
  label: string;
  sourceSheetId: number;
  pickupDate?: string;
  sourceTitle?: string;
  enabled: boolean;
  /** Practice data loaded by scripts/practice-data.ts: never read from or written to Google Sheets. */
  practice?: boolean;
  retiredAt?: string;
  retiredBy?: string;
}
export interface Job {
  id: string;
  registrationId: string;
  eventId: string;
  revision: number;
  action: string;
  token: string;
  status: string;
  copies: number;
  createdAt: string;
  actor: string;
  station: string;
  printerId: number;
  zpl: string;
  /** Who delivers the label. Missing means PrintNode (jobs from before the bridge). */
  provider?: "printnode" | "bridge";
  bridgeState?: BridgeState;
  queuedAt?: string;
  claimId?: string | null;
  claimedAt?: string | null;
  finishedAt?: string | null;
  arrival: Arrival | null;
  prepackedReason: string | null;
  providerId?: string | null;
  providerState?: string | null;
  providerCheckedAt?: string | null;
  failureReason?: string | null;
  confirmedAt?: string | null;
  reason: string;
}
export type BridgeState =
  "queued" | "claimed" | "printed" | "failed" | "expired" | "unknown";
/** A queued label the print bridge has not collected in this time is never printed. */
export const BRIDGE_EXPIRY_MS = 120000;
/** A collected label with no result after this time may or may not have printed. */
export const BRIDGE_LEASE_MS = 45000;
/**
 * The state a bridge job has reached by `nowMs` once its time limits are applied, or
 * null when nothing has run out. Bridge jobs reuse PrintNode's state names
 * (new, sent_to_client, done, error, expired, unknown), so the iPad screens treat both alike.
 */
export function bridgeTimeouts(
  job: Job,
  nowMs = Date.now(),
): Partial<Job> | null {
  if (job.provider !== "bridge") return null;
  if (
    job.bridgeState === "queued" &&
    nowMs - Date.parse(job.queuedAt || job.createdAt) > BRIDGE_EXPIRY_MS
  )
    return { bridgeState: "expired", providerState: "expired" };
  if (
    job.bridgeState === "claimed" &&
    nowMs - Date.parse(job.claimedAt || "") > BRIDGE_LEASE_MS
  )
    return {
      bridgeState: "unknown",
      providerState: "unknown",
      ...(job.status === "Confirmed by staff"
        ? {}
        : {
            status: "Outcome unknown",
            failureReason:
              "The packing computer collected this label but never said whether it printed. Check the printer before reprinting.",
          }),
    };
  return null;
}
export class PickupError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export function normalize(input: {
  name: unknown;
  phone: unknown;
  householdSize: unknown;
}) {
  const name = clean(input.name),
    phone = clean(input.phone),
    size = clean(input.householdSize),
    householdSize = /^\d+$/.test(size) ? Number(size) : null,
    errors: string[] = [];
  if (!name || name.length > 100)
    errors.push("Name must contain 1–100 characters.");
  if (!phone || phone.length > 40)
    errors.push(
      "Phone is missing or too long; confirm No phone if appropriate.",
    );
  if (!householdSize || householdSize > 99)
    errors.push("Review household size (expected 1–99).");
  return {
    name,
    phone,
    householdSize,
    phoneSearch: phone.replace(/\D/g, ""),
    errors,
  };
}
export function parseSheet(headers: unknown[], rows: unknown[][]) {
  const h = headers.map(clean);
  const assumedDateColumn = !h[0] && !h.includes("Date");
  if (assumedDateColumn) h[0] = "Date";
  const columns = [
    "Date",
    "ID#",
    "First & Last Name",
    "Phone Number",
    "Total in Family",
  ].map((name) => {
    const matches = h.flatMap((x, i) => (x === name ? [i] : []));
    if (matches.length !== 1)
      throw new PickupError(409, "Missing or ambiguous source header: " + name);
    return matches[0];
  });
  let last = -1;
  rows.forEach((r, i) => {
    if (clean(r[columns[2]])) last = i;
  });
  const groups = new Map<string, Candidate[]>();
  let sourceRows = 0,
    ignoredAfterList = 0;
  rows.forEach((row, i) => {
    if (!columns.some((col) => clean(row[col]))) return;
    if (i > last) {
      ignoredAfterList++;
      return;
    }
    sourceRows++;
    const externalId = clean(row[columns[1]]);
    if (!externalId || externalId.length > 100)
      throw new PickupError(
        409,
        `Missing ID# at source row ${i + 2}; no records imported.`,
      );
    const data = normalize({
        name: row[columns[2]],
        phone: row[columns[3]],
        householdSize: row[columns[4]],
      }),
      submittedAt = clean(row[columns[0]]);
    if (!submittedAt) data.errors.push("Submission date is missing.");
    const candidate = {
      ...data,
      submittedAt,
      sourceRow: i + 2,
      key: key(
        JSON.stringify([
          submittedAt,
          data.name,
          data.phone,
          data.householdSize,
        ]),
      ),
    };
    groups.set(externalId, [...(groups.get(externalId) || []), candidate]);
  });
  return {
    groups,
    sourceRows,
    ignoredAfterList,
    assumedDateColumn,
    lastListRow: last < 0 ? null : last + 2,
  };
}
export function mergeSource(
  sourceId: string,
  event: PickupEvent,
  externalId: string,
  candidates: Candidate[],
  old?: Registration,
): Registration {
  const sorted = candidates.slice().sort((a, b) => a.key.localeCompare(b.key)),
    groupKey = key(JSON.stringify(sorted.map((x) => x.key))),
    review =
      old?.duplicateReview?.groupKey === groupKey ? old.duplicateReview : null;
  const chosen =
      sorted.find((x) => x.key === review?.candidateKey) || sorted[0],
    reviewRequired = sorted.length > 1 && !review;
  const fingerprint = key(
    JSON.stringify([
      chosen.key,
      groupKey,
      review?.candidateKey || null,
      event.id,
    ]),
  );
  return {
    ...old,
    id: `sheet:${sourceId}:${event.sourceSheetId}:${encodeURIComponent(externalId)}`,
    eventId: event.id,
    sourceKind: "sheets",
    sourceSheetId: event.sourceSheetId,
    externalId,
    name: chosen.name,
    phone: chosen.phone,
    phoneSearch: chosen.phoneSearch,
    householdSize: chosen.householdSize,
    sourceRow: chosen.sourceRow,
    sourceSubmittedAt: chosen.submittedAt,
    errors: [
      ...chosen.errors,
      ...(reviewRequired ? ["Repeated ID#: coordinator review required."] : []),
    ],
    groupKey,
    duplicateCandidates: sorted.length > 1 ? sorted : [],
    duplicateReview: review,
    reviewRequired,
    fingerprint,
    revision: old
      ? old.revision + (old.fingerprint === fingerprint ? 0 : 1)
      : 1,
    inactive: false,
    sourceMissing: false,
  };
}
export const publicJob = (stored: Job) => {
  const job = { ...stored, ...bridgeTimeouts(stored) };
  const { zpl: _zpl, claimId: _claimId, ...safe } = job;
  void _zpl;
  void _claimId;
  return {
    ...safe,
    status:
      job.status === "Sending" &&
      Date.now() - Date.parse(job.createdAt) > 120000
        ? "Outcome unknown"
        : job.status,
  };
};
