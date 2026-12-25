/**
 * Data search in the `⌘K` palette as a contractor: their own months and invoices, nobody else's
 * anything, and their own hours. The endpoint is asked directly as well, since the palette could be hiding rows.
 */
import type { APIRequestContext } from "@playwright/test";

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

test("gets no row for somebody else's record by its id, and nothing inside one", async ({
  page,
  playwright,
  baseURL,
}) => {
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: "e2e/.auth/admin.json",
  });
  const ask = async (who: APIRequestContext, data: object) => {
    const response = await who.post("/api/search", { data });
    expect(response.status()).toBe(200);
    return response.json();
  };
  await visit(page, "/dashboard");

  // A row of their own does come back by its id, so an empty answer below means something.
  const { groups } = await ask(page.request, { query: "timesheet paid" });
  const own = { type: "my-timesheet", id: groups[0].items[0].id };
  expect(await ask(page.request, { records: [own] })).toEqual({
    records: [expect.objectContaining(own)],
  });

  const found: { type: string; items: { id: string }[] }[] = [
    ...(await ask(admin, { query: "dora" })).groups,
    ...(await ask(admin, { query: "marcus" })).groups,
    ...(await ask(admin, { query: "atlas" })).groups,
  ].filter(({ type }) => !type.endsWith("time-entry") && type !== "manual-topic");
  const types = found.map(({ type }) => type);
  expect(types).toEqual(
    expect.arrayContaining(["person", "project", "rate", "leave", "timesheet", "invoice"]),
  );

  for (const { type, items } of found) {
    const { id } = items[0]!;
    // The id is right: the admin gets the row.
    expect((await ask(admin, { records: [{ type, id }] })).records, type).toHaveLength(1);
    // Neither as what it is, nor passed off as one of their own.
    const claims = [type, "my-timesheet", "my-invoice", "my-declared-hours", "my-payslip"];
    expect(
      await ask(page.request, { records: claims.map((claim) => ({ type: claim, id })) }),
      type,
    ).toEqual({ records: [] });

    if (type === "person" || type === "project") {
      expect((await ask(admin, { inside: { type, id } })).links.length).toBeGreaterThan(0);
      expect(await ask(page.request, { inside: { type, id } }), type).toEqual({
        links: [],
        groups: [],
      });
    }
  }

  await admin.dispose();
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
