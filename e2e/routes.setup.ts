/**
 * Compiles the app's pages before the signed-in specs run.
 *
 * The suite runs against `next dev`, which compiles a route on its first request. A spec that opens
 * a page with `visit` waits for that as a navigation does, for up to 30 seconds. A spec that gets
 * there by a click does not: the address only changes once the server has answered, and an
 * assertion waits 5 seconds for it. On the two workers of CI a first compile takes longer than
 * that, so whichever spec was the first to click its way to a page failed, and passed on the retry.
 *
 * From cold it takes some 20 seconds on a laptop, and 3 once everything is compiled. The pages are
 * read from `app/`, so a new one is covered without a change here.
 */
import { readdirSync } from "node:fs";

import { expect, test as setup } from "@playwright/test";

/** No record has it. The page is compiled before it finds that out. */
const NO_ID = "00000000-0000-4000-8000-000000000000";

/** What the shell asks for on every page, and `⌘K` while typing. */
const SHELL_ENDPOINTS = ["/api/notifications", "/api/search"];

function pagePaths() {
  return readdirSync("app", { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => /(^|\/)page\.tsx$/.test(file))
    .map((file) => `/${file.replace(/\/?page\.tsx$/, "").replace(/\[[^\]]+\]/g, NO_ID)}`);
}

setup.use({ storageState: "e2e/.auth/admin.json" });

setup("compile the pages", async ({ request }) => {
  setup.setTimeout(240_000);
  const paths = [...SHELL_ENDPOINTS, ...pagePaths()];
  const failed: string[] = [];

  async function compileNext() {
    for (let path = paths.shift(); path; path = paths.shift()) {
      const response = await request.get(path, { maxRedirects: 0, maxRetries: 2, timeout: 60_000 });
      if (response.status() >= 500) failed.push(`${path}: ${response.status()}`);
    }
  }

  // Two at a time: they share most of their modules, and the anonymous specs run alongside.
  await Promise.all([compileNext(), compileNext()]);
  expect(failed).toEqual([]);
});
