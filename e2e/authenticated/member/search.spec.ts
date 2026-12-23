/**
 * Data search in the `⌘K` palette as a contractor: their own months and invoices, nobody else's
 * anything. The endpoint is asked directly as well, since the palette could be hiding rows.
 */
import { expect, test, visit } from "../../fixtures";
import { openPalette } from "../../palette";

test("finds nothing about colleagues, projects or other people's records", async ({ page }) => {
  await visit(page, "/dashboard");

  for (const query of ["dora", "kovacs", "marcus", "atlas", "nimbus", "retainer", "payslip"]) {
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
