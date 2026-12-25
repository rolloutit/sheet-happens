/**
 * Logging time from the `⌘K` palette: one line, `Enter`, and the entry is on `/time`; undo takes it
 * back. As the contractor, whose projects are Vega and Nimbus and who is never on leave in the seed.
 */
import { expect, test, visit } from "../../fixtures";
import { openPalette } from "../../palette";

test("logs a typed line from another page, and takes it back", async ({ page }) => {
  const description = `Palette check ${Date.now()}`;
  await visit(page, "/dashboard");
  const { palette, field } = await openPalette(page);

  await field.fill(`0:05 nimbus ${description}`);
  const row = palette.getByRole("option", { name: new RegExp(`^${description}.*Nimbus.*today`) });
  await expect(row).toHaveAttribute("aria-selected", "true");
  await field.press("Enter");

  await expect(palette).toBeHidden();
  await expect(page.getByText("Time entry saved.")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Time entry undone.")).toBeVisible();

  await visit(page, "/time");
  await expect(page.getByRole("region", { name: /, Today$/ })).toBeVisible();
  await expect(page.getByText(description)).toHaveCount(0);
});

test("shows a saved line on the open time page at once", async ({ page }) => {
  const description = `Palette on time ${Date.now()}`;
  await visit(page, "/time");
  const { palette, field } = await openPalette(page);

  await field.fill(`5m vega ${description}`);
  await expect(palette.getByRole("option", { name: new RegExp(description) })).toBeVisible();
  await field.press("Enter");

  const today = page.getByRole("region", { name: /, Today$/ });
  await expect(today.getByText(description)).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(today.getByText(description)).toHaveCount(0);
});

test("neither offers nor names a project that is not theirs", async ({ page }) => {
  await visit(page, "/dashboard");
  const ask = async (query: string) => {
    const response = await page.request.post("/api/search", { data: { query } });
    expect(response.status()).toBe(200);
    return response.json();
  };

  // One of theirs answers, so the refusal below means something.
  expect((await ask("1h nimbus review")).entries[0]).toMatchObject({
    entry: { description: "review", durationMinutes: 60 },
  });
  for (const project of ["fenix", "atlas", "horizon"]) {
    expect(await ask(`1h ${project} review`), project).toEqual({
      groups: [],
      entries: [{ title: "After the time, type the project, then what you did.", entry: null }],
    });
  }
});
