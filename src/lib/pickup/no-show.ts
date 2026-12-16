import { randomUUID } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import { z } from "zod";
import { clean, PickupError, type Registration } from "./model";

// The No Show list: people who missed a pickup. At their next pickup they get a
// pre-packed box instead of their order, so check-in prints a NO SHOW label and the
// packing sheets say not to pack the order. Once they check in, the entry is used up.
//
//   noShowList/{id}   one person on the list (server-only, like every pickup collection)
//
// A registration is matched by name. The same name (ignoring case, accents, spaces and
// punctuation) flags it automatically; a close name or the same phone is only a
// "possible" match until a coordinator confirms it or says it is someone else.
// Coordinators can also flag a registration by hand: a spouse who registered under
// their own name, or a family that used a different name.

export interface NoShowEntry {
  id: string;
  name: string;
  nameKey: string;
  phoneSearch: string;
  /** Pickup dates missed, YYYY-MM-DD, oldest first. May be empty when no date was given. */
  missed: string[];
  active: boolean;
  source: "list" | "pickup";
  addedAt: string;
  addedBy: string;
  /** Rehearsal data: removed by `npm run practice:remove`. */
  practice?: boolean;
  usedAt?: string;
  usedBy?: string;
  usedFor?: { registrationId: string; eventId: string; name: string };
  removedAt?: string;
  removedBy?: string;
  /** A row of the No Show List tab in the registration workbook; the id is its Row ID. */
  sheet?: boolean;
  /** The family's ID# from the tab, when someone filled it in: an exact match. */
  externalId?: string;
  note?: string;
  /** The tab's Box given cell: blank while the family is still owed a pre-packed box. */
  boxGiven?: string;
  /** The app changed this entry and has not written it to the tab yet. */
  sheetPending?: boolean;
}

/** A coordinator's decision on one registration, kept on the registration. */
export interface NoShowFlag {
  by: string;
  at: string;
  note: string;
  /** The list entry confirmed as this family, when the flag came from a possible match. */
  entryId: string | null;
}

export type NoShowMatch = {
  id: string;
  name: string;
  missed: string[];
  why: "same ID#" | "same name" | "similar name" | "same phone";
};
export type NoShowStatus = {
  status: "flagged" | "possible";
  /** Coordinator's flag, if one was set by hand or confirmed. */
  flag: NoShowFlag | null;
  /** Entries that flag the family (same name, or confirmed). */
  entries: NoShowMatch[];
  /** Entries a coordinator still needs to confirm or dismiss. */
  possible: NoShowMatch[];
};

/** Lower case, no accents, letters and digits only, single spaces. */
export function nameKey(name: string) {
  return clean(name)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function editDistance(a: string, b: string, limit: number) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev2: number[] = [],
    prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(
        prev[j] + 1,
        row[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      // A swap of two neighbouring letters counts as one typo.
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d = Math.min(d, prev2[j - 2] + 1);
      row.push(d);
      best = Math.min(best, d);
    }
    if (best > limit) return limit + 1;
    prev2 = prev;
    prev = row;
  }
  return prev[b.length];
}

/** How a registration's name and phone compare with one list entry, or null. */
export function compare(
  person: { name: string; phoneSearch?: string; externalId?: string },
  entry: Pick<NoShowEntry, "nameKey" | "phoneSearch" | "externalId">,
): NoShowMatch["why"] | null {
  if (
    entry.externalId &&
    person.externalId &&
    clean(entry.externalId).toLowerCase() ===
      clean(person.externalId).toLowerCase()
  )
    return "same ID#";
  const a = nameKey(person.name),
    b = entry.nameKey;
  if (a && a === b) return "same name";
  const phone = (person.phoneSearch || "").slice(-10);
  if (phone.length >= 7 && phone === entry.phoneSearch.slice(-10))
    return "same phone";
  if (!a || !b) return null;
  const ta = a.split(" "),
    tb = b.split(" ");
  // First and last name swapped, or one name has an extra middle or second surname.
  const sa = new Set(ta),
    sb = new Set(tb);
  const shared = [...sa].filter((t) => sb.has(t)).length;
  if (shared >= 2 && (shared === sa.size || shared === sb.size))
    return "similar name";
  // One or two typos, scaled to the length of the name.
  const limit = Math.min(a.length, b.length) >= 10 ? 2 : 1;
  if (Math.min(a.length, b.length) >= 6 && editDistance(a, b, limit) <= limit)
    return "similar name";
  // Same last name and a shortened first name: "Jess Brandt" and "Jessica Brandt".
  if (
    ta.length >= 2 &&
    tb.length >= 2 &&
    ta[ta.length - 1] === tb[tb.length - 1] &&
    ta[0].length >= 3 &&
    tb[0].length >= 3 &&
    (ta[0].startsWith(tb[0]) || tb[0].startsWith(ta[0]))
  )
    return "similar name";
  return null;
}

