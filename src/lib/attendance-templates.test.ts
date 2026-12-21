import { describe, expect, it } from "vitest";

import {
  plainTextToHtml,
  renderAttendanceSubject,
  renderAttendanceTemplate,
  unknownTemplateTokens,
} from "./attendance-templates";

describe("attendance email templates", () => {
  it.each([
    ["Munkaidőnapló {year} {months}", [1], "hu", "Munkaidőnapló 2027 január"],
    ["Munkaidőnapló {year} {months}", [1, 2, 3], "hu", "Munkaidőnapló 2027 január február március"],
    ["Timesheet {year} {months}", [1], "en", "Timesheet 2027 january"],
    ["Timesheet {months} {year}", [11, 12], "en", "Timesheet november december 2027"],
  ] as const)("renders %s for months %j in %s", (template, months, language, expected) => {
    expect(renderAttendanceSubject(template, { year: 2027, months, language })).toBe(expected);
  });

  it("strips line breaks from the subject so a template cannot add headers", () => {
    expect(
      renderAttendanceSubject("Hello {year}\r\nBcc: someone@example.org", {
        year: 2027,
        months: [1],
        language: "en",
      }),
    ).toBe("Hello 2027 Bcc: someone@example.org");
  });

  it("keeps line breaks in the body", () => {
    expect(
      renderAttendanceTemplate("Sziasztok!\n\n{months} {year}", {
        year: 2027,
        months: [5],
        language: "hu",
      }),
    ).toBe("Sziasztok!\n\nmájus 2027");
  });

  it("names every unknown token, and accepts the two known ones", () => {
    expect(unknownTemplateTokens("Munkaidőnapló {year} {months}")).toEqual([]);
    expect(unknownTemplateTokens("{year} {month} {name} {}")).toEqual(["month", "name", ""]);
  });

  it("escapes the body for the HTML part", () => {
    expect(plainTextToHtml('Hi <b>"you"</b> & co\nbye')).toBe(
      "<div>Hi &lt;b&gt;&quot;you&quot;&lt;/b&gt; &amp; co<br>\nbye</div>",
    );
  });
});
