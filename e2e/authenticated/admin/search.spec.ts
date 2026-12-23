/**
 * Data search in the `⌘K` palette as an admin: from a few letters to the open record.
 *
 * Every assertion is on fixed seed data: project and member names, and the leave and frozen week
 * of March 2025.
 */
import { expect, test, visit } from "../../fixtures";
import { openPalette } from "../../palette";

test("opens a project's drawer from its name", async ({ page, makeAxeBuilder }) => {
  await visit(page, "/time");
  const { palette, field, options } = await openPalette(page);

  await field.fill("atlas platf");
  await expect(options.first()).toHaveAccessibleName(/^Atlas Platform/);
  const { violations } = await makeAxeBuilder().include('[role="dialog"]').analyze();
  expect(violations).toEqual([]);

  await expect(palette.getByRole("group", { name: "Projects" })).toBeVisible();
  await field.press("Enter");

  await expect(page).toHaveURL(/\/admin\/projects\?project=[0-9a-f-]{36}$/);
  const drawer = page.getByRole("dialog", { name: "Atlas Platform" });
  await expect(drawer.getByRole("button", { name: "Assign member" })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(/\/admin\/projects$/);
});

test("shows an archived project without anything to change", async ({ page }) => {
  await visit(page, "/dashboard");
  const { field, options } = await openPalette(page);

  await field.fill("orion legacy");
  const row = options.filter({ hasText: "archived" }).first();
  await expect(row).toBeVisible();
  await row.click();

  const drawer = page.getByRole("dialog", { name: "Orion Legacy Migration" });
  await expect(drawer).toContainText("This project is archived");
  await expect(drawer.getByRole("button", { name: "Assign member" })).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: "Edit" })).toHaveCount(0);
});

test("opens a person and their rates, from a name typed without accents", async ({ page }) => {
  await visit(page, "/dashboard");
  let { palette, field } = await openPalette(page);

  await field.fill("dora kovacs");
  await palette.getByRole("group", { name: "People" }).getByRole("option").click();
  await expect(page).toHaveURL(/\/admin\/people\?member=/);
  await expect(page.getByRole("dialog")).toContainText("dora.kovacs@example.com");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/admin\/people$/);

  ({ palette, field } = await openPalette(page));
  await field.fill("dora rates");
  await palette.getByRole("group", { name: "Rates" }).getByRole("option").click();
  await expect(page).toHaveURL(/\/admin\/rates\?member=/);
  await expect(page.getByRole("dialog")).toContainText("Dóra Kovács");
});

test("steps into a person, on into a project, and back out again", async ({
  page,
  makeAxeBuilder,
}) => {
  await visit(page, "/dashboard");
  const { palette, field, options } = await openPalette(page);

  await field.fill("dora kovacs");
  await expect(options.first()).toHaveAccessibleName(/^Dóra Kovács/);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await field.press("Tab");

  const pages = palette.getByRole("group", { name: "Dóra Kovács" }).getByRole("option");
  // An employee: payslips and leave, no timesheets.
  await expect(pages).toHaveText(["Details", "Rates", "Payslips", "Leave", "This month's report"]);
  await expect(field).toBeFocused();
  const { violations } = await makeAxeBuilder().include('[role="dialog"]').analyze();
  expect(violations).toEqual([]);

  // Her projects are listed as well, and each can be stepped into the same way.
  const project = palette.getByRole("group", { name: "Projects" }).getByRole("option").first();
  await expect(project).toBeVisible();
  await project.hover();
  await field.press("Tab");
  await expect(
    palette.getByRole("group", { name: "People" }).getByRole("option", { name: /^Dóra Kovács/ }),
  ).toBeVisible();

  await field.press("Backspace");
  await expect(pages).toHaveCount(5);
  await field.press("Backspace");
  await expect(field).toHaveValue("dora kovacs");

  await expect(options.first()).toHaveAccessibleName(/^Dóra Kovács/);
  await field.press("Tab");
  await pages.filter({ hasText: "Payslips" }).click();
  await expect(page).toHaveURL(/\/admin\/payslips\?employeeMemberId=[0-9a-f-]{36}$/);
  await expect(page.getByRole("main")).toContainText("Dóra Kovács");
});

