import { defineConfig, devices } from "@playwright/test";

import { e2eDatabaseUrl } from "./e2e/database";
import { E2E_OUTBOX_PATH } from "./e2e/outbox";

// Must be `localhost`, not `127.0.0.1`: the Better Auth client always posts to the origin baked
// into `authOrigin` (src/server/auth/auth.ts), so serving the app from the other host fails every
// auth call on a CORS preflight — silently, as a generic "Failed to fetch".
const port = Number(process.env.E2E_PORT ?? 3000);
const baseURL = `http://localhost:${port}`;

/**
 * Signed-in specs are grouped by *audience*, because "which role runs this" is a property of the
 * spec, not of the route it exercises.
 *
 * `authenticated/` holds what must hold for any signed-in member, and every role project runs it.
 * A spec belongs in one of the role directories only when it is genuinely role-bound, and the two
 * reasons that happens are worth keeping apart:
 *
 *  - `authenticated/admin/` — the surface is admin-only, or the assertion is against the admin's
 *    own fixture data. The committed aria snapshot of a populated `/time` week is the latter: it
 *    describes the frozen week `scripts/dev-seed.mjs` plants for the admin, which is one role's
 *    data by construction. The structural assertions around it (landmarks, one `h1`, a region per
 *    weekday, controls addressed within their day, `aria-pressed`) hold for both roles.
 *  - `authenticated/member/` — what a non-admin must *not* be able to see or reach, which only
 *    means anything when asserted as a non-admin.
 */
const everyRole = /authenticated\/[^/]+\.spec\.ts$/;
const adminOnly = /authenticated\/admin\/[^/]+\.spec\.ts$/;
const memberOnly = /authenticated\/member\/[^/]+\.spec\.ts$/;
const anonymousOnly = [/auth\.setup\.ts/, /authenticated\//];

export default defineConfig({
  testDir: "./e2e",
  // Aria baselines are the reviewable artefact of this suite, so they live in one obvious
  // committed directory rather than beside each spec.
  snapshotPathTemplate: "e2e/__aria__/{testFileName}/{arg}{ext}",
  fullyParallel: true,
  retries: process.env.CI ? 2 : 0,
  reporter: [
    ["list"],
    ["html", { open: "never" }],
    // Machine-readable, so a failure can be diagnosed without re-running the suite.
    ["json", { outputFile: "test-results/results.json" }],
    ...(process.env.CI ? [["github"] as const] : []),
  ],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    // Every page runs with `prefers-reduced-motion: reduce`. The atmosphere behind the shell
    // (`Atmosphere.tsx`) drifts and swells two viewport-sized blurred SVGs forever, and headless
    // Chromium rasterises that in its software GPU process: a full CPU core per open page for as
    // long as the page is open, measured at ~1 CPU-second per second against 0.01 with this set.
    // Five workers is five cores gone before a test does anything, and on a busy machine the dev
    // server and hydration starve until clicks land on dead markup and assertions time out.
    // Reduced motion is a preference the app already honours end to end (the global CSS collapses
    // every loop, `/time` passes it to `MotionConfig`), so this tests a real configuration rather
    // than a test-only one, and the atmosphere still renders — resting on frame 0, the frame the
    // visual baselines capture. Nothing in this suite asserts motion.
    //
    // It has to go through `contextOptions`: `use` has no `reducedMotion` fixture, and an unknown
    // key there is silently ignored rather than rejected.
    contextOptions: { reducedMotion: "reduce" },
  },
  // One server, on the ordinary dev port. A second `next dev` for the same directory is refused by
  // Next itself whatever port it is given, and giving the suite its own `distDir` makes `next dev`
  // rewrite the tracked `tsconfig.json` and `next-env.d.ts` on every switch. So either Playwright
  // starts the server (CI, and locally with nothing running) or it reuses one already started with
  // the file outbox — `pnpm dev:e2e` does exactly that.
  webServer: {
    command: `pnpm dev --port ${port}`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      // Auth emails go to a file the setup project can read. Refused outside development by
      // getEmailDeliveryMode, so this can never leak plaintext links from a real deploy.
      AUTH_EMAIL_DELIVERY_MODE: "file",
      AUTH_EMAIL_FILE: E2E_OUTBOX_PATH,
      // Local .env.local sets this; CI has no such file and would otherwise bounce every
      // authenticated request to the security-setup screen.
      AUTH_SECURITY_SETUP_MODE: "optional",
      // The suite's own database, never the one a developer browses — see e2e/database.ts. This
      // only reaches a server Playwright starts itself; a reused `pnpm dev:e2e` sets it from
      // `node scripts/dev-db.mjs test-url` instead.
      DATABASE_URL: e2eDatabaseUrl(),
      // The weekly time lock would close the frozen 2025 week the specs write to
      // (docs/weekly-time-lock.md, "Testing"). `pnpm dev:e2e` sets the same.
      TIME_LOCK_STARTS_AT: "off",
      BETTER_AUTH_URL: baseURL,
      NEXT_PUBLIC_APP_URL: baseURL,
      NEXT_PUBLIC_BETTER_AUTH_URL: baseURL,
    },
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    { name: "routes", testMatch: /routes\.setup\.ts/, dependencies: ["setup"] },
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      testIgnore: anonymousOnly,
    },
    {
      name: "mobile-chrome",
      use: { ...devices["Pixel 7"] },
      testIgnore: anonymousOnly,
    },
    {
      name: "admin",
      use: { ...devices["Desktop Chrome"], storageState: "e2e/.auth/admin.json" },
      testMatch: [everyRole, adminOnly],
      dependencies: ["setup", "routes"],
    },
    {
      name: "member",
      use: { ...devices["Desktop Chrome"], storageState: "e2e/.auth/member.json" },
      testMatch: [everyRole, memberOnly],
      dependencies: ["setup", "routes"],
    },
  ],
});
