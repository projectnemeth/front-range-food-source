import { test, expect } from "@playwright/test";
import { itemKeys, freshKeys } from "../../src/lib/catalog";
import { adminAuth, adminDb } from "../../src/lib/firebase-admin";
import { denverInstant, suggestedPickup } from "../../src/lib/dates";
const profile = {
  firstName: "Browser",
  lastName: "Family",
  address: "12 Test St",
  phone: "3035559876",
  county: "Denver",
  foodBankId: "BROWSER",
  familySize: { adults: 1, children: 0, seniors: 0 },
};
const fullProfile = {
  ...profile,
  firstName: "Admin",
  lastName: "Tester",
  phone: "3035550001",
  address: "99 Admin St",
  foodBankId: "ADMIN",
  uid: "browser-admin",
  email: "admin@example.test",
  displayName: "Browser Admin",
  role: "ADMIN",
};
test.beforeAll(async () => {
  for (const [uid, email] of [
    ["browser-admin", "admin@example.test"],
    ["browser-family", "family@example.test"],
  ]) {
    try {
      await adminAuth.createUser({ uid, email, password: "TestPassword123!" });
    } catch {
      await adminAuth.updateUser(uid, { password: "TestPassword123!" });
    }
  }
  await adminDb.doc("users/browser-admin").set(fullProfile);
  await adminDb.doc("users/browser-family").delete();
});
async function login(page: import("@playwright/test").Page, email: string) {
  await page.goto("/login");
  await page.locator("input[type=email]").fill(email);
  await page.locator("input[type=password]").fill("TestPassword123!");
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await expect(page).toHaveURL("/");
}
test("incomplete profile retries after server failure without recreating login", async ({
  page,
}) => {
  await login(page, "family@example.test");
  await page
    .getByRole("link", { name: "Complete your family profile to continue." })
    .click();
  const fields = page.locator("form input");
  await fields.nth(0).fill(profile.firstName);
  await fields.nth(1).fill(profile.lastName);
  await fields.nth(2).fill(profile.address);
  await fields.nth(3).fill(profile.phone);
  await page.locator("select").selectOption("Denver");
  await page.route(
    "**/api/finalize-registration",
    (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "serverError" }),
      }),
    { times: 1 },
  );
  await page.getByRole("button", { name: "Register", exact: true }).click();
  await expect(page.getByRole("status")).toContainText(
    "Your login account is ready",
  );
  await expect(page.locator("input[type=email]")).toHaveCount(0);
  await page.getByRole("button", { name: "Register", exact: true }).click();
  await expect(page).toHaveURL("/");
  await expect(
    page.getByRole("link", {
      name: "Complete your family profile to continue.",
    }),
  ).toHaveCount(0);
});
test("Russian language survives reload", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("language", "ru"));
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "ru");
});
test("both print routes expose all fulfillment details and correct date", async ({
  page,
}) => {
  await adminDb.doc("batches/browser").set({
    id: "browser",
    name: "Browser pickup",
    pickupDate: "2026-11-07",
    status: "OPEN",
    createdAt: new Date().toISOString(),
  });
  await adminDb
    .doc("settings/global")
    .set({ currentBatchId: "browser", isFormOpen: true });
  await adminDb.doc("orders/browser-order").set({
    userId: "browser-admin",
    userName: "Browser Admin",
    userEmail: "admin@example.test",
    pickupDate: "2026-11-07",
    batchId: "browser",
    createdAt: new Date().toISOString(),
    selectedItems: ["rice", "milkDairy"],
    dryGoodsItems: ["rice"],
    freshGoodsItems: ["milkDairy"],
    dietaryRestrictions: {
      hasRestrictions: true,
      glutenFreeCount: 1,
      veganCount: 1,
    },
    babyNeeds: {
      hasBaby: true,
      needs: { diapers: true, formula: true },
      details: {
        diaperSize: "Size 3",
        formulaType: "Sensitive formula",
        other: "Baby note",
      },
    },
    otherItems: "Pack carefully",
    familySize: profile.familySize,
    packingStatus: { dryGoods: "PENDING", freshGoods: "PENDING" },
  });
  const base = (await adminDb.doc("orders/browser-order").get()).data()!;
  await adminDb.doc("orders/overflow-order").set({
    ...base,
    userName: "Long Request Family",
    selectedItems: itemKeys,
    dryGoodsItems: itemKeys.filter((k) => !freshKeys.has(k)),
    freshGoodsItems: itemKeys.filter((k) => freshKeys.has(k)),
    otherItems: "Long packing note with details. ".repeat(60),
    babyNeeds: {
      ...base.babyNeeds,
      details: {
        ...base.babyNeeds.details,
        other: "Baby details. ".repeat(130),
      },
    },
  });
  await login(page, "admin@example.test");
  await page.addInitScript(() => {
    (window as unknown as { prints: number }).prints = 0;
    window.print = () => {
      (window as unknown as { prints: number }).prints++;
    };
  });
  for (const route of ["/admin", "/admin/print"]) {
    await page.goto(route);
    await page
      .getByRole("button", { name: "Print loaded orders", exact: true })
      .click();
    await page.emulateMedia({ media: "print" });
    const print = page.locator("#print-container");
    await expect(print).toBeVisible();
    await expect(print).not.toContainText("request.sections.");
    await expect(print).toContainText("11/7/2026");
    await expect(print).toContainText("Gluten-free people: 1");
    await expect(print).toContainText("Sensitive formula");
    await expect(print).toContainText("Size 3");
    await expect(print).toContainText("Baby note");
    const pages = page.locator(".packing-pages .packing-page");
    expect(await pages.count()).toBeGreaterThanOrEqual(8);
    expect((await pages.count()) % 2).toBe(0);
    expect(
      await pages.evaluateAll((nodes) =>
        nodes.every((n) => n.scrollHeight <= n.clientHeight),
      ),
    ).toBe(true);
    await page.pdf({
      path: `test-results/${route.replaceAll("/", "-")}.pdf`,
      format: "Letter",
      preferCSSPageSize: true,
    });
    await page.emulateMedia({ media: "screen" });
  }
  // Printing the same orders again (after a printer jam) must open the dialog again.
  await page.goto("/admin");
  const printAll = page.getByRole("button", {
    name: "Print loaded orders",
    exact: true,
  });
  const prints = () =>
    page.evaluate(() => (window as unknown as { prints: number }).prints);
  await printAll.click();
  await expect.poll(prints).toBe(1);
  await printAll.click();
  await expect.poll(prints).toBe(2);
});
test("a household larger than six can enter dietary counts up to its size", async ({
  page,
}) => {
  await adminDb.doc("batches/dietary").set({
    id: "dietary",
    name: "Dietary pickup",
    pickupDate: "2026-11-14",
    status: "OPEN",
    createdAt: new Date().toISOString(),
  });
  await adminDb
    .doc("settings/global")
    .set({ currentBatchId: "dietary", isFormOpen: true });
  await adminDb.doc("users/browser-admin").set({
    ...fullProfile,
    familySize: { adults: 4, children: 4, seniors: 0, total: 8 },
  });
  try {
    await login(page, "admin@example.test");
    await page.goto("/request");
    await page.locator("input[name=dietary]").first().check();
    const counts = page.locator("input[type=number]");
    await counts.nth(0).fill("7");
    await counts.nth(1).fill("12");
    await expect(counts.nth(0)).toHaveValue("7");
    await expect(counts.nth(1)).toHaveValue("8");
    expect(
      await counts.evaluateAll((inputs) =>
        (inputs as HTMLInputElement[])
          .slice(0, 2)
          .every((input) => input.checkValidity()),
      ),
    ).toBe(true);
  } finally {
    await adminDb.doc("users/browser-admin").set(fullProfile);
  }
});
test("Retry after a revoked session signs out instead of repeating the profile error", async ({
  page,
}) => {
  // (A reload is already handled: the Firebase SDK notices the revocation on start-up.
  // An open page that retries with its cached token is what used to get stuck.)
  await login(page, "admin@example.test");
  await page.route(
    "**/api/profile",
    (route) => route.fulfill({ status: 500, body: "{}" }),
    { times: 1 },
  );
  await page.reload();
  await expect(page.getByText("Unable to load your profile")).toBeVisible();
  // A password reset elsewhere revokes every session for the account.
  await new Promise((resolve) => setTimeout(resolve, 1100));
  await adminAuth.revokeRefreshTokens("browser-admin");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(
    page.getByRole("link", { name: "Login", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Unable to load your profile")).toHaveCount(0);
});
test("a profile failure that is not a revoked session keeps the person signed in", async ({
  page,
}) => {
  await login(page, "admin@example.test");
  // For example Google's signing keys briefly unreachable: the server answers 401
  // without saying the session ended.
  await page.route(
    "**/api/profile",
    (route) =>
      route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ error: "unauthorized" }),
      }),
    { times: 2 },
  );
  await page.reload();
  await expect(page.getByText("Unable to load your profile")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Login", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("Unable to load your profile")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Login", exact: true }),
  ).toHaveCount(0);
});
test("an undated legacy pickup is explained, and creating the suggested pickup opens ordering", async ({
  page,
}) => {
  // A batch from the old system: no pickup date, so the server refuses to toggle it.
  await adminDb.doc("batches/legacy").set({
    id: "legacy",
    name: "Old system pickup",
    status: "OPEN",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  await adminDb
    .doc("settings/global")
    .set({ currentBatchId: "legacy", isFormOpen: null, pendingBatchId: null });
  await login(page, "admin@example.test");
  await page.goto("/admin/settings");
  await expect(page.getByText("has no pickup date")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Return to Schedule" }),
  ).toBeDisabled();
  const next = suggestedPickup();
  await expect(page.locator("input[type=date]")).toHaveValue(next.pickupDate);
  await expect(page.locator("input[type=datetime-local]").first()).toHaveValue(
    next.open,
  );
  await page.screenshot({
    path: "test-results/settings-undated.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "Create pickup batch" }).click();
  // The red "create a pickup" alert goes. If ordering opens later, the old pickup
  // stays current until then and a calm note says the new one will take over.
  await expect(
    page.getByRole("alert").filter({ hasText: "has no pickup date" }),
  ).toBeHidden();
  const opened = Date.parse(denverInstant(next.open)) <= Date.now();
  await expect(
    opened
      ? page.getByText("Ordering is open now.")
      : page.getByText("Scheduled pickup:"),
  ).toBeVisible();
  if (opened)
    await expect(
      page.getByRole("button", { name: "Return to Schedule" }),
    ).toBeEnabled();
  else
    await expect(page.getByText("takes over when its ordering window opens")).toBeVisible();

  // Help tour from the footer walks through this page and can switch topics.
  await page.getByRole("button", { name: "Help me" }).click();
  const tour = page.getByRole("dialog");
  await expect(tour).toContainText("Ordering settings");
  await tour.getByRole("button", { name: "Next" }).click();
  await tour.getByRole("button", { name: "Next" }).click();
  await expect(tour).toContainText("Set up the next pickup");
  await expect(page.locator(".tour-spotlight")).toBeVisible();
  await page.waitForTimeout(800);
  await page.screenshot({ path: "test-results/tour-settings.png" });
  await page.keyboard.press("Escape");
  await expect(tour).toBeHidden();
  await page.getByRole("button", { name: "Help me" }).click();
  await tour.getByRole("button", { name: "See and print orders" }).click();
  await expect(page).toHaveURL("/admin");
  // The old batch is labelled as such in the dashboard's list.
  await expect(
    page.locator("option", {
      hasText: "Old system pickup · old system, no pickup date",
    }),
  ).toHaveCount(1);
  await expect(tour).toContainText("Admin dashboard");
  await tour.getByRole("button", { name: "Next" }).click();
  await expect(page.locator(".tour-spotlight")).toBeVisible();
  await page.waitForTimeout(800);
  await page.screenshot({ path: "test-results/tour-dashboard.png" });
  await page.keyboard.press("Escape");
  // The accounts count opens the list of who is registered.
  await page.getByRole("button", { name: /Registered accounts/ }).click();
  await expect(
    page.getByRole("cell", { name: "admin@example.test" }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "Administrator" })).toBeVisible();
  await page.screenshot({ path: "test-results/accounts.png", fullPage: true });
});
