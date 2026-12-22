"use client";

import { CalendarPlus, PencilLine, RotateCcw } from "lucide-react";
import type { Route } from "next";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type CSSProperties, type ReactNode } from "react";

import { notify } from "@/src/components/sheet/Toast";
import { Button } from "@/src/components/ui/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/src/components/ui/Popover";
import { TimeInput } from "@/src/components/ui/TimeInput";
import { formatDateLabel, formatWeekdayLabel } from "@/src/lib/formatting";
import { formatSlotTime } from "@/src/lib/work-schedules";
import type { AttendanceCell } from "@/src/server/attendance/attendance-month";
import {
  clearAttendanceDayAction,
  setAttendanceDayAction,
  type AttendanceDayResult,
} from "./actions";

/** The hours a day without any of its own starts from in the editor. */
const DEFAULT_START = 9 * 60;
const DEFAULT_END = 17 * 60;

export type RecordLeaveRequest = { memberId: string; name: string; date: string };

export type AttendanceDayCellProps = {
  cell: AttendanceCell;
  memberId: string;
  name: string;
  date: string;
  /** What the cell shows, as the table draws it. */
  children: ReactNode;
  /** The same in words, for the button's accessible name. */
  valueLabel: string;
  style?: CSSProperties;
  onRecordLeave: (request: RecordLeaveRequest) => void;
};

