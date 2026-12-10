import { test } from "node:test";
import assert from "node:assert/strict";
import headers from "../src/lib/fulfillment/form-response-headers.json";
import { buildOrderSheets } from "../src/lib/fulfillment/order-sheet";
import { parseCsv } from "../src/lib/packing/csv";
import {
  codeSchema,
  contentOf,
  dryItemKeys,
  fingerprint,
  newCode,
  packerSchema,
  planImport,
} from "../src/lib/packing/model";
import { renderSheets } from "../src/lib/packing/print";

// Fictional households and synthetic answers only.
test("CSV: quoted commas, doubled quotes, line breaks and a BOM", () => {
  const text =
    '﻿Timestamp,Name,Items\r\n12/8/2026 10:00:00,"Doe, ""Jo""","Rice/arroz, Prepared Meals (Pizza, Lasagna, etc.)"\r\n12/8/2026 11:00:00,Two Lines,"first\nsecond"\n';
  assert.deepEqual(parseCsv(text), [
    ["Timestamp", "Name", "Items"],
    ["12/8/2026 10:00:00", 'Doe, "Jo"', "Rice/arroz, Prepared Meals (Pizza, Lasagna, etc.)"],
    ["12/8/2026 11:00:00", "Two Lines", "first\nsecond"],
  ]);
  assert.deepEqual(parseCsv("a,,c"), [["a", "", "c"]]);
  assert.throws(() => parseCsv('a,"unterminated'));
});

test("codes avoid look-alike characters; packer needs first and last name", () => {
  for (let i = 0; i < 200; i++) assert.match(newCode(), /^[34679ACDEFGHJKMNPQRTUVWXY]{4}$/);
  assert.equal(codeSchema.parse(" k3px ".replace("3", "4")), "K4PX");
  assert.equal(codeSchema.safeParse("K0PX").success, false);
  assert.equal(packerSchema.parse("  Ana   Example "), "Ana Example");
  assert.equal(packerSchema.safeParse("Ana").success, false);
});

const row = (rowNumber: number, overrides: Record<number, string>) => {
  const cells = Array<string>(39).fill("");
  cells[0] = "12/8/2026 10:00:00";
  for (const [i, v] of Object.entries(overrides)) cells[Number(i)] = v;
  return { rowNumber, cells };
};
const sheetsOf = (rows: ReturnType<typeof row>[]) =>
  buildOrderSheets({
    snapshot: { sheetTitle: "2025", columnCount: 39, headers },
    pickupDate: "2026-12-19",
    rows,
  }).sheets;

test("re-import keeps packing work, flags changes and never deletes", () => {
  const first = sheetsOf([
    row(2, { 2: "Ana Example", 23: "Rice, Tuna" }),
    row(3, { 2: "Ben Example", 23: "Ramen" }),
    row(4, { 2: "Cy Example", 27: "Milk" }),
  ]);
  const created = planImport("2026-12-19", first, []);
  assert.equal(created.create.length, 3);
  const existing = created.create.map((c, i) => ({
    code: `C${i}`,
    sourceKey: c.sourceKey,
    fingerprint: c.fingerprint,
    packed: i === 1 ? { by: "P Q", at: "", boxes: 1, unticked: [], device: "d" } : null,
    missingFromLatestImport: false,
  }));
  // Same file again: nothing to do.
  const again = planImport("2026-12-19", first, existing);
  assert.deepEqual([again.create, again.update, again.missing], [[], [], []]);
  assert.equal(again.unchanged.length, 3);
  // Ana edits (not packed), Ben edits (packed), Cy disappears, Dee is new.
  const next = sheetsOf([
    row(2, { 2: "Ana Example", 23: "Rice" }),
    row(3, { 2: "Ben Example", 23: "Ramen, Rice" }),
    row(5, { 2: "Dee Example", 23: "Rice" }),
  ]);
  const plan = planImport("2026-12-19", next, existing);
  assert.deepEqual(
    plan.update.map((u) => [u.code, u.changedAfterPacking]),
    [["C0", false], ["C1", true]],
  );
  assert.deepEqual(plan.missing, ["C2"]);
  assert.equal(plan.create.length, 1);
  // Cy comes back unchanged in a later import.
  existing[2].missingFromLatestImport = true;
  assert.deepEqual(planImport("2026-12-19", first, existing).returned, ["C2"]);
});

test("dry item keys follow the tablet's display order", () => {
  const [sheet] = sheetsOf([row(2, { 2: "Ana", 19: "Diapers", 23: "Rice, Tuna", 26: "Juice" })]);
  const content = contentOf(sheet);
  assert.deepEqual(dryItemKeys(content), [
    { key: "0:0", name: "Diapers" },
    { key: "1:0", name: "Rice" },
    { key: "1:1", name: "Tuna" },
    { key: "2:0", name: "Juice" },
  ]);
  assert.equal("rowNumber" in content, false);
  assert.equal(fingerprint(content), fingerprint(structuredClone(content)));
});

test("print: both layouts, QR link per family, text escaped", async () => {
  const sheets = sheetsOf([
    row(2, { 2: "Ana <b>Example</b>", 23: "Rice, Something odd", 27: "Milk", 32: "Beef" }),
    row(3, { 2: "Ben Example", 23: "Ramen" }),
  ]);
  const orders = sheets.map((s, i) => ({ code: ["K4PX", "M7DA"][i], content: contentOf(s) }));
  for (const layout of ["A", "B"] as const) {
    const html = await renderSheets({ pickupDate: "2026-12-19", layout, origin: "https://example.test", orders });
    assert.ok(html.includes("Saturday, December 19, 2026"));
    assert.ok(html.includes("Ana &lt;b&gt;Example&lt;/b&gt;"));
    assert.equal(html.includes("<b>Example</b>"), false);
    assert.ok(html.includes("Something odd <span class=\"check\">(check)</span>"));
    assert.ok(html.includes("Nothing requested: no meat box needed"));
    assert.ok(html.includes("pack 1 item"));
    assert.equal((html.match(/<svg/g) ?? []).length, 2);
    assert.equal((html.match(/class="page"/g) ?? []).length, 4);
    // B (paper) lists the dry goods as tick boxes with a "Packed by" line; A doesn't.
    const dryTicks = /<h4>Row 2: pantry<\/h4><ul class="checks "><li><span class="box"><\/span><span>Rice<\/span>/;
    assert.equal(dryTicks.test(html), layout === "B", layout);
    assert.equal(html.includes("Packed by <span"), layout === "B");
    // Both layouts mark the spot for the Saturday arrival label.
    assert.ok(html.includes("arrival label here"));
    assert.equal(html.includes("backup list"), layout === "A");
  }
});
