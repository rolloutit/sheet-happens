/**
 * What the client pays for someone must never reach that person.
 *
 * The seed gives this member a client rate no other number in the fixture looks like (`7777.77`,
 * scripts/dev-seed.mjs). The spec reads every response the browser gets, not only the visible
 * text: a rate that travels in the page data and is never shown is just as much of a leak.
 * `admin/client-rates.spec.ts` asserts that the same amount does reach an admin, which is what
 * keeps this one from passing on a seed that lost it.
 */
import { expect, test, visit } from "../../fixtures";

/** Raw, and as either locale would print it, with any kind of thousands separator. */
const SECRET = /7[\s,.\u00a0\u202f]?777[.,]77/;

const MEMBER_ROUTES = ["/dashboard", "/time", "/rates", "/timesheets", "/settings", "/help"];

for (const route of MEMBER_ROUTES) {
  test(`${route} carries no client rate`, async ({ page }) => {
    const bodies: Array<Promise<{ url: string; body: string }>> = [];
    page.on("response", (response) => {
      if (/^(text|application\/json)/.test(response.headers()["content-type"] ?? "")) {
        bodies.push(
          response
            .text()
            .catch(() => "")
            .then((body) => ({ url: response.url(), body })),
        );
      }
    });

    await visit(page, route);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    // The page data a client-side navigation would fetch, which can hold more than the HTML shows.
    const data = await page.request.get(route, { headers: { RSC: "1" } });
    expect(data.ok()).toBe(true);
    bodies.push(data.text().then((body) => ({ url: `${route} (page data)`, body })));

    const received = await Promise.all(bodies);
    expect(received.some(({ body }) => body.length > 1000)).toBe(true);
    expect(received.filter(({ body }) => SECRET.test(body)).map(({ url }) => url)).toEqual([]);
  });
}

for (const route of [
  "/admin/rates?tab=client-rates&clientRates=missing",
  "/admin/reports/revenue?from=2025-03&to=2025-03",
  "/admin/reports/margin?from=2025-03&to=2025-03",
  "/admin/reports/quick?month=2025-03",
  "/admin/reports/quick/payslips?month=2025-03",
  "/admin/reports/quick/invoices",
  "/admin/reports/quick/pairing",
]) {
  test(`turns a member away from ${route}`, async ({ page }) => {
    await visit(page, route);
    await expect(page).toHaveURL(/\/account-status\?.*reason=admin-required/);
    expect(await page.content()).not.toMatch(SECRET);
  });
}