/** Entries that apply to a pickup: still on the list, and missed before that pickup. */
export function applies(entry: NoShowEntry, pickupDate?: string | null) {
  if (!entry.active) return false;
  if (!pickupDate || !entry.missed.length) return true;
  return entry.missed.some((d) => d < pickupDate);
}

/** Whether a registration is a No Show for this pickup, and why. Null when it is not. */
export function statusFor(
  r: Pick<Registration, "name" | "phoneSearch"> & {
    externalId?: string;
    noShowFlag?: NoShowFlag | null;
    noShowDismissed?: string[];
  },
  entries: NoShowEntry[],
): NoShowStatus | null {
  const dismissed = new Set(r.noShowDismissed || []);
  const flagged: NoShowMatch[] = [],
    possible: NoShowMatch[] = [];
  for (const e of entries) {
    if (dismissed.has(e.id)) continue;
    const why =
      r.noShowFlag?.entryId === e.id ? "similar name" : compare(r, e);
    if (!why) continue;
    const match = { id: e.id, name: e.name, missed: e.missed, why };
    if (
      why === "same name" ||
      why === "same ID#" ||
      r.noShowFlag?.entryId === e.id
    )
      flagged.push(match);
    else possible.push(match);
  }
  if (r.noShowFlag || flagged.length)
    return {
      status: "flagged",
      flag: r.noShowFlag || null,
      entries: flagged,
      possible,
    };
  if (possible.length)
    return { status: "possible", flag: null, entries: [], possible };
  return null;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
/**
 * One person per line: a name, optionally followed by a comma and the pickup date
 * they missed (12/6/2026, 2026-12-06 or 12/06). A date without a year takes the
 * most recent one that is not in the future.
 */
export function parsePastedList(text: string, today: string) {
  const people: { name: string; missed: string | null; line: number }[] = [],
    problems: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    // Blank lines and # notes are skipped.
    if (!clean(raw) || clean(raw).startsWith("#")) return;
    const [namePart, ...rest] = raw.split(/[,\t]/);
    const name = clean(namePart),
      dateText = clean(rest.join(" "));
    let missed: string | null = null;
    if (dateText) {
      missed = parseDate(dateText, today);
      if (!missed) {
        problems.push(`Line ${i + 1}: “${dateText}” is not a date.`);
        return;
      }
    }
    if (!nameKey(name) || name.length > 100) {
      problems.push(`Line ${i + 1}: no name.`);
      return;
    }
    people.push({ name, missed, line: i + 1 });
  });
  return { people, problems };
}
/** A missed date as people type it: 12/6/2026, 12/6/26, 12/6 or 2026-12-06. Null if not a date. */
export function parseDate(text: string, today: string) {
  if (ISO.test(text)) return text;
  const m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(text);
  if (!m) return null;
  const month = Number(m[1]),
    day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let year = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
  if (year < 100) year += 2000;
  const pad = (n: number) => String(n).padStart(2, "0");
  let date = `${year}-${pad(month)}-${pad(day)}`;
  if (!m[3] && date > today) date = `${year - 1}-${pad(month)}-${pad(day)}`;
  return date;
}

export const addListSchema = z
  .object({
    text: z.string().max(50000),
    practice: z.boolean().optional(),
  })
  .strict();
export const recordPickupSchema = z
  .object({
    eventId: z.string().max(100),
    ids: z.array(z.string().max(500)).min(1).max(1500),
  })
  .strict();
export const flagSchema = z
  .object({
    id: z.string().max(500),
    revision: z.number().int().positive(),
    note: z.string().trim().max(300).default(""),
    entryId: z.string().max(100).nullish(),
  })
  .strict();
export const unflagSchema = z
  .object({
    id: z.string().max(500),
    revision: z.number().int().positive(),
  })
  .strict();
export const dismissSchema = z
  .object({
    id: z.string().max(500),
    revision: z.number().int().positive(),
    entryId: z.string().max(100),
  })
  .strict();

export const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver" }).format(
    new Date(),
  );

