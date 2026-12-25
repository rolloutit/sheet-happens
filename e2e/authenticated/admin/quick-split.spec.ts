/**
 * How a month divides over the cost types of QUiCK. The suite has no token, so nothing is asked of
 * QUiCK: the split and the pairing have to work without it. March 2025 holds only the frozen week.
 */
import type { Page } from "@playwright/test";

import { expect, test, visit } from "../../fixtures";

const INVOICES = "/admin/reports/quick/invoices";
const PAYSLIPS = "/admin/reports/quick/payslips?month=2025-03";
const PAIRING = "/admin/reports/quick/pairing";
const TYPE = "E2E salaries";

const general = (page: Page) => page.getByRole("region", { name: "General settings", exact: true });

/** Its name ends with what is chosen. */
const salaries = (page: Page) => general(page).getByRole("combobox", { name: /^Salaries: / });

/** Chooses an option of the general salary cost type, and waits out the hydration on the way. */
async function choose(page: Page, option: RegExp) {
  const listed = page.getByRole("option", { name: option });
  await expect(async () => {
    if (!(await listed.isVisible())) {
      await salaries(page).click();
    }
    await expect(listed).toBeVisible({ timeout: 1000 });
  }).toPass();
  await listed.click();
}

test("shows the split of a month without a connection to QUiCK", async ({ page }) => {
  await visit(page, "/admin/reports/quick?month=2025-03");
  await expect(page.getByText(/QUiCK is not connected/)).toBeVisible();
  await expect(page.getByRole("link", { name: "QUiCK", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByText(/no cost type/i).first()).toBeVisible();
  await page.getByRole("link", { name: "Open the pairing" }).click();
  await expect(page).toHaveURL(new RegExp(`${PAIRING}$`));
});

test("says that missing invoices cannot be told without a connection", async ({ page }) => {
  await visit(page, "/admin/reports/quick?month=2025-03");
  await page.getByRole("link", { name: "Missing invoices" }).click();
  await expect(page).toHaveURL(new RegExp(`${INVOICES}$`));
  await expect(page.getByText(/QUiCK is not connected.*not known which invoices/)).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
});

test("lists the payslips of a month", async ({ page }) => {
  await visit(page, PAYSLIPS);
  const tabs = page.getByRole("navigation", { name: "QUiCK", exact: true });
  await expect(tabs.getByRole("link", { name: "Payslips", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // The seed has none.
  await expect(page.getByText("No payslips are uploaded for this month.")).toBeVisible();
});

test("marks a new cost type for creation, and forgets it with its last use", async ({ page }) => {
  await visit(page, PAIRING);
  await choose(page, /^Create new/);
  await general(page)
    .getByRole("textbox", { name: "Salaries: name of the new cost type" })
    .fill(TYPE);
  await general(page).getByRole("button", { name: "Save" }).click();
  await expect(general(page).getByText("Pairing saved.")).toBeVisible();

  await page.reload();
  const field = salaries(page);
  await expect(field).toContainText(TYPE);

  await choose(page, /^No cost type/);
  await general(page).getByRole("button", { name: "Save" }).click();
  await expect(general(page).getByText("Pairing saved.")).toBeVisible();
  await page.reload();
  await expect(field).not.toContainText(TYPE);
});

for (const path of ["/admin/reports/quick?month=2025-03", PAYSLIPS, INVOICES, PAIRING]) {
  test(
    `has no WCAG 2.2 AA violations on ${path}`,
    { tag: "@a11y" },
    async ({ page, makeAxeBuilder }, testInfo) => {
      await visit(page, path);
      await expect(page.getByRole("main")).toBeVisible();

      const results = await makeAxeBuilder().analyze();
      await testInfo.attach("axe-results.json", {
        body: JSON.stringify(results.violations, null, 2),
        contentType: "application/json",
      });
      expect(results.violations).toEqual([]);
    },
  );
}
