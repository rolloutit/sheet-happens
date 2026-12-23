import { describe, expect, it } from "vitest";

import { text, type Inline } from "./blocks";
import { compactInlines, editableInlines, splitInlines, toggleBold } from "./edit";

const fee: Inline = { type: "value", key: "fee" };
const date: Inline = { type: "value", key: "effectiveFrom" };

describe("editing a run of text", () => {
  it("has a place to type around every locked value, and saves none of the empty ones", () => {
    const editable = editableInlines([fee, date]);
    expect(editable.map((item) => item.type)).toEqual(["text", "value", "text", "value", "text"]);
    expect(compactInlines(editable)).toEqual([fee, date]);
    expect(editableInlines([])).toEqual([text("")]);
    expect(editableInlines([text("a"), text("b", true)])).toEqual([text("a"), text("b", true)]);
  });

  it("makes the selected words bold and plain again", () => {
    const bold = toggleBold([text("one two three"), fee], 0, 4, 7);
    expect(bold).toEqual([text("one "), text("two", true), text(" three"), fee]);
    expect(toggleBold(bold, 1, 0, 3)).toEqual([text("one two three"), fee]);
  });

  it("leaves a locked value and an empty selection alone", () => {
    expect(toggleBold([fee], 0, 0, 3)).toEqual([fee]);
    expect(toggleBold([text("one")], 0, 1, 1)).toEqual([text("one")]);
  });

  it("splits at the caret and keeps every value", () => {
    expect(splitInlines([text("from "), date, text(". It ends")], 2, 2)).toEqual([
      [text("from "), date, text(". ")],
      [text("It ends")],
    ]);
    expect(splitInlines([text("before after"), fee], 0, 6)).toEqual([
      [text("before")],
      [text(" after"), fee],
    ]);
  });
});
