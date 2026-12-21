import {
  attendanceMonthNames,
  type AttendanceTemplateLanguage,
} from "@/src/lib/attendance-templates";

/**
 * The subject and body templates of the email that sends a month's sick notes to the accountant.
 * Client-safe, like `attendance-templates.ts`: the settings form renders its live example with
 * the same code the send uses. Braces, not angle brackets, for the same reason.
 *
 * - `{year}`, `{months}`: the month the notes belong to (`{months}` is one month name here, but
 *   keeps the attendance template's word so one habit fits both emails)
 * - `{count}`: how many notes are attached
 * - `{list}`: one line per note, "Name: dates", so the accountant can tick them off
 */
export const SICK_NOTE_TEMPLATE_TOKENS = ["year", "months", "count", "list"] as const;

export type SickNoteAttachmentMode = "files" | "zip";

export type SickNoteTemplateInput = {
  year: number;
  month: number;
  language: AttendanceTemplateLanguage;
  count: number;
  /** "Name: dates" per note, already formatted. */
  lines: readonly string[];
};

const TOKEN_PATTERN = /\{([^{}]*)\}/g;

export function renderSickNoteTemplate(template: string, input: SickNoteTemplateInput) {
  const values: Record<(typeof SICK_NOTE_TEMPLATE_TOKENS)[number], string> = {
    year: String(input.year),
    months: attendanceMonthNames(input.year, [input.month], input.language),
    count: String(input.count),
    list: input.lines.map((line) => `- ${line}`).join("\n"),
  };
  return template.replace(TOKEN_PATTERN, (whole, token: string) =>
    token in values ? values[token as keyof typeof values] : whole,
  );
}

/** One line, like the attendance subject: a line break would let a template inject headers. */
export function renderSickNoteSubject(template: string, input: SickNoteTemplateInput) {
  return renderSickNoteTemplate(template, input)
    .replace(/[\r\n]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}
