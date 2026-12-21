/**
 * The subject and body templates of the email that sends the attendance record to the accountant
 * (docs/leave-allowance-timesheet-export.md §6). Client-safe: the settings form renders a live
 * example with the same code the send uses.
 *
 * Two variables, in braces rather than angle brackets, which an HTML email would swallow as tags:
 * `{year}` and `{months}` (the month names, lowercase, space-separated, in the template language).
 */

export const ATTENDANCE_TEMPLATE_TOKENS = ["year", "months"] as const;

export type AttendanceTemplateLanguage = "hu" | "en";

const TOKEN_PATTERN = /\{([^{}]*)\}/g;

/** Every `{…}` in a template that is not a known variable, in order of appearance. */
export function unknownTemplateTokens(
  template: string,
  tokens: readonly string[] = ATTENDANCE_TEMPLATE_TOKENS,
) {
  const known = new Set<string>(tokens);
  return [...template.matchAll(TOKEN_PATTERN)]
    .map((match) => match[1]!)
    .filter((token) => !known.has(token));
}

export function attendanceMonthNames(
  year: number,
  months: readonly number[],
  language: AttendanceTemplateLanguage,
) {
  const format = new Intl.DateTimeFormat(language, { month: "long", timeZone: "UTC" });
  return months
    .map((month) =>
      format.format(new Date(Date.UTC(year, month - 1, 1))).toLocaleLowerCase(language),
    )
    .join(" ");
}

export function renderAttendanceTemplate(
  template: string,
  input: { year: number; months: readonly number[]; language: AttendanceTemplateLanguage },
) {
  const values: Record<(typeof ATTENDANCE_TEMPLATE_TOKENS)[number], string> = {
    year: String(input.year),
    months: attendanceMonthNames(input.year, input.months, input.language),
  };
  return template.replace(TOKEN_PATTERN, (whole, token: string) =>
    token in values ? values[token as keyof typeof values] : whole,
  );
}

/** A subject is one line: line breaks would let a template inject headers. */
export function renderAttendanceSubject(
  template: string,
  input: Parameters<typeof renderAttendanceTemplate>[1],
) {
  return renderAttendanceTemplate(template, input)
    .replace(/[\r\n]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** The HTML part of a plain-text body: the same text, escaped, with its line breaks kept. */
export function plainTextToHtml(text: string) {
  const escaped = text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
  return `<div>${escaped.replace(/\r\n|\r|\n/g, "<br>\n")}</div>`;
}
