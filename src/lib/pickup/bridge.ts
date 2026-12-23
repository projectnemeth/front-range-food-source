// Server side of the print bridge: the small program on the packing computer (Mac or Windows PC) that replaces
// PrintNode. The Mac calls out to these operations over HTTPS; nothing calls in to it.
// A label is handed out at most once and is never retried automatically: if the computer
// collects a label and goes quiet, the job becomes "Outcome unknown" and staff reprint
// on purpose, the same rule PrintNode dispatch follows.
import { randomUUID } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import { z } from "zod";
import {
  BRIDGE_EXPIRY_MS,
  PickupError,
  bridgeTimeouts,
  clean,
  type Job,
  type PickupEvent,
} from "./model";
import { dateForPickup } from "./event-order";
import { today } from "./no-show";

/** A bridge that has not checked in for this long is reported as offline. */
export const BRIDGE_STALE_MS = 90000;
const POLL_MS = 1000;
/**
 * Bridges older than this long-poll the claim route, which keeps a Vercel function busy for
 * as long as a pickup event is open (about 48 GB-hours of the 360 free per day).
 */
export const BRIDGE_MIN_VERSION = "print-bridge-2026-12-19.1";
const outdated = (version: unknown) =>
  typeof version === "string" &&
  /^print-bridge-\d{4}-\d{2}-\d{2}\.\d+$/.test(version) &&
  version.localeCompare(BRIDGE_MIN_VERSION, "en", { numeric: true }) < 0;
/** How often the bridge asks for a label on a pickup day and the day before it. */
export const PICKUP_POLL_MS = 3000;
/**
 * How often it asks on other days while an event is open. Every ask costs Vercel CPU, and an
 * event is often open for weeks. Kept under the 30 s after which the iPad calls a label stuck.
 */
export const QUIET_POLL_MS = 20000;
/** The pace for the open events' pickup dates; an event with no known date counts as today. */
export function claimPace(dates: (string | undefined)[], day: string) {
  const tomorrow = new Date(Date.parse(day) + 86400000)
    .toISOString()
    .slice(0, 10);
  return dates.some((d) => !d || d === day || d === tomorrow)
    ? PICKUP_POLL_MS
    : QUIET_POLL_MS;
}
const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const bridgeRequestSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("claim"),
      waitMs: z.number().int().min(0).max(25000).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("result"),
      id: z.string().regex(/^[a-f0-9]{64}$/),
      claimId: z.string().uuid(),
      outcome: z.enum(["printed", "failed", "unknown"]),
      reason: z.string().max(300).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("heartbeat"),
      version: z.string().max(40),
      host: z.string().max(100),
      printer: z
        .object({ ok: z.boolean(), detail: z.string().max(300) })
        .strict(),
    })
    .strict(),
]);
export type BridgeRequest = z.infer<typeof bridgeRequestSchema>;

