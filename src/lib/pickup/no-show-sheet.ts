import { randomBytes, randomUUID } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import { columnName } from "./dated-attendance";
import { quote, sheets, tabs, values } from "./google";
import { clean, PickupError } from "./model";
import {
  nameKey,
  parseDate,
  shortDate,
  today,
  type NoShowEntry,
} from "./no-show";

// The No Show List tab in the registration workbook is the master No Show list.
// People add and edit rows there; the app keeps a working copy in Firestore so
// check-in stays fast and works through a Google outage.
//
//   Row ID | Date missed | Name | ID# | Phone | Box given | Note
//
// - Reading is manual: a coordinator presses Refresh, sees a preview, then applies it.
// - The app writes only two things, never rewriting the tab: whole new rows at the
//   bottom ("Show who didn't come"), and the Box given cell of a row it knows by
//   Row ID (when a family collects its pre-packed box, or is taken off by hand).
// - A blank Box given means the family is still owed a pre-packed box.

export const NO_SHOW_TAB = "No Show List";
export const NO_SHOW_HEADERS = [
  "Row ID",
  "Date missed",
  "Name",
  "ID#",
  "Phone",
  "Box given",
  "Note",
];
const LAST = columnName(NO_SHOW_HEADERS.length - 1);
const ROW_ID = /^[\w-]{1,60}$/;
const MAX_ROWS = 5000;

export const newRowId = () => "ns-" + randomBytes(5).toString("hex");

export interface SheetRow {
  /** Row number in the tab, counting the header as row 1. */
  row: number;
  /** Null when the row has no usable Row ID yet. */
  id: string | null;
  missed: string | null;
  name: string;
  externalId: string;
  phoneSearch: string;
  boxGiven: string;
  note: string;
}

/** A spreadsheet day number (days since 1899-12-30) as YYYY-MM-DD. */
function serialDate(n: number) {
  return new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000)
    .toISOString()
    .slice(0, 10);
}
const cell = (v: unknown) =>
  typeof v === "number" || typeof v === "boolean"
    ? String(v)
    : clean(typeof v === "string" ? v : "");

/** Reads the tab's cells (UNFORMATTED_VALUE). Rows it cannot use become problems. */
export function parseNoShowTab(grid: unknown[][], todayIso: string) {
  const header = (grid[0] || []).map((h) => cell(h).toLowerCase());
  if (NO_SHOW_HEADERS.some((h, i) => header[i] !== h.toLowerCase()))
    throw new PickupError(
      409,
      `The first row of the ${NO_SHOW_TAB} tab must be: ${NO_SHOW_HEADERS.join(" | ")}. Nothing was changed.`,
    );
  const rows: SheetRow[] = [],
    problems: string[] = [],
    /** Row IDs on rows that could not be read: their entries are left as they are. */
    unreadable = new Set<string>(),
    seen = new Set<string>();
  grid.slice(1).forEach((raw, i) => {
    const row = i + 2,
      [idCell, dateCell, nameCell, idNumber, phone, boxCell, noteCell] =
        NO_SHOW_HEADERS.map((_, c) => raw[c]);
    if (!NO_SHOW_HEADERS.some((_, c) => cell(raw[c]))) return;
    let id: string | null = cell(idCell);
    if (!ROW_ID.test(id) || seen.has(id)) id = null; // copied or typed: give it a new one
    if (id) seen.add(id);
    const name = cell(nameCell);
    let missed: string | null = null;
    if (typeof dateCell === "number") missed = serialDate(dateCell);
    else if (cell(dateCell)) {
      missed = parseDate(cell(dateCell), todayIso);
      if (!missed) {
        problems.push(`Row ${row}: “${cell(dateCell)}” is not a date.`);
        if (id) unreadable.add(id);
        return;
      }
    }
    if (!nameKey(name) || name.length > 100) {
      problems.push(`Row ${row}: no name.`);
      if (id) unreadable.add(id);
      return;
    }
    const digits = cell(phone).replace(/\D/g, "").slice(-10);
    rows.push({
      row,
      id,
      missed,
      name,
      externalId: cell(idNumber).slice(0, 100),
      phoneSearch: digits.length >= 7 ? digits : "",
      boxGiven:
        typeof boxCell === "number"
          ? shortDate(serialDate(boxCell))
          : cell(boxCell).slice(0, 100),
      note: cell(noteCell).slice(0, 300),
    });
  });
  return { rows, problems, unreadable };
}

