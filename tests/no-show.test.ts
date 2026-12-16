import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applies,
  compare,
  nameKey,
  parsePastedList,
  statusFor,
  type NoShowEntry,
} from "../src/lib/pickup/no-show";

const entry = (name: string, extra: Partial<NoShowEntry> = {}): NoShowEntry => ({
  id: name,
  name,
  nameKey: nameKey(name),
  phoneSearch: "",
  missed: ["2026-12-05"],
  active: true,
  source: "list",
  addedAt: "",
  addedBy: "",
  ...extra,
});

test("the same name ignores case, accents, spaces and punctuation", () => {
  assert.equal(nameKey("  José   O'Neil-Ruiz "), "jose o neil ruiz");
  assert.equal(compare({ name: "JOSE o'neil ruiz" }, entry("José O’Neil Ruiz")), "same name");
});

test("close names and phones are possible, not flagged", () => {
  const close = (a: string, b: string) => compare({ name: a }, entry(b));
  assert.equal(close("Lindqvist Tomas", "Tomas Lindqvist"), "similar name");
  assert.equal(close("Lena Ortiz", "Lena Ortiz Vega"), "similar name");
  assert.equal(close("Nadia Whitfeld", "Nadia Whitfield"), "similar name");
  assert.equal(close("Jess Brandt", "Jessica Brandt"), "similar name");
  assert.equal(
    compare({ name: "Someone Else", phoneSearch: "13035550101" }, entry("X", { phoneSearch: "3035550101" })),
    "same phone",
  );
  // Different people who only share a last name, or very short names.
  assert.equal(close("Maria Osei", "Priya Osei"), null);
  assert.equal(close("Al Kim", "Bo Kim"), null);
  assert.equal(close("Ana Silva", "Ana Silva Vega"), "similar name");
});

test("status: flagged by name or by a coordinator, possible otherwise, dismissals respected", () => {
  const list = [entry("Tomas Lindqvist"), entry("Lena Ortiz Vega")];
  assert.equal(statusFor({ name: "tomas lindqvist", phoneSearch: "" }, list)?.status, "flagged");
  const maybe = statusFor({ name: "Lena Ortiz", phoneSearch: "" }, list);
  assert.equal(maybe?.status, "possible");
  assert.equal(maybe?.possible[0].id, "Lena Ortiz Vega");
  assert.equal(
    statusFor({ name: "Lena Ortiz", phoneSearch: "", noShowDismissed: ["Lena Ortiz Vega"] }, list),
    null,
  );
  const confirmed = statusFor(
    {
      name: "Lena Ortiz",
      phoneSearch: "",
      noShowFlag: { by: "c", at: "", note: "", entryId: "Lena Ortiz Vega" },
    },
    list,
  );
  assert.equal(confirmed?.status, "flagged");
  assert.equal(confirmed?.entries[0].id, "Lena Ortiz Vega");
  // A spouse flagged by hand, with no list entry.
  const spouse = statusFor(
    { name: "Luis Okafor", phoneSearch: "", noShowFlag: { by: "c", at: "", note: "spouse", entryId: null } },
    list,
  );
  assert.equal(spouse?.status, "flagged");
  assert.equal(statusFor({ name: "Nobody Here", phoneSearch: "" }, list), null);
});

test("an entry applies to pickups after the missed date, until it is used", () => {
  const e = entry("A B", { missed: ["2026-12-05"] });
  assert.equal(applies(e, "2026-12-19"), true);
  assert.equal(applies(e, "2026-12-05"), false);
  assert.equal(applies({ ...e, missed: [] }, "2026-12-05"), true);
  assert.equal(applies({ ...e, active: false }, "2026-12-19"), false);
});

test("pasted lists: names with optional dates, years inferred, bad lines reported", () => {
  const { people, problems } = parsePastedList(
    "Jane Doe, 12/6/2026\nJohn Roe\n\nAmy Poe, 12/20\nBea Loe\t2026-11-21\nCal Moe, soon",
    "2026-12-14",
  );
  assert.deepEqual(
    people.map((p) => [p.name, p.missed]),
    [
      ["Jane Doe", "2026-12-06"],
      ["John Roe", null],
      ["Amy Poe", "2025-12-20"],
      ["Bea Loe", "2026-11-21"],
    ],
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /Line 6/);
});
