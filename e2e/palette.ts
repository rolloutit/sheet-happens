import type { Page } from "@playwright/test";

import { expect } from "./fixtures";

/** Opens the shell's `⌘K` palette, whose English name is "Jump anywhere". */
export async function openPalette(page: Page) {
  const palette = page.getByRole("dialog", { name: "Jump anywhere" });

  // The chord does nothing until the shell has hydrated, so it is pressed until it does.
  await expect(async () => {
    if (!(await palette.isVisible())) await page.keyboard.press("ControlOrMeta+k");
    await expect(palette).toBeVisible({ timeout: 1_000 });
  }).toPass();

  return { palette, field: palette.getByRole("combobox"), options: palette.getByRole("option") };
}