export class NoShowStore {
  constructor(
    private readonly db: Firestore,
    private readonly clock = () => new Date().toISOString(),
  ) {}
  private list() {
    return this.db.collection("noShowList");
  }
  /** Everyone still on the list. */
  async active() {
    const snap = await this.list().where("active", "==", true).get();
    return snap.docs
      .map((d) => d.data() as NoShowEntry)
      .sort((a, b) => a.nameKey.localeCompare(b.nameKey));
  }
  /** Adds pasted names. A name already on the list gets the new date added instead. */
  async addPasted(input: unknown, by: string) {
    const q = addListSchema.parse(input);
    const { people, problems } = parsePastedList(q.text, today());
    if (problems.length)
      throw new PickupError(
        400,
        "Nothing was added. Fix these lines first: " +
          problems.slice(0, 5).join(" ") +
          (problems.length > 5 ? ` (${problems.length - 5} more)` : ""),
      );
    if (!people.length) throw new PickupError(400, "Paste at least one name.");
    if (people.length > 1000)
      throw new PickupError(400, "Add at most 1,000 names at a time.");
    return this.add(
      people.map((p) => ({
        name: p.name,
        phoneSearch: "",
        missed: p.missed,
      })),
      { by, source: "list", practice: !!q.practice },
    );
  }
  async add(
    people: { name: string; phoneSearch: string; missed: string | null }[],
    meta: { by: string; source: NoShowEntry["source"]; practice: boolean },
  ) {
    const current = await this.active();
    const byKey = new Map(current.map((e) => [e.nameKey, e]));
    const now = this.clock();
    let added = 0,
      updated = 0,
      unchanged = 0;
    const writes = new Map<string, Partial<NoShowEntry>>(),
      created = new Set<string>();
    for (const p of people) {
      const k = nameKey(p.name);
      const old = byKey.get(k);
      if (old) {
        const missed = [
          ...new Set([...old.missed, ...(p.missed ? [p.missed] : [])]),
        ].sort();
        const phoneSearch = old.phoneSearch || p.phoneSearch;
        if (
          missed.length === old.missed.length &&
          phoneSearch === old.phoneSearch
        ) {
          unchanged++;
          continue;
        }
        Object.assign(old, { missed, phoneSearch });
        // A name repeated in this same paste is already a whole new entry.
        if (!created.has(old.id)) {
          writes.set(old.id, { missed, phoneSearch });
          updated++;
        }
        continue;
      }
      const entry: NoShowEntry = {
        id: randomUUID(),
        name: p.name,
        nameKey: k,
        phoneSearch: p.phoneSearch,
        missed: p.missed ? [p.missed] : [],
        active: true,
        source: meta.source,
        addedAt: now,
        addedBy: meta.by,
        ...(meta.practice ? { practice: true } : {}),
      };
      byKey.set(k, entry);
      writes.set(entry.id, entry);
      created.add(entry.id);
      added++;
    }
    let batch = this.db.batch(),
      n = 0;
    for (const [id, data] of writes) {
      batch.set(this.list().doc(id), data, { merge: true });
      if (++n % 400 === 0) {
        await batch.commit();
        batch = this.db.batch();
      }
    }
    if (n % 400) await batch.commit();
    return { added, updated, unchanged };
  }
  /**
   * After a pickup: one new entry per family that did not come, as a new row for the
   * No Show List tab. A family already recorded for that date is skipped, so pressing
   * the button twice adds nobody twice. Practice entries never reach the tab.
   */
  async addMissed(
    people: { name: string; phoneSearch: string; externalId: string }[],
    missed: string | null,
    meta: { by: string; practice: boolean },
  ) {
    const already = missed
      ? (
          await this.list().where("missed", "array-contains", missed).get()
        ).docs.map((d) => d.data() as NoShowEntry)
      : [];
    const seen = new Set(
      already
        .filter((e) => !!e.practice === meta.practice)
        .flatMap((e) => [
          "n:" + e.nameKey,
          ...(e.externalId ? ["i:" + e.externalId.toLowerCase()] : []),
        ]),
    );
    const now = this.clock();
    let added = 0,
      skipped = 0,
      batch = this.db.batch();
    for (const p of people) {
      const keys = [
        "n:" + nameKey(p.name),
        ...(p.externalId ? ["i:" + p.externalId.toLowerCase()] : []),
      ];
      if (keys.some((k) => seen.has(k))) {
        skipped++;
        continue;
      }
      keys.forEach((k) => seen.add(k));
      const id = "ns-" + randomUUID().replace(/-/g, "").slice(0, 10);
      const entry: NoShowEntry = {
        id,
        name: p.name,
        nameKey: nameKey(p.name),
        phoneSearch: p.phoneSearch,
        externalId: p.externalId,
        missed: missed ? [missed] : [],
        active: true,
        source: "pickup",
        addedAt: now,
        addedBy: meta.by,
        ...(meta.practice
          ? { practice: true }
          : { sheet: true, sheetPending: true, boxGiven: "", note: "" }),
      };
      batch.set(this.list().doc(id), entry);
      if (++added % 400 === 0) {
        await batch.commit();
        batch = this.db.batch();
      }
    }
    if (added % 400) await batch.commit();
    return { added, skipped };
  }
  /** Takes a person off the list by hand. Kept as a record, never deleted. */
  async remove(id: string, by: string) {
    const ref = this.list().doc(z.string().regex(/^[\w-]{1,100}$/).parse(id));
    return this.db.runTransaction(async (tx) => {
      const e = (await tx.get(ref)).data() as NoShowEntry | undefined;
      if (!e?.active)
        throw new PickupError(404, "That name is no longer on the list.");
      const stamp = this.clock();
      tx.update(ref, {
        active: false,
        removedAt: stamp,
        removedBy: by,
        // The tab is the master list: say there why the row no longer counts.
        ...(e.sheet
          ? { boxGiven: "Taken off " + shortDate(today()), sheetPending: true }
          : {}),
      });
      return { message: e.name + " was taken off the No Show list." };
    });
  }
}

/** 2027-01-09 as 1/9/2027, the way the tab shows dates. */
export function shortDate(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return `${m}/${d}/${y}`;
}