export class PrintBridge {
  constructor(public db: Firestore) {}
  job(id: string) {
    return this.db.doc(`pickupJobs/${id}`);
  }
  status() {
    return this.db.doc("pickupBridge/status");
  }
  handle(request: BridgeRequest) {
    if (request.op === "claim") return this.claim(request.waitMs ?? 20000);
    if (request.op === "result") return this.result(request);
    return this.heartbeat(request);
  }
  /**
   * Hands out the oldest queued label. With no pickup event open it answers with `idle`, so
   * the computer can check back less often. With one open, `pollMs` says how soon to ask
   * again: quickly around a pickup date, slowly otherwise. Current bridges send `waitMs: 0` and ask again
   * every few seconds; `waitMs` (a server-side wait) is kept only for bridges from before
   * 2026-12-19, and it is costly: Vercel bills provisioned memory for every second it waits.
   */
  async claim(waitMs: number) {
    const open = await this.db
      .collection("pickupEvents")
      .where("enabled", "==", true)
      .get();
    const pollMs = claimPace(
      open.docs.map((d) => {
        const event = d.data() as PickupEvent;
        return (
          event.pickupDate ||
          dateForPickup(event.sourceTitle || event.label, d.createTime.toDate())
        );
      }),
      today(),
    );
    const deadline = Date.now() + waitMs;
    for (;;) {
      const queued = await this.db
        .collection("pickupJobs")
        .where("bridgeState", "==", "queued")
        .limit(10)
        .get();
      const oldestFirst = queued.docs
        .map((d) => d.data() as Job)
        .sort((a, b) => String(a.queuedAt).localeCompare(String(b.queuedAt)));
      for (const candidate of oldestFirst) {
        const claimed = await this.claimOne(candidate.id);
        if (claimed) return { job: claimed, idle: false, pollMs };
      }
      if (open.empty || Date.now() + POLL_MS > deadline)
        return { job: null, idle: open.empty, pollMs };
      await sleep(POLL_MS);
    }
  }
  private claimOne(id: string) {
    return this.db.runTransaction(async (tx) => {
      const ref = this.job(id),
        j = (await tx.get(ref)).data() as Job | undefined;
      if (!j || j.provider !== "bridge" || j.bridgeState !== "queued")
        return null;
      const stamp = now();
      const expired = bridgeTimeouts(j);
      if (expired) {
        // Too old to print now; the iPad shows it as expired and staff reprint on purpose.
        tx.update(ref, { ...expired, providerCheckedAt: stamp });
        return null;
      }
      const claimId = randomUUID();
      tx.update(ref, {
        bridgeState: "claimed",
        providerState: "sent_to_client",
        claimId,
        claimedAt: stamp,
        providerCheckedAt: stamp,
      });
      return {
        id: j.id,
        claimId,
        zpl: j.zpl,
        // The Mac must not send a label after this time, even if it is slow to start.
        notAfter: new Date(
          Date.parse(j.queuedAt || j.createdAt) + BRIDGE_EXPIRY_MS,
        ).toISOString(),
      };
    });
  }
  /** Records what the computer saw. A late answer still counts: it is better than "unknown". */
  async result(request: Extract<BridgeRequest, { op: "result" }>) {
    return this.db.runTransaction(async (tx) => {
      const ref = this.job(request.id),
        j = (await tx.get(ref)).data() as Job | undefined;
      if (
        !j ||
        j.provider !== "bridge" ||
        j.claimId !== request.claimId ||
        !["claimed", "unknown"].includes(j.bridgeState || "")
      )
        throw new PickupError(
          409,
          "This label is no longer waiting for a result.",
        );
      const confirmed = j.status === "Confirmed by staff",
        stamp = now(),
        reason = clean(request.reason).slice(0, 300);
      const change: Partial<Job> =
        request.outcome === "printed"
          ? {
              bridgeState: "printed",
              providerState: "done",
              status: confirmed ? j.status : "Submitted",
              failureReason: null,
            }
          : request.outcome === "failed"
            ? {
                bridgeState: "failed",
                providerState: "error",
                status: confirmed ? j.status : "Failed",
                failureReason:
                  (reason || "The packing computer could not print this label.") +
                  " Fix the printer, then reprint with a reason.",
              }
            : {
                bridgeState: "unknown",
                providerState: "unknown",
                status: confirmed ? j.status : "Outcome unknown",
                failureReason:
                  (reason || "The packing computer lost contact with the printer.") +
                  " The label may have printed. Check before reprinting.",
              };
      tx.update(ref, {
        ...change,
        finishedAt: stamp,
        providerCheckedAt: stamp,
      });
      return { ok: true };
    });
  }
  async heartbeat(request: Extract<BridgeRequest, { op: "heartbeat" }>) {
    await this.status().set({
      version: clean(request.version),
      host: clean(request.host),
      printerOk: request.printer.ok,
      printerDetail: clean(request.printer.detail),
      lastSeenAt: now(),
    });
    return { ok: true };
  }
}

const ago = (ms: number) =>
  ms < 120000
    ? `${Math.max(1, Math.round(ms / 1000))} seconds`
    : `${Math.round(ms / 60000)} minutes`;

/** What the setup checklist shows for the print bridge. */
export async function bridgeHealth(
  db: Firestore,
  nowMs = Date.now(),
): Promise<{ ok: boolean; detail: string }> {
  const s = (await db.doc("pickupBridge/status").get()).data();
  if (!s?.lastSeenAt)
    return {
      ok: false,
      detail:
        "The print bridge on the packing computer has never checked in. Install it (tools/print-bridge) and make sure its secret matches PICKUP_BRIDGE_SECRET.",
    };
  const quiet = nowMs - Date.parse(s.lastSeenAt);
  const mac = s.host ? `The packing computer (${s.host})` : "The packing computer";
  if (!(quiet < BRIDGE_STALE_MS))
    return {
      ok: false,
      detail: `${mac} has not checked in for ${ago(quiet)}. Make sure it is on, awake and online, and that the print bridge is running.`,
    };
  if (!s.printerOk)
    return {
      ok: false,
      detail: `${mac} is online, but the label printer needs attention: ${s.printerDetail || "no status reported"}`,
    };
  if (outdated(s.version))
    return {
      ok: false,
      detail: `${mac} is running an old print bridge (${s.version}) that keeps the app's server busy whenever a pickup event is open and can use up the free Vercel allowance. Install the current version from tools/print-bridge.`,
    };
  return {
    ok: true,
    detail: `${mac} checked in ${ago(quiet)} ago. ${s.printerDetail || "Label printer ready."} Verify physical labels before live use.`,
  };
}
