import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NO_SHOW_HEADERS,
  parseNoShowTab,
  planRefresh,
} from "../src/lib/pickup/no-show-sheet";
import { compare, nameKey, statusFor, type NoShowEntry } from "../src/lib/pickup/no-show";

const TODAY = "2026-12-16";
// 46361 is 2026-12-05 as a spreadsheet day number.
const DEC5 = 46361;

const entry = (id: string, name: string, extra: Partial<NoShowEntry> = {}): NoShowEntry => ({
  id,
  name,
  nameKey: nameKey(name),
  phoneSearch: "",
  missed: ["2026-12-05"],
  active: true,
  source: "list",
  addedAt: "",
  addedBy: "",
  sheet: true,
  externalId: "",
  note: "",
  boxGiven: "",
  ...extra,
});

test("the tab's rows: dates as day numbers or text, phones, blanks skipped, bad rows reported", () => {
  const { rows, problems, unreadable } = parseNoShowTab(
    [
      NO_SHOW_HEADERS,
      ["ns-a", DEC5, "Jane Doe", "R12", 3035550101, "", "spouse is Sam"],
      ["", "12/6", "Pat Lee"],
      [],
      ["", "", "", "", "", "", ""],
      ["ns-b", "not a date", "Bad Date"],
      ["ns-c", DEC5, ""],
      ["ns-a", DEC5, "Copied Row"],
      ["ns-d", "", "No Date", "", "", DEC5 + 35],
    ],
    TODAY,
  );
  assert.deepEqual(
    rows.map((r) => [r.row, r.id, r.missed, r.name, r.externalId, r.phoneSearch, r.boxGiven, r.note]),
    [
      [2, "ns-a", "2026-12-05", "Jane Doe", "R12", "3035550101", "", "spouse is Sam"],
      [3, null, "2026-12-06", "Pat Lee", "", "", "", ""],
      // A copied Row ID is not trusted: the copy gets a new one.
      [8, null, "2026-12-05", "Copied Row", "", "", "", ""],
      [9, "ns-d", null, "No Date", "", "", "1/9/2027", ""],
    ],
  );
  assert.deepEqual(problems, ["Row 6: “not a date” is not a date.", "Row 7: no name."]);
  assert.deepEqual([...unreadable], ["ns-b", "ns-c"]);
});

test("a changed header row stops the refresh", () => {
  assert.throws(
    () => parseNoShowTab([["Name", "Date"]], TODAY),
    /first row of the No Show List tab must be/,
  );
});

test("refresh plan: new rows, edits, Box given, deleted rows, and the app's unsent changes", () => {
  const parsed = parseNoShowTab(
    [
      NO_SHOW_HEADERS,
      ["ns-keep", DEC5, "Jane Doe", "R12"], // ID# added in the tab
      ["", DEC5, "New Person"],
      ["ns-given", DEC5, "Given Person", "", "", "12/12/2026"],
      ["ns-used", DEC5, "Used At Pickup"], // app used it; tab not told yet
      ["ns-bad", "??", "Typo Row"],
    ],
    TODAY,
  );
  const plan = planRefresh(
    parsed,
    [
      entry("ns-keep", "Jane Doe"),
      entry("ns-given", "Given Person"),
      entry("ns-used", "Used At Pickup", { active: false, boxGiven: "1/9/2027", sheetPending: true }),
      entry("ns-gone", "Deleted Row"),
      entry("ns-bad", "Typo Row"),
      entry("ns-new-from-app", "Recorded Today", { sheetPending: true }),
    ],
    { by: "c", at: "now" },
  );
  assert.deepEqual(plan.summary.added, ["New Person"]);
  assert.deepEqual(plan.summary.changed, ["Jane Doe"]);
  assert.deepEqual(plan.summary.given, ["Given Person"]);
  assert.deepEqual(plan.summary.removed, ["Deleted Row"]);
  assert.equal(plan.summary.active, 2); // Jane Doe, New Person
  assert.equal(plan.assignIds.length, 1);
  assert.equal(plan.assignIds[0].row, 3);
  assert.deepEqual(plan.writes.get("ns-keep"), { externalId: "R12" });
  assert.equal(plan.writes.get("ns-given")?.active, false);
  // The unread row and the app's unsent entries are left alone.
  for (const id of ["ns-used", "ns-bad", "ns-new-from-app"]) assert.equal(plan.writes.has(id), false, id);
  // Clearing Box given in the tab puts a family back on the list.
  const reopened = planRefresh(
    parseNoShowTab([NO_SHOW_HEADERS, ["ns-given", DEC5, "Given Person"]], TODAY),
    [entry("ns-given", "Given Person", { active: false, boxGiven: "12/12/2026" })],
    { by: "c", at: "now" },
  );
  assert.deepEqual(reopened.summary.reopened, ["Given Person"]);
  assert.equal(reopened.writes.get("ns-given")?.active, true);
});

test("an ID# in the tab flags that registration exactly", () => {
  const e = entry("ns-1", "Maria Lopez", { externalId: "R77" });
  assert.equal(compare({ name: "Jorge Lopez", externalId: "r77" }, e), "same ID#");
  assert.equal(statusFor({ name: "Jorge Lopez", phoneSearch: "", externalId: "R77" }, [e])?.status, "flagged");
  assert.equal(statusFor({ name: "Jorge Lopez", phoneSearch: "", externalId: "R78" }, [e]), null);
});
