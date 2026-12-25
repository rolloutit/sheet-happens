/**
 * The revenue report on the frozen week (`FROZEN_WEEKS` in scripts/dev-seed.mjs), the only time in
 * March 2025: 8 h at 7,777.77 and 12 h at 88 for the contractor, 16.5 h at 95 for the admin, and
 * 7 h on an internal project.
 */
import { expect, test, visit } from "../../fixtures";

const FROZEN_MONTH = "/admin/reports/revenue?from=2025-03&to=2025-03";

test("adds up a month by person, and by person and project with the rates", async ({ page }) => {
  await visit(page, FROZEN_MONTH);
  await expect(page.getByRole("link", { name: "Revenue", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );

  const people = page.getByRole("table", { name: "Revenue by person" });
  const contractor = people.getByRole("row").filter({ hasText: /63,278\.16/ });
  await expect(contractor).toHaveCount(1);
  await expect(people.getByRole("row").filter({ hasText: /1,567\.50/ })).toHaveCount(1);

  const lines = page.getByRole("table", { name: "Revenue by person and project" });
  await expect(async () => {
    await page.getByRole("radio", { name: "Person and project" }).click();
    await expect(lines).toBeVisible({ timeout: 1000 });
  }).toPass();
  const vega = lines.getByRole("row").filter({ hasText: "Vega Integration" });
  await expect(vega).toContainText("7,777.77 EUR/h");
  await expect(vega).toContainText("62,222.16");
});

test("is reached from the reports, and opens on last month", async ({ page }) => {
  await visit(page, "/admin/reports");
  const tabs = page.getByRole("navigation", { name: "Reports" });
  await tabs.getByRole("link", { name: "Revenue" }).click();
  await expect(page).toHaveURL(/\/admin\/reports\/revenue$/);
  await expect(tabs.getByRole("link", { name: "Revenue" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: "Last month" })).toHaveAttribute(
    "aria-current",
    "true",
  );

  await page.getByRole("link", { name: "Last year" }).click();
  await expect(page).toHaveURL(/from=\d{4}-01&to=\d{4}-12/);
});

test("leads to the missing rate of somebody who left the project months ago", async ({ page }) => {
  // The seed ends this assignment two months back and gives it no client rate.
  const halfYearAgo = new Date();
  halfYearAgo.setUTCDate(1);
  halfYearAgo.setUTCMonth(halfYearAgo.getUTCMonth() - 6);
  const from = halfYearAgo.toISOString().slice(0, 7);
  await visit(page, `/admin/reports/revenue?from=${from}&to=${from}`);
  await page.getByRole("link", { name: "Enter the rates" }).click();

  await expect(page).toHaveURL(new RegExp(`clientRates=missing&since=${from}`));
  const row = page
    .getByRole("table", { name: "Client rates by person and project" })
    .getByRole("row")
    .filter({ hasText: "Horizon Redesign" });
  await expect(row).toHaveCount(1);
  const dialog = page.getByRole("dialog");
  // An early click does nothing, and an open dialog covers the button while its content loads.
  await expect(async () => {
    if (!(await dialog.isVisible())) {
      await row.getByRole("button", { name: /^Change pay for/ }).click();
    }
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass();
  await expect(dialog.getByRole("region", { name: "Client rate" })).toBeVisible();
});

test(
  "has no WCAG 2.2 AA violations",
  { tag: "@a11y" },
  async ({ page, makeAxeBuilder }, testInfo) => {
    await visit(page, "/admin/reports/revenue");
    await expect(page.getByRole("table").first()).toBeVisible();

    const results = await makeAxeBuilder().analyze();
    await testInfo.attach("axe-results.json", {
      body: JSON.stringify(results.violations, null, 2),
      contentType: "application/json",
    });
    expect(results.violations).toEqual([]);
  },
);