export type RefreshPlan = ReturnType<typeof planRefresh>;
/**
 * What a refresh changes in the app's copy. `entries` are the app's tab entries,
 * used or not. Entries the app changed but has not written to the tab yet keep the
 * app's Box given: the tab has not heard about it.
 */
export function planRefresh(
  parsed: ReturnType<typeof parseNoShowTab>,
  entries: NoShowEntry[],
  meta: { by: string; at: string },
) {
  const known = new Map(entries.map((e) => [e.id, e]));
  const writes = new Map<string, Partial<NoShowEntry>>(),
    assignIds: { row: number; id: string }[] = [],
    added: string[] = [],
    changed: string[] = [],
    removed: string[] = [],
    given: string[] = [],
    reopened: string[] = [];
  let active = 0;
  for (const r of parsed.rows) {
    let id = r.id;
    if (!id) {
      do id = newRowId();
      while (known.has(id));
      assignIds.push({ row: r.row, id });
    }
    const old = known.get(id);
    const fields = {
      name: r.name,
      nameKey: nameKey(r.name),
      missed: r.missed ? [r.missed] : [],
      externalId: r.externalId,
      phoneSearch: r.phoneSearch,
      note: r.note,
    };
    const pending = !!old?.sheetPending;
    const boxGiven = pending ? old!.boxGiven || "" : r.boxGiven;
    const isActive = pending ? old!.active : !boxGiven;
    if (isActive) active++;
    if (!old) {
      writes.set(id, {
        id,
        ...fields,
        active: isActive,
        boxGiven,
        source: "list",
        addedAt: meta.at,
        addedBy: meta.by,
        sheet: true,
        sheetPending: false,
      });
      added.push(r.name);
      continue;
    }
    const update: Partial<NoShowEntry> = {};
    for (const [k, v] of Object.entries(fields) as [
      keyof typeof fields,
      unknown,
    ][])
      if (JSON.stringify(old[k] ?? (k === "missed" ? [] : "")) !== JSON.stringify(v))
        Object.assign(update, { [k]: v });
    if (Object.keys(update).length) changed.push(r.name);
    if (!pending && old.active !== isActive) {
      update.active = isActive;
      update.boxGiven = boxGiven;
      if (isActive) {
        reopened.push(r.name);
        Object.assign(update, { removedAt: null, removedBy: null });
      } else {
        given.push(r.name);
        Object.assign(update, {
          removedAt: meta.at,
          removedBy: `${NO_SHOW_TAB} tab`,
        });
      }
    } else if (!pending && (old.boxGiven || "") !== boxGiven)
      update.boxGiven = boxGiven;
    if (Object.keys(update).length) writes.set(id, update);
  }
  const inTab = new Set([
    ...parsed.rows.map((r) => r.id).filter(Boolean),
    ...parsed.unreadable,
  ]);
  for (const e of entries)
    if (!inTab.has(e.id) && e.active && !e.sheetPending) {
      writes.set(e.id, {
        active: false,
        removedAt: meta.at,
        removedBy: `${NO_SHOW_TAB} tab (row deleted)`,
      });
      removed.push(e.name);
    }
  return {
    writes,
    assignIds,
    summary: {
      rows: parsed.rows.length,
      active,
      added,
      changed,
      given,
      reopened,
      removed,
      problems: parsed.problems,
    },
  };
}

/** Text Google keeps as typed: a leading = + - @ would otherwise start a formula. */
const safe = (v: string) => (/^[=+\-@]/.test(v) ? "'" + v : v);
function rowFor(e: NoShowEntry) {
  return [
    e.id,
    e.missed[0] ? shortDate(e.missed[0]) : "",
    safe(e.name),
    safe(e.externalId || ""),
    e.phoneSearch ? "'" + e.phoneSearch : "",
    e.boxGiven || "",
    safe(e.note || ""),
  ];
}

