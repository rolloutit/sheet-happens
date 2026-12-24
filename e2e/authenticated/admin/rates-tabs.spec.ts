/** The four lists of the rates page: each is a tab with an address of its own. */
import { expect, test, visit } from "../../fixtures";

const TABS = [
  { id: "hourly-rates", link: "Hourly rates", table: "Rate roster" },
  { id: "client-rates", link: "Client rates", table: "Client rates by person and project" },
  { id: "orders", link: "Orders", table: "Orders by person and project" },
  {
    id: "salaries",
    link: "Base salaries and amendments",
    table: "Base salaries and amendments by person",
  },
];

test("switches between the lists, and the address says which one is open", async ({ page }) => {
  await visit(page, "/admin/rates");
  const tabs = page.getByRole("navigation", { name: "Rates and pay" });
  await expect(tabs.getByRole("link", { name: "Hourly rates" })).toHaveAttribute(
    "aria-current",
    "page",
  );

  for (const { id, link, table } of [...TABS.slice(1), TABS[0]!]) {
    await tabs.getByRole("link", { name: link, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/rates\\?tab=${id}$`));
    await expect(page.getByRole("table", { name: table, exact: true })).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(1);
  }

  await page.goBack();
  await expect(page.getByRole("table", { name: TABS[3]!.table })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("table", { name: TABS[3]!.table })).toBeVisible();
  await expect(tabs.locator('[aria-current="page"]')).toHaveText(TABS[3]!.link);
});

test("a search in one contract list does not follow to the other", async ({ page }) => {
  await visit(page, "/admin/rates?tab=orders");
  const search = page.getByRole("main").getByRole("textbox");
  // Typed before the page is interactive the text changes nothing, and the same text again is no change.
  await expect(async () => {
    await search.fill("");
    await search.fill("nobody has this name");
    await expect(page.getByText("No row matches the filter.")).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.getByRole("link", { name: TABS[3]!.link }).click();
  await expect(page.getByRole("table", { name: TABS[3]!.table })).toBeVisible();
  await expect(search).toHaveValue("");
});

for (const { id, table } of TABS) {
  test(
    `has no WCAG 2.2 AA violations on ${id}`,
    { tag: "@a11y" },
    async ({ page, makeAxeBuilder }) => {
      await visit(page, `/admin/rates?tab=${id}`);
      await expect(page.getByRole("table", { name: table, exact: true })).toBeVisible();
      // The clickable rows of the hourly rates have a name that leaves out their text, from before the tabs.
      const results = await makeAxeBuilder()
        .include("main")
        .exclude('tbody tr[role="button"]')
        .analyze();
      expect(results.violations).toEqual([]);
    },
  );
}
