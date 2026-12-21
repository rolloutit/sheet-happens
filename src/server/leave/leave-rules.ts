import { isDateValue } from "@/src/lib/date-values";
import {
  countLeaveWorkdays,
  LEAVE_NOTE_MAX_LENGTH,
  leaveRangesOverlap,
  type LeaveRange,
} from "@/src/lib/leave-days";
import type { SchedulePeriod } from "@/src/lib/work-schedules";

export { LEAVE_NOTE_MAX_LENGTH };

export const LEAVE_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const LEAVE_MAX_SPAN_DAYS = 366;

export type LeaveErrorCode =
  | "INVALID_RANGE"
  | "HALF_DAY_RANGE"
  | "NO_WORKDAYS"
  | "BEFORE_YESTERDAY"
  | "BEFORE_PREVIOUS_MONTH"
  | "SICK_NOTE_REQUIRED"
  | "TOO_LONG"
  | "OVERLAP"
  | "TIME_ENTRIES_ON_DAYS"
  | "EMPLOYEE_REQUIRED"
  | "NOT_FOUND"
  | "ATTACHMENT_SICK_ONLY"
  | "ATTACHMENT_REQUIRED"
  | "ATTACHMENT_TOO_LARGE"
  | "ATTACHMENT_TYPE"
  | "SICK_NOTE_ATTACHED"
  | "OUTSIDE_EMPLOYMENT"
  | "OVER_ALLOWANCE"
  | "OVER_ALLOWANCE_CONFIRM"
  | "CANCEL_TOO_LATE";

/** How far a leave goes past a year's allowance, in half days. */
export type AllowanceOverage = { year: number; halfDays: number };

export class LeaveError extends Error {
  readonly code: LeaveErrorCode;
  /** For the allowance codes: every year the leave goes over, and by how much. */
  readonly overages: AllowanceOverage[];

  constructor(message: string, code: LeaveErrorCode, overages: AllowanceOverage[] = []) {
    super(message);
    this.name = "LeaveError";
    this.code = code;
    this.overages = overages;
  }
}

/** The first year whose allowance is enforced; earlier years are never checked. */
export const ALLOWANCE_FIRST_YEAR = 2027;

export type AllowanceCheck =
  | { kind: "ok" }
  | { kind: "over"; halfDays: number }
  | { kind: "unset" }
  | { kind: "unverifiable" };

/**
 * Whether a vacation fits one year's allowance. All figures are half days. Without the year's
 * holidays the counts are an upper bound (every holiday counted as a workday): if even that fits,
 * the leave fits, and only otherwise is the year reported as unverifiable.
 */