/** `"08:30"` → 510; anything else → null. */
export function parseTimeValue(value: string) {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/**
 * One day of one person in the attendance table. Clicking it opens an editor: the hours worked
 * that day (an admin's correction of the schedule), taking a correction back, and recording leave
 * for the day. A day a leave covers whole points to the leave page instead, where leave is changed.
 */
export function AttendanceDayCell({
  cell,
  memberId,
  name,
  date,
  children,
  valueLabel,
  style,
  onRecordLeave,
}: AttendanceDayCellProps) {
  const t = useTranslations("Attendance");
  const locale = useLocale();
  const [open, setOpen] = useState(false);

  if (cell.kind === "none") return <td className="px-3 py-1.5" style={style} />;

  const edited = (cell.kind === "work" || cell.kind === "halfLeave") && cell.edited === true;
  const dayLabel = `${formatDateLabel(date, locale, { style: "short" })} ${formatWeekdayLabel(date, locale)}`;
  const label = edited ? `${valueLabel} (${t("edit.corrected")})` : valueLabel;

  return (
    <td className="p-0 whitespace-nowrap" style={style}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          type="button"
          aria-label={t("edit.open", { name, date: dayLabel, value: label })}
          className="flex min-h-8 w-full items-center gap-1 px-3 py-1.5 text-left hover:bg-secondary/70"
        >
          {children}
          {edited ? (
            <PencilLine
              aria-hidden
              className="size-3 shrink-0 text-muted-foreground"
              data-testid="corrected-marker"
            />
          ) : null}
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80">
          {open ? (
            <DayEditor
              cell={cell}
              memberId={memberId}
              name={name}
              date={date}
              dayLabel={dayLabel}
              edited={edited}
              onClose={() => setOpen(false)}
              onRecordLeave={() => {
                setOpen(false);
                onRecordLeave({ memberId, name, date });
              }}
            />
          ) : null}
        </PopoverContent>
      </Popover>
    </td>
  );
}

function DayEditor({
  cell,
  memberId,
  name,
  date,
  dayLabel,
  edited,
  onClose,
  onRecordLeave,
}: {
  cell: AttendanceCell;
  memberId: string;
  name: string;
  date: string;
  dayLabel: string;
  edited: boolean;
  onClose: () => void;
  onRecordLeave: () => void;
}) {
  const t = useTranslations("Attendance");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const startId = useId();
  const endId = useId();
  const errorId = useId();

  const worked = cell.kind === "work" || cell.kind === "halfLeave" ? cell : null;
  const initialStart = formatSlotTime(worked?.start ?? DEFAULT_START);
  const initialEnd = formatSlotTime(worked?.end ?? DEFAULT_END);
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);
  const [error, setError] = useState<string | null>(null);

  const title = (
    <p className="font-ui text-sm font-semibold text-foreground">
      {name} · {dayLabel}
    </p>
  );

  if (cell.kind === "leave" || cell.kind === "twoHalves") {
    return (
      <div className="grid gap-3">
        {title}
        <p className="text-sm text-muted-foreground">{t("edit.onLeave")}</p>
        <Button asChild variant="soft" size="sm">
          <a href={`/admin/leave?month=${date.slice(0, 7)}&member=${memberId}&hr=all` as Route}>
            {t("edit.openLeave")}
          </a>
        </Button>
      </div>
    );
  }

  const finish = (result: AttendanceDayResult, success: string) => {
    if (result.status === "success") {
      notify("success", success);
      onClose();
      router.refresh();
      return;
    }
    const message = {
      invalidTime: "edit.errors.invalidTime",
      notEmployed: "edit.errors.notEmployed",
      onLeave: "edit.errors.onLeave",
      leaveHalf: "edit.errors.leaveHalf",
      notFound: "edit.errors.notFound",
      error: "edit.errors.failed",
    } as const;
    setError(t(message[result.status]));
    if (result.status === "onLeave" || result.status === "notFound") router.refresh();
  };

  const save = () => {
    const startMinute = parseTimeValue(start);
    const endMinute = parseTimeValue(end);
    if (startMinute === null || endMinute === null || endMinute <= startMinute) {
      setError(t("edit.errors.invalidTime"));
      return;
    }
    // Unchanged hours of a day that has some need no write; a day without hours (a weekend, a
    // holiday, a free day) starts from 09:00–17:00, and saving that is a real correction.
    if (worked && start === initialStart && end === initialEnd) {
      onClose();
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await setAttendanceDayAction({
        memberId,
        date,
        start: startMinute,
        end: endMinute,
      });
      finish(result, t("edit.saved", { name, date: dayLabel }));
    });
  };

  const reset = () => {
    setError(null);
    startTransition(async () => {
      const result = await clearAttendanceDayAction({ memberId, date });
      finish(result, t("edit.reset", { name, date: dayLabel }));
    });
  };

  return (
    <form
      className="grid gap-3"
      aria-label={t("edit.formLabel", { name, date: dayLabel })}
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      {title}
      <p className="text-xs text-muted-foreground">
        {cell.kind === "halfLeave" ? t("edit.halfDayHint") : t("edit.hint")}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <label htmlFor={startId} className="text-xs font-medium text-muted-foreground">
            {t("edit.start")}
          </label>
          <TimeInput
            id={startId}
            value={start}
            onChange={(event) => setStart(event.target.value)}
            invalid={Boolean(error)}
            aria-describedby={error ? errorId : undefined}
            required
          />
        </div>
        <div className="grid gap-1.5">
          <label htmlFor={endId} className="text-xs font-medium text-muted-foreground">
            {t("edit.end")}
          </label>
          <TimeInput
            id={endId}
            value={end}
            onChange={(event) => setEnd(event.target.value)}
            invalid={Boolean(error)}
            aria-describedby={error ? errorId : undefined}
            required
          />
        </div>
      </div>
      {error ? (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" loading={pending}>
          {t("edit.save")}
        </Button>
        {edited ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon={RotateCcw}
            disabled={pending}
            onClick={reset}
          >
            {t("edit.resetButton")}
          </Button>
        ) : null}
      </div>
      <div className="border-t border-border pt-3">
        <Button
          type="button"
          variant="soft"
          size="sm"
          icon={CalendarPlus}
          disabled={pending}
          onClick={onRecordLeave}
        >
          {t("edit.recordLeave")}
        </Button>
      </div>
    </form>
  );
}
