import type { Inline } from "./blocks";

/**
 * The editing of one run of text. Typed text lives between the locked values and the gaps, never
 * around them, so no key press can take a value out of a document.
 */

/** Joins neighbouring texts of the same weight and drops the empty ones. What gets saved. */
export function compactInlines(inlines: readonly Inline[]): Inline[] {
  return inlines.reduce<Inline[]>((joined, item) => {
    const last = joined.at(-1);
    if (item.type === "text" && !item.text) return joined;
    if (item.type === "text" && last?.type === "text" && !item.bold === !last.bold) {
      return [...joined.slice(0, -1), { ...last, text: last.text + item.text }];
    }
    return [...joined, item];
  }, []);
}

/** Adds an empty text wherever somebody may want to type: at both ends and between two values. */
export function editableInlines(inlines: readonly Inline[]): Inline[] {
  const padded = inlines.reduce<Inline[]>((list, item) => {
    const last = list.at(-1);
    const needsText = item.type !== "text" && last?.type !== "text";
    return [...list, ...(needsText ? [{ type: "text", text: "" } as const] : []), item];
  }, []);
  return padded.at(-1)?.type === "text" ? padded : [...padded, { type: "text", text: "" }];
}

/** Turns the selected part of one text bold, or back when all of the text already is. */
export function toggleBold(
  inlines: readonly Inline[],
  index: number,
  start: number,
  end: number,
): Inline[] {
  const item = inlines[index];
  if (item?.type !== "text" || start >= end) return [...inlines];
  const part = (text: string, bold: boolean): Inline =>
    bold ? { type: "text", text, bold: true } : { type: "text", text };
  const bold = Boolean(item.bold);

  return compactInlines([
    ...inlines.slice(0, index),
    part(item.text.slice(0, start), bold),
    part(item.text.slice(start, end), !bold),
    part(item.text.slice(end), bold),
    ...inlines.slice(index + 1),
  ]);
}

/** What Enter does: everything after the caret goes to a line of its own. */
export function splitInlines(
  inlines: readonly Inline[],
  index: number,
  offset: number,
): [Inline[], Inline[]] {
  const item = inlines[index];
  if (item?.type !== "text") return [[...inlines], []];
  return [
    compactInlines([...inlines.slice(0, index), { ...item, text: item.text.slice(0, offset) }]),
    compactInlines([{ ...item, text: item.text.slice(offset) }, ...inlines.slice(index + 1)]),
  ];
}
