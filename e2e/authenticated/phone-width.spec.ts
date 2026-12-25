/**
 * No page may scroll sideways on a phone.
 *
 * One child that cannot shrink is enough to widen everything around it: a grid track takes the
 * min-content width of its widest item, so the whole page stretches and every sibling card with it.
 * Both roles run this, because the two dashboards share almost no blocks, and both locales, because
 * Hungarian labels are the longer ones. 360 px is the narrowest phone in common use.
 */
import { expect, test, visit } from "../fixtures";
import { overflowReport } from "../phone-width";

const WIDTHS = [360, 412];
const LOCALES = ["hu", "en"];
const ROUTES = ["/dashboard", "/settings", "/timesheets"];

for (const route of ROUTES) {
  for (const locale of LOCALES) {
    test(`${route} fits a phone in ${locale}`, async ({ page, context, baseURL }, testInfo) => {
      test.skip(
        route === "/timesheets" && testInfo.project.name !== "member",
        "/timesheets is the contractor's page; an admin is redirected away from it",
      );
      await context.addCookies([{ name: "sheet-happens-locale", value: locale, url: baseURL! }]);
      await page.setViewportSize({ width: WIDTHS[0]!, height: 800 });
      await visit(page, route);
      await expect(page).toHaveURL(new RegExp(`${route}$`));
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      // A heading in the page's body, not the title in the shell's top bar.
      await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);

      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 });
        expect.soft(await overflowReport(page), `${route} at ${width}px`).toEqual({
          overflow: 0,
          offenders: [],
        });
      }
    });
  }
}
