/**
 * Data search in the `⌘K` palette as a contractor: their own months and invoices, nobody else's
 * anything, and their own hours. The endpoint is asked directly as well, since the palette could be hiding rows.
 */
import { expect, test, visit } from "../../fixtures";
import { openPalette } from "../../palette";

test("finds nothing about colleagues, projects or other people's records", async ({ page }) => {
  await visit(page, "/dashboard");

  // "sprint planning" and "pipeline maintenance" are what the admin logged in the frozen week.
  for (const query of [
    ...["dora", "kovacs", "marcus", "atlas", "retainer", "payslip"],
    ...["sprint planning", "pipeline maintenance"],
  ]) {
    const response = await page.request.post("/api/search", { data: { query } });
    expect(response.status()).toBe(200);
    expect(await response.json(), query).toEqual({ groups: [] });
  }

  const { palette, field, options } = await openPalette(page);
  await field.fill("dora kovacs");
  await expect(palette.getByRole("status")).toHaveText("Nothing matches.");
  await expect(options).toHaveCount(0);
});

test("finds their own timesheet and opens its month", async ({ page }) => {
  await visit(page, "/dashboard");
  const { palette, field } = await openPalette(page);

  await field.fill("timesheet paid");
  const row = palette.getByRole("group", { name: "My timesheets" }).getByRole("option").first();
  await expect(row).toHaveAccessibleName(/Paid/);
  await expect(palette).not.toContainText(/€|EUR|HUF/);
  await row.click();
  await expect(page).toHaveURL(/\/timesheets\?month=\d{4}-\d{2}$/);
});

test("finds their own hours by description, project and month, and opens the day", async ({
  page,
}) => {
  await visit(page, "/dashboard");
  const { palette, field } = await openPalette(page);

  // March 2025 holds the frozen week only, so the row is the same on every run.
  await field.fill("nimbus qa pass 2025-03");
  const row = palette.getByRole("group", { name: "My time entries" }).getByRole("option");
  await expect(row).toHaveAccessibleName(/QA pass.*Nimbus Mobile App · Mar 3, 2025/);
  await row.click();

  await expect(page).toHaveURL(/\/time\?view=days&day=2025-03-03$/);
  await expect(page.getByRole("main")).toContainText("QA pass");
});