export function checkAllowance(input: {
  allowanceHalfDays: number | null;
  bookedHalfDays: number;
  requestedHalfDays: number;
  holidaysKnown: boolean;
}): AllowanceCheck {
  if (input.requestedHalfDays <= 0) return { kind: "ok" };
  if (input.allowanceHalfDays === null) return { kind: "unset" };

  const total = input.bookedHalfDays + input.requestedHalfDays;
  if (total <= input.allowanceHalfDays) return { kind: "ok" };
  if (!input.holidaysKnown) return { kind: "unverifiable" };
  return { kind: "over", halfDays: total - input.allowanceHalfDays };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The checks that need no data: real dates, in order, a half day on a single date, not before the
 * earliest allowed day, at most a year long. Callers run this before anything that scales with the
 * range, such as fetching that range's holidays, so an absurd range costs nothing.
 *
 * `earliestStartDate` is the employee's yesterday; an admin edit passes `null`
 * because correcting a past leave is exactly what the admin is for.
 */
export function assertLeaveRangeShape(
  input: LeaveRange & { earliestStartDate: string | null; type?: "VACATION" | "SICK" },
) {
  if (!isDateValue(input.startDate) || !isDateValue(input.endDate)) {
    throw new LeaveError("Choose valid dates.", "INVALID_RANGE");
  }

  if (input.endDate < input.startDate) {
    throw new LeaveError("The leave must end on or after its first day.", "INVALID_RANGE");
  }

  if (input.dayPart !== "FULL" && input.startDate !== input.endDate) {
    throw new LeaveError("A half day can only be a single date.", "HALF_DAY_RANGE");
  }

  if (input.earliestStartDate && input.startDate < input.earliestStartDate) {
    throw input.type === "SICK"
      ? new LeaveError(
          "Sick leave can only be recorded from the first day of last month on.",
          "BEFORE_PREVIOUS_MONTH",
        )
      : new LeaveError("Leave can only be recorded from yesterday on.", "BEFORE_YESTERDAY");
  }

  const spanDays =
    (Date.parse(`${input.endDate}T00:00:00.000Z`) -
      Date.parse(`${input.startDate}T00:00:00.000Z`)) /
      DAY_MS +
    1;
  if (spanDays > LEAVE_MAX_SPAN_DAYS) {
    throw new LeaveError("A single leave cannot be longer than a year.", "TOO_LONG");
  }
}

/**
 * Every rule a leave has to satisfy before it is stored, for a new leave and an admin edit alike.
 * `existing` is the member's other live leaves, so an edit must leave itself out.
 */
export function validateLeaveInput(
  input: LeaveRange & {
    type?: "VACATION" | "SICK";
    holidayDates: Iterable<string>;
    earliestStartDate: string | null;
    existing: readonly LeaveRange[];
    schedule: readonly SchedulePeriod[];
  },
) {
  assertLeaveRangeShape(input);

  const count = countLeaveWorkdays(input);
  if (count.outsideEmploymentDays > 0) {
    throw new LeaveError(
      "Some of these days are outside the employment period.",
      "OUTSIDE_EMPLOYMENT",
    );
  }
  if (count.workdays === 0) {
    throw new LeaveError("The selected days contain no workday.", "NO_WORKDAYS");
  }

  if (input.existing.some((other) => leaveRangesOverlap(input, other))) {
    throw new LeaveError("This overlaps a leave you already recorded.", "OVERLAP");
  }

  return count;
}

/**
 * An employee's sick leave that is already over must come with its sick note: in Hungary the
 * doctor issues it when the illness ends, so by then it exists. A sick leave still running today
 * or later records without one, and the reminders ask for it afterwards. Admins are never held to
 * this, since they may be recording what an employee told them by phone.
 */
export function sickNoteRequired(input: {
  type: "VACATION" | "SICK";
  endDate: string;
  today: string;
  actorIsAdmin: boolean;
}) {
  return input.type === "SICK" && !input.actorIsAdmin && input.endDate < input.today;
}

export type LeaveAttachmentInput = {
  bytes: Buffer;
  originalFilename: string;
  contentType: string;
  byteSize: number;
};

const attachmentKinds = [
  {
    contentType: "application/pdf",
    extensions: [".pdf"],
    signature: [0x25, 0x50, 0x44, 0x46, 0x2d],
  },
  { contentType: "image/png", extensions: [".png"], signature: [0x89, 0x50, 0x4e, 0x47] },
  { contentType: "image/jpeg", extensions: [".jpg", ".jpeg"], signature: [0xff, 0xd8, 0xff] },
] as const;

/**
 * A sick note is a PDF or a phone photo. The declared type, the extension and the file's own
 * signature all have to agree, so a renamed file is refused. Returns the content type to store.
 */
export function validateLeaveAttachment(file: LeaveAttachmentInput) {
  if (file.byteSize <= 0) {
    throw new LeaveError("Choose a file to upload.", "ATTACHMENT_REQUIRED");
  }

  if (file.byteSize > LEAVE_ATTACHMENT_MAX_BYTES) {
    throw new LeaveError("The file is larger than 10 MB.", "ATTACHMENT_TOO_LARGE");
  }

  const filename = file.originalFilename.toLowerCase();
  const kind = attachmentKinds.find(
    (candidate) =>
      candidate.contentType === file.contentType &&
      candidate.extensions.some((extension) => filename.endsWith(extension)) &&
      file.bytes.subarray(0, candidate.signature.length).equals(Buffer.from(candidate.signature)),
  );

  if (!kind) {
    throw new LeaveError("Upload a PDF, JPG or PNG file.", "ATTACHMENT_TYPE");
  }

  return kind.contentType;
}
