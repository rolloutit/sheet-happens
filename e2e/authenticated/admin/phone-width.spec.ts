/**
 * No admin page may scroll sideways on a phone: the admin half of `../phone-width.spec.ts`, which
 * says why both locales are measured. A wide table may scroll inside its own box.
 *
 * `/leave` is here too, because the seeded admin is also an employee, and the seeded member is a
 * contractor who has no leave page. 320 px is what WCAG 1.4.10 (Reflow) asks for.
 */
import { expect, test, visit } from "../../fixtures";
import { overflowReport } from "../../phone-width";

const WIDTHS = [320, 375];
const LOCALES = ["hu", "en"];
const ROUTES = [
  "/admin/leave",
  // A month other than the current one, which adds the "this month" button beside the arrows.
  "/admin/leave?view=calendar&month=2025-03",
  "/leave?month=2025-03",
  "/leave?view=list",
  "/admin/reports",
  "/admin/reports?period=custom",
  "/admin/reports?view=PROJECT",
  "/admin/system",
  "/help?tab=connector",
];

for (const route of ROUTES) {
  for (const locale of LOCALES) {
    test(`${route} fits a phone in ${locale}`, async ({ page, context, baseURL }) => {
      await context.addCookies([{ name: "sheet-happens-locale", value: locale, url: baseURL! }]);
      await page.setViewportSize({ width: WIDTHS[0]!, height: 800 });
      await visit(page, route);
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
