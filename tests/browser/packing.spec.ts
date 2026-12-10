import { test, expect, type Page } from "@playwright/test";
import headers from "../../src/lib/fulfillment/form-response-headers.json";

// Screens only: /api/packing is mocked. The emulator suite covers the real API.
// Run with PICKUP_HOSTED_ENABLED=true PACKING_ENABLED=true. Fictional data only.
const SHOTS = process.env.PACKING_SCREENSHOTS;
test.skip(process.env.PACKING_ENABLED !== "true", "Run with npm run test:packing:browser");
const order = {
  code: "K4PX",
  pickupDate: "2026-12-19",
  name: "Ana Example",
  foodBankId: "0102",
  household: { total: 4, adults: 2, seniors: 0, kids: 1, infants: 1 },
  glutenFree: 1,
  vegan: null,
  babyDetails: ["Diaper/pull-up size: 4"],
  note: "Fictional note: no glass jars, please.",
  dry: [
    { heading: "Row 2: baby", items: [{ key: "0:0", name: "Diapers", unrecognized: false }] },
    {
      heading: "Row 2: pantry",
      items: [
        { key: "1:0", name: "Rice", unrecognized: false },
        { key: "1:1", name: "Tuna", unrecognized: false },
        { key: "1:2", name: "Lentils", unrecognized: true },
      ],
    },
    { heading: "Row 5: drinks", items: [{ key: "2:0", name: "Juice", unrecognized: false }] },
  ],
  saturday: { fresh: 5, frozen: 3 },
  started: null,
  packed: null,
  changedAfterPacking: false,
  missingFromLatestImport: false,
};

async function mockTablet(page: Page) {
  const posts: Record<string, unknown>[] = [];
  await page.route("**/api/packing**", async (route) => {
    const r = route.request();
    if (r.method() === "GET") {
      const code = new URL(r.url()).searchParams.get("code");
      if (code === "K4PX") return route.fulfill({ json: order });
      return route.fulfill({ status: 404, json: { error: "No order has that code. Check the code on the sheet." } });
    }
    const body = r.postDataJSON();
    posts.push(body);
    return route.fulfill({ json: body.action === "finish" ? { by: body.packer, boxes: body.boxes, unticked: [] } : { previous: null } });
  });
  return posts;
}

