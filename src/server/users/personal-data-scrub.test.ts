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

  it("replaces a one-word display name only where a member's name stands", () => {
    expect(
      scrubJson(
        { memberName: "Annie", memberNames: ["Annie"], firstName: "Annie", name: "Annie" },
        target,
      ),
    ).toEqual({
      memberName: "Volt munkatárs #7",
      memberNames: ["Volt munkatárs #7"],
      firstName: "Annie",
      name: "Annie",
    });
  });

  it("leaves a namesake's own records alone", () => {
    const shared = { ...target, namesakes: new Map([["m2", ["Ann Kiss", "Annie"]]]) };
    const theirs = {
      key: "m2",
      label: "Ann Kiss",
      lines: [{ id: "e1", member: { id: "m2", name: "Ann Kiss" }, memberName: "Annie" }],
    };
    expect(scrubJson(theirs, shared)).toBe(theirs);
    expect(
      scrubJson([theirs, { key: "m1", label: "Ann Kiss" }, { memberName: "Ann Kiss" }], shared),
    ).toEqual([
      theirs,
      { key: "m1", label: "Volt munkatárs #7" },
      { memberName: "Volt munkatárs #7" },
    ]);

    const renamed = { displayName: "Ann Kiss" };
    expect(scrubJson(renamed, shared, "m2")).toBe(renamed);
    // The other person's address is theirs alone, whoever's record holds it.
    expect(scrubJson({ id: "m2", note: "ann@example.com" }, shared)).toEqual({
      id: "m2",
      note: "anonymous-7@anonymized.invalid",
    });
  });

  it("replaces the person as the one who acted on a namesake's record", () => {
    const shared = { ...target, namesakes: new Map([["m2", ["Ann Kiss"]]]) };
    expect(
      scrubJson({ memberId: "m2", memberName: "Ann Kiss", openedByName: "Ann Kiss" }, shared),
    ).toEqual({ memberId: "m2", memberName: "Ann Kiss", openedByName: "Volt munkatárs #7" });
    expect(scrubJson({ memberId: "m3", openedByName: "Annie" }, target)).toEqual({
      memberId: "m3",
      openedByName: "Volt munkatárs #7",
    });
  });

  it("tells namesakes apart in a report's filter", () => {
    const shared = { ...target, namesakes: new Map([["m2", ["Ann Kiss"]]]) };
    const memberNames = ["Ann Kiss", "Ann Kiss"];
    expect(scrubJson({ memberIds: ["m2", "m1"], memberNames }, shared)).toEqual({
      memberIds: ["m2", "m1"],
      memberNames: ["Ann Kiss", "Volt munkatárs #7"],
    });
    const theirs = { memberIds: ["m2"], memberNames: ["Ann Kiss"] };
    expect(scrubJson(theirs, shared)).toBe(theirs);
  });

  it("returns the same value when nothing names the person", () => {
    const value = { rows: [{ memberId: "m2", name: "Bea" }] };
    expect(scrubJson(value, target)).toBe(value);
  });
});
