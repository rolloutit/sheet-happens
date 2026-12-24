import type { Page } from "@playwright/test";

/**
 * Where content sticks out past the viewport's right edge without a scroll container of its own to
 * hold it. Named in the failure, so a regression says which element to fix rather than only by how
 * many pixels. Decorative layers clip themselves and are skipped by the same rule.
 */
export function overflowReport(page: Page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const isContained = (element: Element) => {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (parent === document.body) return false;
        if (getComputedStyle(parent).overflowX !== "visible") return true;
      }
      return false;
    };
    const offenders = [...document.body.querySelectorAll("*")]
      .filter(
        (element) =>
          element.getBoundingClientRect().right > root.clientWidth + 0.5 && !isContained(element),
      )
      .map((element) => `${element.tagName.toLowerCase()}.${element.getAttribute("class") ?? ""}`);

    return { overflow: root.scrollWidth - root.clientWidth, offenders: offenders.slice(0, 40) };
  });
}
