/**
 * The page about one member: from the search to the page, and on to the drawer that edits them.
 *
 * Hours, timesheets and what is missing move with the calendar, so the assertions are on the
 * shape: who it is, which regions they have, and where the links lead.
 */
import type { Page } from "@playwright/test";

import { expect, test, visit } from "../../fixtures";
import { openPalette } from "../../palette";

const PERSON_URL = /\/admin\/people\/[0-9a-f-]{36}$/;

async function openPerson(page: Page, query: string) {
  await visit(page, "/dashboard");
  const { palette, field } = await openPalette(page);
  await field.fill(query);
  await palette.getByRole("group", { name: "People" }).getByRole("option").first().click();
  await expect(page).toHaveURL(PERSON_URL);
}

test("leads from the search to the page, to the edit drawer and back", async ({
  page,
  makeAxeBuilder,
}) => {
  await openPerson(page, "dora kovacs");

  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("Dóra Kovács");
  await expect(main).toContainText("dora.kovacs@example.com");
  // An employee: leave and payslips, no timesheets.
  for (const name of ["Needs attention", "Hours", "Projects", "Internal rate", "Leave"]) {
    await expect(main.getByRole("region", { name, exact: true })).toBeVisible();
  }
  await expect(main.getByRole("region", { name: "Payslips" })).toBeVisible();
  await expect(main.getByRole("region", { name: /Timesheets/ })).toHaveCount(0);
  const { violations } = await makeAxeBuilder().analyze();
  expect(violations).toEqual([]);

  await main.getByRole("link", { name: "Edit details" }).click();
  await expect(page).toHaveURL(/\/admin\/people\?member=[0-9a-f-]{36}$/);
  await expect(page.getByRole("dialog")).toContainText("dora.kovacs@example.com");
  await page.goBack();
  await expect(page).toHaveURL(PERSON_URL);
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("Dóra Kovács");
});

test("shows a contractor's timesheets and opens one", async ({ page }) => {
  await openPerson(page, "contractor@example.com");

  const timesheets = page.getByRole("region", { name: "Timesheets and invoices" });
  await expect(page.getByRole("region", { name: "Leave", exact: true })).toHaveCount(0);
  await timesheets.getByRole("listitem").first().getByRole("link").click();
  await expect(page).toHaveURL(/\/admin\/timesheets\/[0-9a-f-]{36}$/);
});

test("names a raise without a signed contract amendment, and leads to it", async ({ page }) => {
  await openPerson(page, "dora.kovacs@example.com");

  // contracts.spec.ts drafts this amendment and withdraws it, so only its state can differ here.
  await page
    .getByRole("region", { name: "Needs attention" })
    .getByRole("link", { name: /^New base salary from .+ contract amendment/ })
    .click();
  await expect(page).toHaveURL(/\/admin\/rates\?tab=salaries$/);
  await expect(
    page.getByRole("table", { name: "Base salaries and amendments by person" }),
  ).toBeInViewport();
});

test("is where a name in the list of people leads", async ({ page }) => {
  await visit(page, "/admin/people?q=dora");
  await page.getByRole("link", { name: "Dóra Kovács" }).click();
  await expect(page).toHaveURL(PERSON_URL);
  await page.getByRole("main").getByRole("link", { name: "Back to people" }).click();
  await expect(page).toHaveURL(/\/admin\/people$/);
});

test("is not found for somebody who does not exist", async ({ page }) => {
  for (const id of ["nonsense", "00000000-0000-4000-8000-000000000000"]) {
    const response = await page.goto(`/admin/people/${id}`);
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Person not found");
    await expect(page.getByRole("link", { name: "Back to people" })).toBeVisible();
  }
});

for (const locale of ["hu", "en"]) {
  test(`fits a phone in ${locale}`, async ({ page, context, baseURL }) => {
    const found = await page.request.post("/api/search", { data: { query: "contractor" } });
    const { groups } = await found.json();
    const people: { type: string; items: { href: string }[] } = groups.find(
      ({ type }: { type: string }) => type === "person",
    );
    await context.addCookies([{ name: "sheet-happens-locale", value: locale, url: baseURL! }]);
    await page.setViewportSize({ width: 360, height: 800 });

    await visit(page, people.items[0]!.href);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBe(0);
  });
}
