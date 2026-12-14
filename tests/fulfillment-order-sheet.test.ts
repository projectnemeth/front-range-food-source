import { test } from "node:test";
import assert from "node:assert/strict";
import headers from "../src/lib/fulfillment/form-response-headers.json";
import { choiceColumns } from "../src/lib/fulfillment/form-choices";
import {
  buildOrderSheets,
  decodeChoices,
  requestTotals,
} from "../src/lib/fulfillment/order-sheet";

// Fictional households and synthetic answers only.
const options = (index: number) => choiceColumns.find((c) => c.index === index)!.options;
const names = (cell: string, index: number) =>
  decodeChoices(cell, options(index)).map((i) => (i.unrecognized ? `?${i.name}` : i.name));

test("choices with commas inside their labels stay whole", () => {
  assert.deepEqual(
    names(
      "Beef/Res, Prepared Meals (Pizza, Lasagna, etc.) / Comidas Preparadas (Pizza, Lasaña, etc.), Ice Cream/Helado",
      32,
    ),
    ["Beef", "Prepared Meals (Pizza, Lasagna, etc.)", "Ice Cream"],
  );
  assert.deepEqual(
    names("Other Dairy (yogurt, etc.)/Otros productos lácteos (yogur), Fresh Fruits/ Frutas frescas", 27),
    ["Other Dairy (yogurt, etc.)", "Fresh Fruits"],
  );
});

test("spacing, case and longer names that start with a shorter one", () => {
  assert.deepEqual(names("rice /arroz,  Ramen", 23), ["Rice", "Ramen"]);
  assert.deepEqual(names("Drinks/Bebidas, Energy Drinks/Bebidas energéticas", 26), [
    "Drinks",
    "Energy Drinks",
  ]);
  assert.deepEqual(names("Canned other kinds of fish/Enlatado otro fis, Canned Goods", 23), [
    "Canned Fish (other kinds)",
    "Canned Goods",
  ]);
});

test("every label on the live form decodes, alone and all together", () => {
  for (const column of choiceColumns) {
    for (const o of column.options)
      assert.deepEqual(decodeChoices(o.label, column.options), [{ name: o.name }], o.label);
    // Google Forms joins ticked labels with ", " in form order.
    assert.deepEqual(
      decodeChoices(column.options.map((o) => o.label).join(", "), column.options).map((i) => i.name),
      column.options.map((o) => o.name),
    );
  }
  // Row 2's "Other" write-in is appended after the ticked labels.
  assert.deepEqual(names("Chicken/Canned/pollo enlatado, Garbonzo Beans/, Lentils, dry", 23), [
    "Canned Chicken",
    "Garbanzo Beans",
    "?Lentils, dry",
  ]);
  // A reworded Spanish half still matches on the English part.
  assert.deepEqual(names("Tuna/atún en lata, Pudding / budín", 23), ["Tuna", "?Pudding / budín"]);
});

test("unlisted choices are kept verbatim and flagged, never dropped", () => {
  assert.deepEqual(names("Mystery item/Algo, Rice/arroz", 23), ["?Mystery item/Algo", "Rice"]);
  assert.deepEqual(names("Rice/arroz, Lentils (dry), Ramen", 23), ["Rice", "?Lentils (dry)", "Ramen"]);
  assert.deepEqual(names("Rice/arroz, Something else entirely", 23), [
    "Rice",
    "?Something else entirely",
  ]);
  assert.deepEqual(names("   ", 23), []);
});

const row = (rowNumber: number, overrides: Record<number, string>) => {
  const cells = Array<string>(39).fill("");
  cells[0] = "12/8/2026 10:00:00"; // Ordering window for Saturday, December 19.
  for (const [i, v] of Object.entries(overrides)) cells[Number(i)] = v;
  return { rowNumber, cells };
};
const input = (rows: ReturnType<typeof row>[]) => ({
  snapshot: { sheetTitle: "2025", columnCount: 39, headers },
  pickupDate: "2026-12-19",
  rows,
});