export class NoShowSheet {
  constructor(
    private readonly db: Firestore,
    private readonly clock = () => new Date().toISOString(),
  ) {}
  private list() {
    return this.db.collection("noShowList");
  }
  private syncRef() {
    return this.db.doc("pickupSync/noShowSheet");
  }
  private async tab() {
    return (await tabs()).find((t) => t.title === NO_SHOW_TAB);
  }
  /** Creates the tab with its header row, frozen, and a date check on Date missed. */
  private async createTab() {
    const created = await sheets(":batchUpdate", "POST", {
      requests: [
        {
          addSheet: {
            properties: {
              title: NO_SHOW_TAB,
              gridProperties: {
                rowCount: 1000,
                columnCount: NO_SHOW_HEADERS.length,
                frozenRowCount: 1,
              },
            },
          },
        },
      ],
    });
    const sheetId = created.replies?.[0]?.addSheet?.properties?.sheetId;
    if (!Number.isInteger(sheetId))
      throw new PickupError(503, "Google did not confirm the No Show tab.");
    await sheets(
      "/values/" +
        encodeURIComponent(quote(NO_SHOW_TAB) + "!A1") +
        "?valueInputOption=RAW",
      "PUT",
      { values: [NO_SHOW_HEADERS] },
    );
    await sheets(":batchUpdate", "POST", {
      requests: [
        {
          repeatCell: {
            range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
            cell: { userEnteredFormat: { textFormat: { bold: true } } },
            fields: "userEnteredFormat.textFormat.bold",
          },
        },
        {
          setDataValidation: {
            range: {
              sheetId,
              startRowIndex: 1,
              startColumnIndex: 1,
              endColumnIndex: 2,
            },
            rule: {
              condition: { type: "DATE_IS_VALID" },
              inputMessage: "A date, like 12/6/2026",
              strict: true,
              showCustomUi: true,
            },
          },
        },
      ],
    });
    return { sheetId, title: NO_SHOW_TAB, rows: 1000, columns: 7 };
  }
  private async grid(rows: number) {
    return values(
      NO_SHOW_TAB,
      `A1:${LAST}${Math.min(rows, MAX_ROWS + 1)}`,
      "UNFORMATTED_VALUE",
    );
  }
  /** The app's copy of the tab: every entry from it, used or not. */
  private async entries() {
    const snap = await this.list().where("sheet", "==", true).get();
    return snap.docs.map((d) => d.data() as NoShowEntry);
  }
  private async withLease<T>(fn: () => Promise<T>) {
    const owner = randomUUID(),
      ref = this.syncRef();
    await this.db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).data()?.leaseUntil > Date.now())
        throw new PickupError(
          409,
          "The No Show tab is already being updated. Retry shortly.",
        );
      tx.set(
        ref,
        { leaseOwner: owner, leaseUntil: Date.now() + 5 * 60000 },
        { merge: true },
      );
    });
    try {
      return await fn();
    } finally {
      await this.db.runTransaction(async (tx) => {
        if ((await tx.get(ref)).data()?.leaseOwner === owner)
          tx.update(ref, { leaseUntil: 0 });
      });
    }
  }

  /** Preview (apply false) or apply a refresh from the tab. */
  async refresh(apply: boolean, by: string) {
    const run = async () => {
      let tab = await this.tab();
      if (!tab) {
        if (!apply)
          return {
            missing: true,
            message: `There is no ${NO_SHOW_TAB} tab in the registration workbook yet. Refresh creates it with its header row.`,
          };
        tab = await this.createTab();
      }
      // The app's own changes go to the tab first, so the tab is complete when read.
      if (apply) await this.pushPending(tab.rows);
      if (tab.rows > MAX_ROWS + 1)
        throw new PickupError(
          409,
          `The ${NO_SHOW_TAB} tab has more than ${MAX_ROWS} rows. Move old rows to an archive tab.`,
        );
      const grid = await this.grid(tab.rows);
      const plan = planRefresh(
        parseNoShowTab(grid, today()),
        await this.entries(),
        { by, at: this.clock() },
      );
      if (!apply) return { missing: false, ...plan.summary };
      // Someone may be typing or sorting: only write when two reads agree.
      if (JSON.stringify(await this.grid(tab.rows)) !== JSON.stringify(grid))
        throw new PickupError(
          409,
          `The ${NO_SHOW_TAB} tab changed while it was being read. Try again in a moment.`,
        );
      if (plan.assignIds.length)
        await sheets("/values:batchUpdate", "POST", {
          valueInputOption: "RAW",
          data: plan.assignIds.map((a) => ({
            range: `${quote(NO_SHOW_TAB)}!A${a.row}`,
            values: [[a.id]],
          })),
        });
      let batch = this.db.batch(),
        n = 0;
      for (const [id, data] of plan.writes) {
        batch.set(this.list().doc(id), data, { merge: true });
        if (++n % 400 === 0) {
          await batch.commit();
          batch = this.db.batch();
        }
      }
      if (n % 400) await batch.commit();
      await this.syncRef().set(
        { lastRefresh: this.clock(), lastRefreshBy: by },
        { merge: true },
      );
      const s = plan.summary;
      return {
        missing: false,
        ...s,
        message:
          `${s.active} famil${s.active === 1 ? "y" : "ies"} on the No Show list.` +
          (s.added.length ? ` ${s.added.length} new.` : "") +
          (s.given.length ? ` ${s.given.length} marked Box given in the tab.` : "") +
          (s.removed.length ? ` ${s.removed.length} rows deleted from the tab.` : "") +
          (s.problems.length
            ? ` ${s.problems.length} row${s.problems.length === 1 ? "" : "s"} could not be read and were left as they were.`
            : ""),
      };
    };
    return apply ? this.withLease(run) : run();
  }

  /**
   * Writes the app's changes to the tab: new rows, and Box given for rows it knows.
   * Runs in the background after check-ins and from the worker; failures back off.
   */
  async sync() {
    const ref = this.syncRef();
    const state = (await ref.get()).data();
    if (typeof state?.nextAttemptAt === "number" && Date.now() < state.nextAttemptAt)
      return "waiting to retry";
    const pending = await this.list()
      .where("sheetPending", "==", true)
      .limit(1)
      .get();
    if (pending.empty) return "not pending";
    try {
      await this.withLease(async () => {
        const tab = (await this.tab()) || (await this.createTab());
        await this.pushPending(tab.rows);
      });
      await ref.set(
        { lastPush: this.clock(), failures: 0, nextAttemptAt: null, lastError: null },
        { merge: true },
      );
      return "synced";
    } catch (error) {
      if (error instanceof PickupError && error.message.includes("already being updated"))
        return "sync in progress";
      const failures = (Number(state?.failures) || 0) + 1;
      await ref.set(
        {
          lastError:
            error instanceof PickupError
              ? error.message
              : "Could not write to the No Show tab; the app will retry.",
          failures,
          nextAttemptAt: Date.now() + Math.min(60, 2 ** failures) * 60000,
        },
        { merge: true },
      );
      return "retry pending";
    }
  }

  private async pushPending(tabRows: number) {
    const snap = await this.list()
      .where("sheetPending", "==", true)
      .limit(500)
      .get();
    if (snap.empty) return;
    const pending = snap.docs.map((d) => d.data() as NoShowEntry);
    const ids = await values(NO_SHOW_TAB, `A1:A${Math.min(tabRows, MAX_ROWS + 1)}`);
    const rowOf = new Map<string, number>();
    ids.forEach((r, i) => {
      const id = cell(r[0]);
      if (i > 0 && id && !rowOf.has(id)) rowOf.set(id, i + 1);
    });
    const cells = pending.filter((e) => rowOf.has(e.id)),
      appends = pending.filter((e) => !rowOf.has(e.id));
    if (cells.length)
      await sheets("/values:batchUpdate", "POST", {
        valueInputOption: "USER_ENTERED",
        data: cells.map((e) => ({
          range: `${quote(NO_SHOW_TAB)}!F${rowOf.get(e.id)}`,
          values: [[e.boxGiven || ""]],
        })),
      });
    if (appends.length)
      await sheets(
        "/values/" +
          encodeURIComponent(quote(NO_SHOW_TAB) + `!A1:${LAST}1`) +
          ":append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS",
        "POST",
        { values: appends.map(rowFor) },
      );
    // A sort between reading Row IDs and writing would put Box given on the wrong row.
    // Check, and leave anything doubtful pending so the next sync writes it again.
    const after = cells.length
      ? await values(NO_SHOW_TAB, `A1:A${Math.min(tabRows, MAX_ROWS + 1)}`)
      : [];
    const moved = cells.filter(
      (e) => cell(after[rowOf.get(e.id)! - 1]?.[0]) !== e.id,
    );
    const done = pending.filter((e) => !moved.includes(e));
    await Promise.all(
      done.map((e) =>
        this.db.runTransaction(async (tx) => {
          const ref = this.list().doc(e.id),
            now = (await tx.get(ref)).data() as NoShowEntry | undefined;
          // Changed again while writing: leave it for the next sync.
          if (now && (now.boxGiven || "") === (e.boxGiven || ""))
            tx.update(ref, { sheetPending: false });
        }),
      ),
    );
    if (moved.length)
      throw new PickupError(
        409,
        `The ${NO_SHOW_TAB} tab was sorted while Box given was being written. Check Box given for ${moved.map((e) => e.name).join(", ")}; the app will write it again.`,
      );
  }
}