test("tablet: name, scan link, tick, unticked check, done", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 }); // iPad portrait
  const posts = await mockTablet(page);
  await page.goto("/pack?c=k4px");
  await expect(page.getByRole("heading", { name: "Who is packing?" })).toBeVisible();
  await page.getByPlaceholder("First and last name").fill("Pat");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator("p[role=alert]")).toContainText("first and last name");
  await page.getByPlaceholder("First and last name").fill("Pat  Packer");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByRole("heading", { name: "Ana Example" })).toBeVisible();
  await expect(page.getByText("0 of 5 packed")).toBeVisible();
  await expect(page.getByText("Diaper/pull-up size: 4")).toBeVisible();
  await expect(page.getByText("(written in by the family)")).toBeVisible();
  await expect.poll(() => posts.find((p) => p.action === "start")).toEqual({ action: "start", code: "K4PX", packer: "Pat Packer" });

  for (const name of ["Diapers", "Rice", "Juice"]) await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByText("3 of 5 packed")).toBeVisible();
  await page.getByRole("button", { name: "One more box" }).click();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/tablet-packing.png`, fullPage: true });

  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText("2 items aren’t ticked:")).toBeVisible();
  await expect(page.getByText(/Tuna, Lentils\. Finish anyway\?/)).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/tablet-unticked-check.png`, fullPage: true });
  await page.getByRole("button", { name: "Finish anyway" }).click();

  await expect(page.getByText("Packed: Ana Example")).toBeVisible();
  await expect(page.getByText("Write the name on all 2 boxes. Tape the sheet to the first box.")).toBeVisible();
  expect(posts.find((p) => p.action === "finish")).toEqual({
    action: "finish",
    code: "K4PX",
    packer: "Pat Packer",
    boxes: 2,
    ticked: ["0:0", "1:0", "2:0"],
  });
  expect(new URL(page.url()).search).toBe("");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/tablet-next-family.png`, fullPage: true });

  // Typing a code: look-alike letters are refused before any request.
  await page.getByPlaceholder("Code").fill("K0PX");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.locator("p[role=alert]")).toContainText("4 letters and numbers");
  await page.getByPlaceholder("Code").fill("ab3c".toUpperCase().replace("B", "D"));
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.locator("p[role=alert]")).toContainText("No order has that code");
});

test("tablet: record a box packed on paper", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  const posts = await mockTablet(page);
  await page.goto("/pack");
  await page.getByPlaceholder("First and last name").fill("Sam Scanner");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Record paper sheets" }).click();
  await expect(page.getByRole("heading", { name: "Record a box packed on paper" })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/tablet-paper-scan.png`, fullPage: true });
  await page.getByPlaceholder("Code").fill("K4PX");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Packed on paper" })).toBeVisible();
  // No packing checklist and no "start" record: the box is already packed.
  await expect(page.getByText(/of 5 packed/)).toBeHidden();
  await page.getByRole("button", { name: "One more box" }).click();
  await page.getByPlaceholder("Name or initials, if written").fill("Mary");
  await page.getByText("Something left unticked on the sheet?").click();
  await page.getByRole("button", { name: /^Tuna/ }).click();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/tablet-paper-record.png`, fullPage: true });
  await page.getByRole("button", { name: "Record as packed" }).click();
  await expect(page.getByText("Recorded: Ana Example")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Next box" })).toBeVisible();
  expect(posts).toEqual([{ action: "paper", code: "K4PX", packer: "Mary", recordedBy: "Sam Scanner", boxes: 2, unticked: ["1:1"] }]);
  // The mode stays on for the next scan, even after a reload, until switched off.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Record a box packed on paper" })).toBeVisible();
  await page.getByRole("button", { name: "Back to packing on the iPad" }).click();
  await expect(page.getByRole("heading", { name: "Pick up a sheet" })).toBeVisible();
});

test("coordinator: CSV import sends only this distribution, without contact columns", async ({ page }) => {
  let imported: { pickupDate: string; headers: string[]; rows: { rowNumber: number; cells: string[] }[] } | null = null;
  const paperPosts: unknown[] = [];
  await page.route("**/api/packing**", async (route) => {
    const r = route.request();
    if (r.method() === "POST" && r.postDataJSON().action === "paper") {
      paperPosts.push(r.postDataJSON());
      return route.fulfill({ json: {} });
    }
    if (r.method() === "POST") {
      imported = r.postDataJSON();
      return route.fulfill({ json: { added: 1, updated: 0, changedAfterPacking: 0, unchanged: 0, missing: 0, families: 1 } });
    }
    return route.fulfill({
      json: {
        pickupDate: "2026-12-19",
        day: imported ? { importedAt: "2026-12-16T18:00:00Z", importedBy: "coordinator@example.test", choicesVerified: false } : null,
        families: imported ? 2 : 0,
        packed: 1,
        boxes: 2,
        totals: [{ heading: "Row 2: pantry", items: [{ name: "Rice", families: 2 }, { name: "Tuna", families: 1 }] }],
        orders: imported
          ? [
              { code: "K4PX", name: "Ana Example", foodBankId: "0102", counts: { dry: 5, fresh: 5, frozen: 3 }, issues: ["unrecognizedChoices"], started: null, packed: { by: "Pat Packer", at: "2026-12-17T17:00:00Z", boxes: 2, unticked: ["Tuna"] }, changedAfterPacking: false, missingFromLatestImport: false },
              { code: "M7DA", name: "Ben Example", foodBankId: "0103", counts: { dry: 2, fresh: 0, frozen: 0 }, issues: [], started: { by: "Lee Helper", at: "2026-12-17T17:30:00Z" }, packed: null, changedAfterPacking: false, missingFromLatestImport: false },
            ]
          : [],
      },
    });
  });
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto("/packing/manage");
  await page.getByLabel("Distribution").fill("2026-12-19");
  const cells = (ts: string, name: string) => {
    const c = Array<string>(39).fill("");
    c[0] = ts;
    c[2] = name;
    c[3] = "PRIVATE ADDRESS";
    c[6] = "PRIVATE PHONE";
    c[23] = "Rice/arroz, Prepared, with comma";
    return c.map((v) => `"${v.replace(/"/g, '""')}"`).join(",");
  };
  const csv = [headers.map((h) => `"${h}"`).join(",") + ",,,,,,", cells("12/8/2026 10:00:00", "Ana Example"), cells("11/20/2026 9:00:00", "Earlier Order")].join("\r\n");
  await page.locator('input[type="file"]').setInputFiles({ name: "responses.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByText(/Imported 1 family:/)).toBeVisible();
  expect(imported!.pickupDate).toBe("2026-12-19");
  expect(imported!.rows.map((r) => [r.rowNumber, r.cells[2], r.cells[23]])).toEqual([[2, "Ana Example", "Rice/arroz, Prepared, with comma"]]);
  expect(JSON.stringify(imported)).not.toContain("PRIVATE");
  await expect(page.getByText("Finished with unticked items: Tuna")).toBeVisible();
  await expect(page.getByText("Opened by Lee Helper")).toBeVisible();
  await expect(page.getByRole("link", { name: /packed on paper or the iPad/ })).toHaveAttribute("href", "/packing/print?date=2026-12-19&layout=B");
  await expect(page.getByRole("link", { name: /packed on the iPad$/ })).toHaveAttribute("href", "/packing/print?date=2026-12-19&layout=A");
  // Ben isn't packed: the coordinator marks him packed on paper.
  await page.getByRole("button", { name: "Mark packed on paper" }).click();
  await page.getByLabel("Boxes").fill("2");
  await page.getByPlaceholder("Name on the sheet").fill("Mary");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => paperPosts).toEqual([{ action: "paper", code: "M7DA", packer: "Mary", boxes: 2, unticked: [] }]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/coordinator.png`, fullPage: true });
});
