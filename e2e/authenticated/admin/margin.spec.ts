/**
 * The margin of the frozen week, the only time in March 2025, at the seeded 400 HUF for a euro. The
 * contractor worked 8 h for 70 and 12 h for 58 euros; the admin has no salary on record.
 */
import type { Page } from "@playwright/test";

import { expect, test, visit } from "../../fixtures";

/** Until the page is interactive a save would be a plain form submit, which reloads another month. */
async function waitUntilInteractive(page: Page) {
  const section = page.getByRole("region", { name: "Employer contribution", exact: true });
  const cancel = section.getByRole("button", { name: "Cancel" });
  await expect(async () => {
    await section
      .getByRole("button", { name: "Remove the contribution from January 2024" })
      .click();
    await expect(cancel).toBeVisible({ timeout: 1000 });
  }).toPass();
  await cancel.click();
}

test("shows what is left of a contractor's revenue, and what is missing", async ({ page }) => {
  await visit(page, "/admin/reports/margin?from=2025-03&to=2025-03");
  await expect(page.getByRole("link", { name: "Margin", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );

  const people = page.getByRole("table", { name: "Margin by person" });
  await expect(async () => {
    await page.getByRole("radio", { name: "By person" }).click();
    await expect(people).toBeVisible({ timeout: 1000 });
  }).toPass();
  const contractor = people.getByRole("row").filter({ hasText: /25,311,264/ });
  await expect(contractor).toContainText("502,400");
  await expect(contractor).toContainText("24,808,864");
  await expect(people.getByRole("row").filter({ hasText: "Incomplete" })).toHaveCount(1);
  await expect(page.getByText(/The base salary is not known for:/)).toBeVisible();
});

test("counts salary that is on no project, and leaves it out with a project filter", async ({
  page,
}) => {
  await visit(page, "/admin/reports/margin?from=2025-03&to=2025-03");
  const projects = page.getByRole("table", { name: "Margin by project" });
  await expect(projects.getByRole("columnheader", { name: "Contribution" })).toBeVisible();
  await expect(projects.getByRole("row", { name: /Salary not on a project/ })).toBeVisible();
  await expect(page.getByText(/the same way as in the QUiCK split/)).toBeVisible();

  const project = "11111111-1111-4111-8111-111111111111";
  await visit(page, `/admin/reports/margin?from=2025-03&to=2025-03&project=${project}`);
  await expect(page.getByText(/salary that is not on a project is left out/)).toBeVisible();
  await expect(page.getByText("Salary not on a project")).toHaveCount(0);
});

test("enters an exchange rate and takes it out again", async ({ page }) => {
  // The seed bills an instalment in euros this month, and leaves the month without a rate.
  const month = new Date().toISOString().slice(0, 7);
  await visit(page, `/admin/reports/margin?from=${month}&to=${month}`);
  const rates = page.getByRole("region", { name: "Exchange rates", exact: true });
  const missing = page.getByText(/No exchange rate is entered for:/);
  const field = rates.getByRole("textbox", { name: /^EUR, / });

  const save = async (value: string) => {
    await field.fill(value);
    await rates.getByRole("button", { name: "Save exchange rates" }).click();
  };
  await waitUntilInteractive(page);
  await save("0");
  await expect(rates.getByText(/Enter a number above 0/)).toBeVisible();
  await save("401,25");
  await expect(rates.getByText("Exchange rates saved.")).toBeVisible();
  await expect(missing).toHaveCount(0);

  await page.reload();
  await expect(field).toHaveValue("401.25");
  await waitUntilInteractive(page);
  await save("");
  await expect(missing).toBeVisible();
});

test("adds an employer contribution and removes it", async ({ page }) => {
  await visit(page, "/admin/reports/margin?from=2023-05&to=2023-05");
  const section = page.getByRole("region", { name: "Employer contribution", exact: true });
  const remove = section.getByRole("button", {
    name: "Remove the contribution from May 2023",
  });
  await waitUntilInteractive(page);
  await section.getByRole("textbox", { name: "Contribution (%)" }).fill("12,5");
  await section.getByRole("button", { name: "Save contribution" }).click();
  await expect(remove).toBeVisible();
  await expect(section.getByText("12.5%")).toBeVisible();

  await remove.click();
  await section.getByRole("button", { name: "Yes, remove it" }).click();
  await expect(section.getByText("Employer contribution removed.")).toBeVisible();
  await expect(remove).toHaveCount(0);
});

test(
  "has no WCAG 2.2 AA violations",
  { tag: "@a11y" },
  async ({ page, makeAxeBuilder }, testInfo) => {
    await visit(page, "/admin/reports/margin");
    await expect(page.getByRole("table").first()).toBeVisible();

    const results = await makeAxeBuilder().analyze();
    await testInfo.attach("axe-results.json", {
      body: JSON.stringify(results.violations, null, 2),
      contentType: "application/json",
    });
    expect(results.violations).toEqual([]);
  },
);
