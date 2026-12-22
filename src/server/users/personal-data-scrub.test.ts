import { describe, expect, it } from "vitest";

import { buildPseudonym, scrubJson, scrubText } from "./personal-data-scrub";

const target = {
  memberId: "m1",
  emails: ["ann@example.com"],
  names: ["Ann Kiss", "Kiss Ann", "Annie"],
  pseudonym: buildPseudonym(7),
};

describe("scrubText", () => {
  it("replaces a full name and an email in either order and any case", () => {
    expect(scrubText("KISS ANN (ann@example.com) left", target)).toBe(
      "Volt munkatárs #7 (anonymous-7@anonymized.invalid) left",
    );
  });

  it("leaves longer names, other addresses and a lone nickname in a text alone", () => {
    for (const text of ["Kiss Anna", "joann@example.com", "Call Annie tomorrow"]) {
      expect(scrubText(text, target)).toBe(text);
    }
    expect(scrubText("Annie", target)).toBe("Volt munkatárs #7");
  });
});

describe("scrubJson", () => {
  it("replaces the fields of the person's own objects, whatever name they hold", () => {
    expect(
      scrubJson(
        {
          rows: [
            { member: { id: "m1", name: "Old Name", email: "old@example.com", initials: "ON" } },
            { memberId: "m2", firstName: "Bea", lastName: "Kiss" },
          ],
          title: "Report for Ann Kiss",
          minutes: 60,
        },
        target,
      ),
    ).toEqual({
      rows: [
        {
          member: {
            id: "m1",
            name: "Volt munkatárs #7",
            email: "anonymous-7@anonymized.invalid",
            initials: "#7",
          },
        },
        { memberId: "m2", firstName: "Bea", lastName: "Kiss" },
      ],
      title: "Report for Volt munkatárs #7",
      minutes: 60,
    });
  });

  it("returns the same value when nothing names the person", () => {
    const value = { rows: [{ memberId: "m2", name: "Bea" }] };
    expect(scrubJson(value, target)).toBe(value);
  });
});