test("a response becomes one family's sheet, sorted by first name", () => {
  const result = buildOrderSheets(
    input([
      row(2, {
        1: "0412",
        2: "Zed Fictional",
        9: "3",
        10: "2",
        12: "1",
        23: "Rice/arroz, Tuna/Atún",
        27: "Bread/Pan, Milk/Leche",
        32: "",
      }),
      row(3, {
        1: "0099",
        2: "Ana Example",
        9: "4",
        14: "Yes / Sí",
        15: "2",
        18: "1",
        19: "Diapers/ Pañales, Formula /Forma",
        20: "Fictional formula",
        21: "4",
        22: "Fictional note",
        26: "Juice/Jugo",
        27: "Juice/Jugo",
        32: "Chicken/Pollo",
      }),
      row(4, { 0: "12/22/2026 9:00:00", 2: "Next Time", 23: "Rice" }),
    ]),
  );
  assert.equal(result.layout.layoutMatches, true);
  assert.equal(result.choicesVerified, true);
  assert.equal(result.otherDates, 1);
  assert.deepEqual(result.sheets.map((s) => s.name), ["Ana Example", "Zed Fictional"]);
  const [ana, zed] = result.sheets;
  assert.equal(ana.glutenFree, 2);
  assert.equal(ana.household.infants, 1);
  assert.deepEqual(ana.dry[0], {
    heading: "Row 2: baby",
    items: [{ name: "Diapers" }, { name: "Formula" }],
  });
  assert.deepEqual(ana.babyDetails, ["Diaper/pull-up size: 4", "Formula: Fictional formula"]);
  assert.equal(ana.note, "Fictional note");
  assert.deepEqual(ana.counts, { dry: 3, fresh: 1, frozen: 1 });
  assert.deepEqual(zed.frozen, []);
  assert.equal(zed.counts.frozen, 0);
  assert.equal(zed.glutenFree, null);
  assert.deepEqual(zed.issues, []);
  // Contact columns never reach the sheet.
  assert.equal(JSON.stringify(result).includes("PRIVATE"), false);
});

test("repeats, conflicts and unrecognized choices are flagged, not merged", () => {
  const result = buildOrderSheets(
    input([
      row(2, { 1: "077", 2: "Same Person", 3: "PRIVATE ADDRESS", 23: "Rice, Unknown thing" }),
      row(3, { 1: "77", 2: "same  person", 31: "Other Name", 9: "2", 30: "3", 27: "Milk" }),
      row(4, { 2: "Nobody Asked" }),
    ]),
  );
  const [first, second, nobody] = [2, 3, 4].map(
    (n) => result.sheets.find((s) => s.rowNumber === n)!,
  );
  assert.deepEqual(nobody.issues, ["noItemRequests"]);
  assert.ok(first.issues.includes("unrecognizedChoices"));
  assert.ok(first.issues.includes("repeatedFoodBankId"));
  assert.ok(second.issues.includes("repeatedFoodBankId"));
  assert.ok(second.issues.includes("conflictingNames"));
  assert.ok(second.issues.includes("conflictingHouseholdSizes"));
  assert.equal(second.name, "Other Name");
  assert.equal(second.household.total, 3);
  assert.equal(JSON.stringify(result).includes("PRIVATE"), false);
});

test("header drift returns no sheets", () => {
  const value = input([row(2, { 2: "A Family", 23: "Rice" })]);
  value.snapshot.headers = [...headers];
  value.snapshot.headers[27] = "Changed question";
  assert.deepEqual(buildOrderSheets(value).sheets, []);
});

test("request totals count families per item", () => {
  const { sheets } = buildOrderSheets(
    input([
      row(2, { 2: "A", 23: "Rice, Tuna", 27: "Juice", 26: "Juice" }),
      row(3, { 2: "B", 23: "Rice, Odd item", 32: "Beef" }),
    ]),
  );
  assert.deepEqual(requestTotals(sheets), [
    {
      heading: "Row 2: pantry",
      items: [
        { name: "Rice", families: 2 },
        { name: "Tuna", families: 1 },
      ],
    },
    { heading: "Row 5: drinks", items: [{ name: "Juice", families: 1 }] },
    { heading: "Fresh & refrigerated", items: [{ name: "Juice", families: 1 }] },
    { heading: "Frozen meat & meals", items: [{ name: "Beef", families: 1 }] },
  ]);
});

test("practice rows go only to a practice pickup, and a practice pickup takes only them", () => {
  const rows = [
    row(2, { 1: "PRACTICE-01", 2: "Practice Family", 23: "Rice/arroz" }),
    row(3, { 1: "0412", 2: "Real Family", 23: "Rice/arroz" }),
  ];
  const real = buildOrderSheets(input(rows));
  assert.deepEqual(real.sheets.map((s) => s.name), ["Real Family"]);
  const practice = buildOrderSheets({ ...input(rows), pickupDate: "2027-01-09", practice: true });
  assert.deepEqual(practice.sheets.map((s) => [s.name, s.pickupDate]), [["Practice Family", "2027-01-09"]]);
  assert.equal(practice.otherDates, 1);
});