test("offers what was opened last on the empty field", async ({ page }) => {
  await visit(page, "/dashboard");
  let { palette, field, options } = await openPalette(page);
  await expect(palette.getByRole("group", { name: "Recently opened" })).toHaveCount(0);

  await field.fill("dora kovacs");
  await expect(options.first()).toHaveAccessibleName(/^Dóra Kovács/);
  await field.press("Enter");
  await expect(page).toHaveURL(/\/admin\/people\?member=/);
  // Only a type and an id stay in the browser.
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(stored).toMatch(/sheet-happens:recent:/);
  expect(stored).not.toMatch(/dora|kovács/i);

  await visit(page, "/dashboard");
  ({ palette, field, options } = await openPalette(page));
  const recent = palette.getByRole("group", { name: "Recently opened" }).getByRole("option");
  await expect(recent).toHaveCount(1);
  await expect(recent).toHaveAccessibleName(/^Dóra Kovács People · /);
  await expect(recent).toHaveAttribute("aria-selected", "true");
  await field.press("Enter");
  await expect(page).toHaveURL(/\/admin\/people\?member=/);
});

test("opens a project group", async ({ page }) => {
  await visit(page, "/admin/projects");
  const { palette, field } = await openPalette(page);

  await field.fill("project group");
  await palette
    .getByRole("group", { name: /^Project groups/ })
    .getByRole("option")
    .first()
    .click();
  await expect(page).toHaveURL(/\/admin\/projects\?manageGroup=/);
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("finds a leave by its note and does not quote it", async ({ page }) => {
  await visit(page, "/dashboard");
  let { palette, field } = await openPalette(page);

  await field.fill("doctor appointment");
  const colleague = palette.getByRole("option", { name: /Dóra Kovács/ });
  await expect(colleague).toHaveAccessibleName(/found in the note/);
  await expect(colleague).not.toContainText(/appointment|sick/i);
  await page.keyboard.press("Escape");

  // One's own leave opens its details, note included.
  ({ palette, field } = await openPalette(page));
  await field.fill("family trip");
  await palette.getByRole("group", { name: "My leave" }).getByRole("option").click();
  await expect(page).toHaveURL(/\/leave\?month=2025-03&leave=/);
  await expect(page.getByRole("dialog")).toContainText("Family trip");
});

test("finds a colleague's hours and opens that day in the reports", async ({ page }) => {
  await visit(page, "/dashboard");
  const { palette, field } = await openPalette(page);

  await field.fill("contractor qa pass 2025-03");
  const row = palette.getByRole("group", { name: "Time entries", exact: true }).getByRole("option");
  await expect(row).toHaveAccessibleName(
    /QA pass.*Contractor Example · Nimbus Mobile App · Mar 3, 2025/,
  );
  await row.click();

  await expect(page).toHaveURL(
    /\/admin\/reports\?period=day&anchor=2025-03-03&member=[0-9a-f-]{36}$/,
  );
  await expect(page.getByRole("main")).toContainText("Nimbus Mobile App");
});

test("ends with the way to the audit log", async ({ page }) => {
  await visit(page, "/dashboard");
  const { palette, options } = await openPalette(page);

  await palette.getByRole("combobox").fill("zzz qqq");
  await expect(palette.getByRole("status")).toHaveText("Nothing matches.");
  await options.last().click();
  await expect(page).toHaveURL(/\/admin\/audit\?q=zzz\+qqq$/);
});

test("ignores a link to a record that does not exist", async ({ page }) => {
  for (const id of ["nonsense", "00000000-0000-4000-8000-000000000000"]) {
    await visit(page, `/admin/people?member=${id}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await visit(page, `/admin/projects?project=${id}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});
