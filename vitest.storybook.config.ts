import path from "node:path";
import { fileURLToPath } from "node:url";

import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

const dirname =
  typeof __dirname !== "undefined" ? __dirname : path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        plugins: [storybookTest({ configDir: path.join(dirname, ".storybook") })],
        test: {
          name: "storybook",
          browser: {
            enabled: true,
            headless: true,
            provider: playwright({}),
            /**
             * The width the stories are asserted at, stated rather than inherited.
             *
             * Every interaction story here drives the desktop layout, and several reach controls
             * Tailwind hides below `sm` — the Pager's numbered buttons, a table's sort headers, the
             * language toggle. Vitest 5 sizes the test iframe from `browser.viewport`, whose own
             * default is a 414x896 phone. `@storybook/addon-vitest` then resizes the page to
             * 1200x900 before every story (its `setViewport`, unless the story names a viewport),
             * so on today's tree this line is the fallback rather than the deciding value: the
             * suite also passes without it. It stays so that the fallback is a desktop too.
             *
             * A story that wants a narrow viewport should say so itself rather than rely on this.
             */
            viewport: { width: 1280, height: 800 },
            instances: [{ browser: "chromium" }],
          },
        },
      },
    ],
  },
});
