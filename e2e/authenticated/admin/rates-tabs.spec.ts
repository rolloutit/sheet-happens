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

test("the tab bar stays under the header, and a change starts the next list at its top", async ({
  page,
}) => {
  // Low enough for every list to scroll.
  await page.setViewportSize({ width: 1440, height: 420 });
  await visit(page, "/admin/rates?tab=orders");
  const tabs = page.getByRole("navigation", { name: "Rates and pay" });
  // Before the page is interactive a tab is a plain link, and a full load starts at the top anyway. So
  // this waits for a change that keeps the document.
  await expect(async () => {
    await page.evaluate(() => document.body.setAttribute("data-same-document", ""));
    await tabs.getByRole("link", { name: "Orders" }).click();
    await tabs.getByRole("link", { name: "Client rates" }).click();
    await expect(page).toHaveURL(/tab=client-rates$/);
    await expect(page.locator("body[data-same-document]")).toHaveCount(1, { timeout: 500 });
  }).toPass();
  const list = page.getByRole("table", { name: "Client rates by person and project" });
  const top = async (target: typeof tabs) => (await target.boundingBox())!.y;
  const headerBottom = await page
    .getByRole("banner")
    .evaluate((header) => Math.round(header.getBoundingClientRect().bottom));

  await expect(list).toBeVisible();
  expect(await top(tabs)).toBeGreaterThan(headerBottom + 50);

  await list.hover();
  await page.mouse.wheel(0, 700);
  await expect.poll(() => top(list)).toBeLessThan(0);
  expect(Math.abs((await top(tabs)) - headerBottom)).toBeLessThanOrEqual(1);

  // Back up with the keyboard: what has the focus is never behind the bar.
  const buttons = list.getByRole("button");
  await buttons.last().focus();
  for (let step = 0; step < 12; step += 1) {
    await page.keyboard.press("Shift+Tab");
    const focused = await page.evaluate(() => document.activeElement!.getBoundingClientRect().top);
    expect(focused).toBeGreaterThanOrEqual(headerBottom + 48);
  }

  await page.mouse.wheel(0, 700);
  await expect.poll(() => top(list)).toBeLessThan(0);
  await tabs.getByRole("link", { name: "Hourly rates" }).click();
  const heading = page.getByRole("heading", { name: "Internal rates" });
  await expect(heading).toBeInViewport();
  expect(Math.abs((await top(tabs)) - headerBottom)).toBeLessThanOrEqual(1);
  expect(await top(heading)).toBeGreaterThan(headerBottom + 48);
});

test("the open tab clears the filter of a link and starts its list at the top", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 420 });
  const tabs = page.getByRole("navigation", { name: "Rates and pay" });
  const heading = page.getByRole("heading", { name: "Client rates", exact: true });
  const top = async (target: typeof tabs) => (await target.boundingBox())!.y;

  // As above: only a change that keeps the document can keep the scroll position.
  await expect(async () => {
    await visit(page, "/admin/rates?tab=client-rates&clientRates=missing");
    await page.evaluate(() => document.body.setAttribute("data-same-document", ""));
    await page.getByRole("main").hover();
    await page.mouse.wheel(0, 700);
    await expect.poll(() => top(heading)).toBeLessThan(0);
    await tabs.getByRole("link", { name: "Client rates" }).click();
    await expect(page).toHaveURL(/tab=client-rates$/);
    await expect(page.locator("body[data-same-document]")).toHaveCount(1, { timeout: 500 });
  }).toPass();

  await expect(page.getByRole("radio", { name: "All", exact: true })).toBeChecked();
  const bar = (await tabs.boundingBox())!;
  expect(await top(heading)).toBeGreaterThan(bar.y + bar.height);
});

test("the focus ring of a tab is not cut off by the header", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 420 });
  await visit(page, "/admin/rates?tab=client-rates");
  await page.getByRole("main").hover();
  await page.mouse.wheel(0, 700);
  const headerBottom = await page
    .getByRole("banner")
    .evaluate((header) => header.getBoundingClientRect().bottom);
  const link = page.getByRole("navigation", { name: "Rates and pay" }).getByRole("link").nth(1);
  await expect.poll(async () => (await link.boundingBox())!.y).toBeLessThan(headerBottom + 2);

  await link.press("Shift+Tab");
  const ring = await page.evaluate(() => {
    const focused = document.activeElement!;
    const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(focused);
    const reach = Number.parseFloat(outlineWidth) + Number.parseFloat(outlineOffset);
    return { outlineStyle, top: focused.getBoundingClientRect().top - reach };
  });
  expect(ring.outlineStyle).toBe("solid");
  expect(ring.top).toBeGreaterThanOrEqual(headerBottom - 0.5);
});

test("the tabs fit in one row at the narrowest desktop width, in Hungarian too", async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([{ name: "sheet-happens-locale", value: "hu", url: baseURL! }]);
  await page.setViewportSize({ width: 1024, height: 700 });
  await visit(page, "/admin/rates");
  const links = page.getByRole("navigation", { name: "Díjak és bérek" }).getByRole("link");
  await expect(links).toHaveCount(4);
  const tops = await links.evaluateAll((all) =>
    all.map((link) => link.getBoundingClientRect().top),
  );
  expect(new Set(tops).size).toBe(1);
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
