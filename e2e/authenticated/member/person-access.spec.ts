/**
 * The page about one member, tried by somebody who is not an admin: a colleague's, their own, and
 * an address nobody has. All three get the same refusal, so it does not tell which ids exist.
 */
import { expect, test, visit } from "../../fixtures";

const NOBODY = "00000000-0000-4000-8000-000000000000";

test("refuses every person's page alike, their own included", async ({
  page,
  playwright,
  baseURL,
}) => {
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: "e2e/.auth/admin.json",
  });
  const hrefOf = async (query: string): Promise<string> => {
    const response = await admin.post("/api/search", { data: { query } });
    const { groups } = await response.json();
    return groups.find(({ type }: { type: string }) => type === "person").items[0].href;
  };
  const colleague = await hrefOf("dora kovacs");
  const own = await hrefOf("contractor@example.com");
  // The addresses are right: the admin gets the pages.
  for (const [href, name] of [
    [colleague, "dora.kovacs@example.com"],
    [own, "contractor@example.com"],
  ] as const) {
    const response = await admin.get(href);
    expect(response.status()).toBe(200);
    expect(await response.text()).toContain(name);
  }

  const answers = [];
  for (const href of [colleague, own, `/admin/people/${NOBODY}`]) {
    const response = await page.request.get(href, { maxRedirects: 0 });
    const body = await response.text();
    expect(body).not.toMatch(/Kovács|dora\.kovacs/);
    answers.push({
      status: response.status(),
      location: response.headers().location?.replace(encodeURIComponent(href), "<href>"),
    });

    await visit(page, href);
    await expect(page).toHaveURL(
      `/account-status?callbackURL=${encodeURIComponent(href)}&reason=admin-required`,
    );
    await expect(page.getByRole("heading", { name: "Admin access required" })).toBeVisible();
  }
  expect(answers[0]).toEqual({
    status: 307,
    location: expect.stringContaining("reason=admin-required"),
  });
  expect(answers[1]).toEqual(answers[0]);
  expect(answers[2]).toEqual(answers[0]);

  await admin.dispose();
});
