# Leave Allowance, Work Schedules and the Attendance Record

Status: implemented (design agreed 2026-12-21). Builds on the leave module described
in `docs/domain-model.md` § Leave; read that first.

## Why

HR keeps the statutory working-time record ("Munkaidő nyilvántartás") by hand in a Google Drive
spreadsheet, one sheet per month, three columns per employee (start, end, hours), and mails it to the
accountant. It drifts from reality: in the 2027 file Kolos (20 h/week) shows 160 h a month, Tomi
(30 h/week) shows 4×8 h with one Friday deleted per month to land on 120 h, its holiday helper ranges
are `#REF!`, and a leave is a free-text "Szabadság" in a cell. Nothing checks that a vacation fits
the year's allowance, because the app has no allowance.

This feature adds four things:

1. **Work schedules**: each employee's contracted weekly pattern (40, 32, 30 or 20 h), effective-dated.
   The schedule is also the employment period.
2. **Leave allowance**: a yearly number of vacation days per employee, enforced when leave is
   recorded.
3. **The attendance record**: the monthly sheet, generated from schedules, holidays and leave,
   previewed in the app and downloaded as xlsx.
4. **Sending it to the accountant**: a manual, audited email with the xlsx attached, from
   admin-editable templates.

Names: the screen and domain are **attendance** (`/admin/attendance`, `src/server/attendance`), never
"timesheet". `timesheets` already means the contractors' monthly revisions.

## Decisions at a glance

| Topic                | Decision                                                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Who                  | Employees only (`EMPLOYEE` profile), admins included when they are employees. The HR colleague is an admin; no new role.                                                                                     |
| Default schedule     | 09:00–17:00, 8 h, Monday–Friday.                                                                                                                                                                             |
| Part-time            | Admin picks one preset: 32 h (Mon–Thu 9–17, Friday off), 30 h (Mon–Wed 9–17, Thu 9–15, Friday off), 20 h (Mon–Fri 9–13). No free-form hours.                                                                 |
| Record shows         | The contracted schedule, not logged time entries.                                                                                                                                                            |
| Allowance            | One number per employee per year, in 0.5-day steps, plus a free note. No carry-over field, no pro-rata suggestion. Only vacation counts. Enforced from 2027.                                                 |
| Over the allowance   | An employee is refused. An admin may go over after an explicit confirmation.                                                                                                                                 |
| No allowance set     | Recording still allowed; orange warning toast that the allowance could not be checked.                                                                                                                       |
| Holidays unavailable | Recording still allowed; orange warning toast; admins get one email per year.                                                                                                                                |
| Past months          | No lock. The existing rule stays: an employee records from yesterday on, an admin any date. The preview shows what changed since the month was last acknowledged.                                            |
| Sick leave label     | "Betegszabadság".                                                                                                                                                                                            |
| xlsx library         | `exceljs` (new dependency, approved).                                                                                                                                                                        |
| Email                | Never automatic. To `accountant@example.com`, CC `office@rolloutit.net`, Reply-To the sending admin. Sending is blocked while a recipient is on `example.com`. Every send is audited and the sent file kept. |

## Conventions

- **Dates are inclusive** in everything this feature adds (`valid_to` is the last employed day),
  like leave's `start_date`/`end_date`. `member_profile_periods` is half-open (`validTo` is the first
  day of the next period, see `profile-transition.ts`); this feature never reads it, so the two
  conventions never meet.
- **"Today"** is the member's own time zone for anything an employee does (the cancel cutoff, the
  recording window, as `getLeaveEarliestStartDate` does) and the company time zone
  (`notification_configuration.company_timezone`) for admin screens: the used/planned split on
  `/admin/leave`, the default employment start on invite, the attendance screen's current month.
- **Locking**: every write that reads a member's schedules, allowance or leave takes
  `lockMemberRow` (`src/server/time-tracking/leave-guard.ts`), the lock leave and time entries
  already share, and reads what it validates against **after** taking it.

## 1. Work schedules

### Presets

A schedule is one of four presets; the slots per weekday live in code (`src/lib/work-schedules.ts`,
client-safe), not in the database.

| Preset    | Mon  | Tue  | Wed  | Thu  | Fri  | h/week |
| --------- | ---- | ---- | ---- | ---- | ---- | ------ |
| `FULL_40` | 9–17 | 9–17 | 9–17 | 9–17 | 9–17 | 40     |
| `PART_32` | 9–17 | 9–17 | 9–17 | 9–17 | —    | 32     |
| `PART_30` | 9–17 | 9–17 | 9–17 | 9–15 | —    | 30     |
| `PART_20` | 9–13 | 9–13 | 9–13 | 9–13 | 9–13 | 20     |

A 9–17 day counts 8 hours, as in today's sheet (the break is inside working time). Saturdays and
Sundays are never scheduled. Storing a preset rather than a minute matrix keeps every consumer on
four known shapes; a fifth pattern is a code change and an enum value, deliberately.

Half day: the first or second half of that day's slot, so `MORNING` leave on a 9–17 day leaves
13–17 worked, on Tomi's Thursday (9–15) it leaves 12–15, on a 9–13 day it leaves 11–13.

### The schedule is the employment record

`employment_schedules` rows are inclusive periods (`valid_from`, optional `valid_to`) per member,
never overlapping, at most one open-ended. It is the **only** source of "employed on this day";
`member_profile_periods` is not consulted (its periods start at the invitation date, and future-dated
profile transitions are never applied by any job). A day with no covering row is a day the person is
not employed:

- the attendance record leaves that column empty for the day;
- leave cannot be recorded on it (new error `OUTSIDE_EMPLOYMENT`; a leave that partly sticks out is
  refused as a whole, so nobody silently loses days);
- the allowance is unaffected (the admin enters the number by hand).

Schedules can only be created for members whose `current_profile` is `EMPLOYEE`. When an admin moves
someone to `CONTRACTOR`, the profile transition (`src/server/users/profile-transition.ts`) ends the
open schedule on the day before the new profile starts, in the same transaction.

### Operations

All admin-only, for anyone, each under the member lock and audited:

| Operation          | Effect                                                                                                                                                   | Audit                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| Start              | Inserts the first or a new period after a gap                                                                                                            | `employment_schedule.created` |
| Change from a date | Ends the open period the day before, opens a new one with the new preset. If the date equals the open period's `valid_from`, updates it in place instead | `employment_schedule.changed` |
| Correct            | Edits a period's dates and/or preset in place (fixing a backfill, a typo)                                                                                | `employment_schedule.updated` |
| End                | Sets `valid_to` on the open period (leaving)                                                                                                             | `employment_schedule.ended`   |
| Delete             | Removes a period entered by mistake                                                                                                                      | `employment_schedule.deleted` |

Any operation that would leave a live leave day outside employment is refused, listing the leaves to
fix first. An operation that changes past days (a backdated preset change, a corrected start date) is
allowed, with a warning in the drawer: it re-counts existing leave (e.g. `PART_32` → `FULL_40` adds
Fridays, so remaining can drop or go negative) and changes already-sent months, which then show the
change marker of §5.

### Where it is edited

- Member edit drawer (`app/admin/people/MemberEditDrawer.tsx`): a "Munkaviszony" section with the
  periods, the operations above, and the allowance per year (§3).
- Invite form (`InviteMemberForm.tsx`), only when the profile is `EMPLOYEE`: employment start
  (default today, company time zone), preset (default 40 h) and the allowance for **the start date's
  year** (optional). The member row exists from the invitation on, so both are stored against it.
  Re-inviting an `INVITED` or `INACTIVE` member (`canInviteExistingMember`) leaves existing periods
  alone and only starts a new one when the given start is after the last period's end; otherwise the
  admin edits periods in the drawer.
- Employees see their own schedule read-only on `/leave`.

### Backfill

The migration gives every member whose `current_profile` is `EMPLOYEE` one `FULL_40` period from the
**earlier** of their `EMPLOYEE` profile period's `valid_from` and their earliest live leave,
open-ended, with `needs_review = true` and no creator (`created_by_member_id` is nullable for exactly
this). Any save of the period clears the flag. `/admin/attendance` lists employees with an unreviewed
period, and admins correct start dates and set Tomi to `PART_30`, Kolos to `PART_20` before the first
export.

### What schedules do not change

The `/time` capacity bar (still `DAILY_SOFT_WARNING_MINUTES`), timesheets and reports ignore
schedules. One exception, see §2: the weekly-lock reminder and digest stop counting unscheduled
weekdays as missing.

## 2. Workday counting

Today `countLeaveWorkdays` (`src/lib/leave-days.ts`) counts Monday–Friday minus holidays. It becomes
"scheduled days minus holidays": a day counts only if the member's schedule for that date has a slot.
For full-time employees the result is identical. For Tomi a Friday leave counts 0 days and a
Friday-only leave is refused with `NO_WORKDAYS`, as a weekend-only leave is today. A half day is still
0.5, whatever its hours.

Every caller has to pass schedules, not only the form:

- the write path (`recordLeave`, `updateLeaveForAdmin`);
- `toLeaveItem`, used by `listLeaveCalendar`, `listOwnLeave` and `listLeaveForAdmin`, and the
  `ownSummary` count;
- the employee form and the admin form (which needs the **selected** member's periods); both receive
  the periods covering this year and next, the same span the pages already load holidays for;
- `src/server/notifications/week-status.ts`, which counts Mon–Fri for the weekly-lock reminder and
  digest: it counts the member's scheduled days instead, so a Friday off is not a "missing" day.

### Holiday coverage

`getPublicHolidaysInRange` keeps its signature and its six callers stay untouched. A new
`getHolidayCoverage(start, end)` in `src/server/leave/holidays.ts` returns
`{ holidays, missingYears }`, where `missingYears` is every year in range that is not cached:
never fetched, outside the ±5-year on-demand window, or in failure backoff. Once a year is cached it
never becomes missing again (a failed refresh keeps the rows). The allowance check and the attendance
record use the new function.

## 3. Leave allowance

### Model

`leave_allowances(member_id, year, half_days int, note, created/updated by and at)`, unique on
`(member_id, year)`, `half_days >= 0`. Stored as half days so no `Decimal` crosses into client
components; the UI shows and accepts days in 0.5 steps. The note's placeholder is
"pl. 20 nap alap + 3 nap életkor után + 2 nap gyermek után" (EN: "e.g. 20 base + 3 for age + 2 for
children"). No row means "not set", which is different from 0.

### What counts

- Only `VACATION`. Sick leave never touches the allowance.
- Days are the workdays of §2, split by calendar year: a leave from 28 Dec to 3 Jan charges each
  year with its own dates.
- Every live leave in the year counts, past and future. Display splits it into **used** (dates up to
  today), **planned** (after today) and **remaining** = allowance − used − planned.
- Lowering an allowance below what is booked is allowed; remaining goes negative and shows red.
  Nothing is deleted.
- Years before 2027 are never checked and show no allowance.

### Enforcement

Inside the leave write's transaction, after the member lock, for **every year the new dates touch**:
the year's holidays (whole year, from `getHolidayCoverage`), the member's periods, the allowance and
the other live vacation, all read after the lock. A pure function in `leave-rules.ts`,
`checkAllowance({ allowanceHalfDays, bookedHalfDays, requestedHalfDays, missingYear })`, returns
`ok | over(byHalfDays) | unset | unverifiable`.

| Situation                         | Employee                                                                                                                  | Admin                                                                                                                                                                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Fits                              | Saved                                                                                                                     | Saved                                                                                                                                                                                                                                                  |
| Over the allowance                | Refused (`OVER_ALLOWANCE`, says by how much)                                                                              | Confirmation "Ez X nappal túllépi Y keretét. Mégis rögzíted?"; the action then carries `confirmedOverage` (half days per year). Saved if the real overage is not larger than confirmed, otherwise asks again. Audit records `overAllowanceBy` per year |
| No allowance for the year         | Saved, orange toast "Nincs megadva szabadságkeret erre az évre, ezért nem tudtuk ellenőrizni."                            | Same                                                                                                                                                                                                                                                   |
| Holidays for the year unavailable | Saved, orange toast "Az ünnepnaptár erre az évre nem érhető el, ezért nem tudtuk ellenőrizni a keretet."; admins notified | Same                                                                                                                                                                                                                                                   |

- Unverifiable is only reported when it matters: if the leave fits even when every holiday is
  counted as a workday (an upper bound), the result is `ok` with no warning.
- The action result carries a `warnings` array; the client shows each with `notify("warning", …)`
  (`src/components/sheet/Toast/Toast.tsx`). `confirmedOverage` from a non-admin is ignored on the
  server, not only hidden in the UI.
- The holidays-unavailable email is a new admin-recipient notification
  `LEAVE_HOLIDAYS_UNAVAILABLE`. The leave audit row carries `allowanceUnchecked: "holidays"` and the
  year; the dispatcher maps that to all active admins, deduplicated per year (a delivery for that
  year already exists → skip). Unlike the existing leave notifications it is not addressed to the
  row's `memberId`. Workdays are counted on read, so once holidays arrive every balance corrects
  itself.

### Where it shows

- `/leave` (employee): this year's allowance, used, planned, remaining; next year's too once a leave
  or an allowance exists for it. The form's live count adds "utána X nap marad".
- `/admin/leave`: a per-employee table for the selected year (allowance, used, planned, remaining),
  with "not set" and negative rows highlighted, linking to the member drawer.
- Member edit drawer: allowance per year, editable, with note.
- Colleagues never see anyone's allowance. MCP does not expose leave, and this adds nothing to it.

## 4. Editing, deleting, cancelling leave

Today an employee only records (and adds a sick note); editing and deleting are admin-only. Changes:

| Action          | Employee                                                                                                                             | Admin                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------- |
| Record          | From yesterday on; allowance enforced                                                                                                | Any date; may go over with confirmation |
| Edit            | No                                                                                                                                   | Any date; every rule re-runs            |
| Cancel (delete) | **New:** own leave whose first day is yesterday or later, any type (the same window as recording, so a mistake can always be undone) | Any leave                               |

Rules shared by edit and delete:

- **Edit re-validates everything** after the lock: shape, scheduled workdays, employment period,
  overlap, the time-entry guard, and the allowance of every year the old or new dates touch. Today
  `updateLeaveForAdmin` reads the other leaves before locking and fetches holidays only for the new
  range; both move after the lock and cover the whole affected years. The leave being edited is
  excluded from "booked", so shortening or moving a leave never fails for lack of days. A type change
  counts: vacation → sick frees days, sick → vacation charges them.
- **Delete** stays a soft delete; the days return to the allowance at once.
- **HR tick**: a change to dates, day part or type clears `hr_processed_at` (audit `leave.hr_reset`),
  so the leave reappears as "to register" for HR. Changing only the note keeps it. A cancelled leave
  that had been ticked is listed on `/admin/leave` as "cancelled after registration" until an admin
  dismisses it (`leaves.hr_cancellation_dismissed_at`), so HR can undo it in their own records.
- **Notifications**: `LEAVE_RECORDED_BY_ADMIN` covers only creation. A new type
  `LEAVE_CHANGED_BY_ADMIN` (email and in-app) tells the employee when an admin edited or deleted their
  leave. Two dispatcher prerequisites: the `leave.updated` audit row gains `memberId` in `before`
  and `after` (today only `leave.created` and `leave.deleted` carry it, and the dispatcher skips rows
  without one), and the "actor is the employee, skip" check, hard-coded to `LEAVE_RECORDED_BY_ADMIN`
  today, applies to the new type too, so an employee's own cancellation notifies nobody.
- **Calendar and Slack**: the OoO sync (`src/server/leave-sync`) publishes from the
  `leave.created`, `.updated` and `.deleted` audit rows, so every create, edit and delete here keeps
  writing exactly those rows, with `targetType: "leave"` and the leave's id. The one change on its
  side: the Slack post's working-day count follows the member's work schedule, falling back to
  Monday to Friday when there is none. Calendar event times stay as they were.
- **Attendance**: a change in an already sent or acknowledged month shows up in the change marker
  (§5). Nothing is locked.

## 5. The attendance record

### One cell, one rule

A pure function `buildAttendanceMonth({ year, month, members, schedules, holidays, leaves, overrides })` in
`src/server/attendance/attendance-month.ts` returns a **canonical** model: per member and date a cell
kind (`none`, `weekend`, `holiday`, `off`, `work`, `leave`, `halfLeave`, `twoHalves`) with times in
minutes, hours, and leave types. Labels and formatting are applied afterwards by the renderers, so the
snapshot diff of §5 does not light up when a translation or the employer name changes. For each
member column and date, the first matching rule wins:

1. Not employed that day (no schedule period): empty.
   1a. An admin's correction of that day (see "Corrections" below), unless a full-day leave or a
   morning and an afternoon leave take it: the corrected start, end and hours, marked `edited`. On
   a half-leave day it is the worked half (rule 8 with the corrected times), and it is dropped when
   it runs into the half on leave. It applies on a weekend, a holiday or a free day too — that is
   how work on such a day gets into the record. Leave only takes the days the schedule works, so
   a weekend or a holiday inside a vacation can carry a correction.
2. Saturday or Sunday: empty, grey row.
3. Public holiday: empty, red fill (`#DE3C2B`, as today), legend "Munkaszüneti nap".
4. Schedule has no slot (Tomi's Friday): empty.
5. Full-day vacation: label "Szabadság", 0 h.
6. Full-day sick leave: label "Betegszabadság", 0 h.
7. A morning **and** an afternoon leave on the same day (allowed by `leaveRangesOverlap`, possibly
   one vacation and one sick): 0 h, both half labels ("½ szabadság, ½ betegszabadság").
8. One half-day leave: the other half's start, end and hours, plus "½ szabadság" or
   "½ betegszabadság".
9. Otherwise: the schedule slot's start, end and hours.

Columns: every member with at least one employed day in the month, admins included, sorted by last
name then first name in Hungarian collation (`Intl.Collator("hu")`). The name is `lastName firstName`.

### Layout

Mirrors today's sheet so the accountant sees nothing new:

- Row 1: "MUNKAIDŐ NYILVÁNTARTÁS", "Foglalkoztató neve: {employerName}", "Munkavégzés helye:
  {workplace}".
- Header rows: year, then per member three columns "Kezd." / "Vége" / "óra" under the member's name.
- One row per date: date, weekday name, then the cells.
- "Dolgozó aláírása" row, then summary rows: **Összesen (óra)**, **Szabadság (nap)**,
  **Betegszabadság (nap)**.
- One sheet per month, named by month ("január"); several months give one workbook. A selection stays
  within one calendar year.
- File name `munkaido-nyilvantartas-2027-01.xlsx` for one month, `munkaido-nyilvantartas-2027.xlsx`
  for several.

Labels follow the payroll settings' language (default Hungarian); both locales live in
`messages/*.json` under `Attendance.xlsx`. The preview uses the same language, so it looks like the
file.

### Writing the xlsx

`src/server/attendance/attendance-xlsx.ts`, server-only, with `exceljs`:

- times as numbers (`minutes / 1440`) with `numFmt: "hh:mm"`, never JS `Date` values, which exceljs
  shifts by the UTC offset;
- hours as numbers; the hour total as `{ formula: "SUM(…)", result }` so previews that do not
  recalculate (Gmail, Quick Look) still show the number; the leave day totals as plain values (half
  days cannot be counted with a formula);
- any text cell that starts with `=`, `+`, `-` or `@` (a name, the employer field) is written as a
  string, never a formula.

The download is a route handler `app/api/admin/attendance/route.ts` (`GET ?year=2027&months=1,2`,
admin-only, `runtime = "nodejs"`, `Content-Disposition: attachment`); `exceljs` is added to
`serverExternalPackages` in `next.config` if the bundler chokes on it. A download is audited
(`attendance.downloaded`) but does **not** acknowledge the month, since it is a GET.

### Screen

`/admin/attendance`: year and month picker (multi-select within the year), the preview as an HTML
table per month (sticky first column, horizontal scroll), member names linking to their drawer,
"Letöltés (xlsx)" and "Küldés a könyvelőnek". Above it: employees with an unreviewed backfilled
schedule, employees without an allowance for the year, and a warning when a selected year's holidays
are unavailable (the record would mark no holidays, so download and send are disabled until they are).

### What changed since you last looked

`attendance_month_snapshots(year, month, payload jsonb, payload_hash, acknowledged_at,
acknowledged_by)`, one row per month, holding the canonical model. Opening a month compares the
current model with the stored one and, when they differ, shows a banner listing the differences
("Szabó Kitti · márc. 12.: 9–17 → Szabadság"). The snapshot moves forward only on an explicit
"Láttam" click (a POST action) or a successful send, so a refresh or a download does not swallow the
banner. Separately the screen shows when each month was last sent and whether it changed since.

### Corrections

The preview is editable, in the shape this section once recommended for "if a real need remains":
**time-only, audited, leave always wins.** Clicking a cell opens a small editor.

- **What is stored**: `attendance_day_overrides(member_id, date, start_minute, end_minute, created_by,
updated_by)`, unique per member and day, `0 ≤ start < end ≤ 1440` checked in the database. It is
  the hours worked that day; it never says "off" or "absent", so the leave list and the allowance stay
  the truth about absences.
- **Precedence**: a full-day leave (or a morning and an afternoon leave) beats a correction, so leave
  recorded later is never hidden; the correction row stays and reappears if the leave is deleted. On
  a half-leave day the correction is the worked half and must stay out of the half on leave (the
  first half of the slot for a morning, the second for an afternoon): one that runs into it, such as
  a full-day correction followed by a half-day leave, gives way to the schedule's other half until
  it is corrected again. Leave only takes the days the schedule works, so a weekend or a holiday
  inside a vacation stays correctable. Not employed beats everything. `correctionConflict` in
  `attendance-month.ts` is the one rule the record and the write path share.
- **Write path**: `src/server/attendance/attendance-overrides.ts`, under the member row lock. Refused
  for a day the person is not employed, a working day a leave takes whole, and hours that run into
  the half on leave. Every change is audited
  (`attendance.day_corrected` with before and after, `attendance.day_correction_removed`). "Back to
  the schedule" deletes the row.
- **Record and hash**: a corrected cell carries `edited: true`; uncorrected cells serialize as before,
  so snapshots taken before corrections existed keep their hash. A correction changes the hash like
  any other change, so it shows in the "changed since you last looked" banner and blocks a stale send.
- **Leave from the table**: the editor's "Record leave for this day…" opens the admin leave form with
  the person and day filled in and saves through `createLeaveForAdmin`, so allowance checks, the
  calendar sync and sick-note collection apply exactly as on `/admin/leave`. A cell a leave already
  covers whole links to `/admin/leave` filtered to that person and month instead of editing.
- **Not handled**: a schedule change does not touch existing corrections (they are dated facts, not
  patterns); two admins editing the same cell is last-write-wins, with both writes in the audit log.

### Logged hours beside the record

Under the "Hours" total the screen shows each person's logged timesheet hours for the month (every
live `TimeEntry`, declared months included) with utilization against the record's hours, which
already exclude leave, holidays and free days; hovering or clicking opens the per-project breakdown.
It is loaded beside the record (`attendance-logged.ts`), never into it, so it does not reach the
xlsx, the snapshot hash or the banner.

## 6. Sending to the accountant

### Settings

`payroll_settings`, a singleton (`id = 'system'`, same pattern as `notification_configuration`),
edited by admins on `/settings` in a new "Könyvelő" section:

| Field                                     | Default                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------- |
| `employer_name`                           | `Runios IT Kft.`                                                          |
| `workplace`                               | `Remote / Székesfehérvár`                                                 |
| `accountant_emails` (text[], lower-cased) | `accountant@example.com`                                                  |
| `cc_emails` (text[], lower-cased)         | `office@rolloutit.net`                                                    |
| `language` (`hu`/`en`)                    | `hu`                                                                      |
| `subject_template`                        | `Munkaidőnapló {year} {months}`                                           |
| `body_template`                           | `Sziasztok!\n\nKüldöm a munkaidő nyilvántartást.\n\nÜdv,\nRollout Office` |

Its own table because `notification_configuration` belongs to the dispatcher, which reads it on every
run; employer and accountant data would be foreign there. Defaults live in code as well, so a missing
row behaves like the defaults. Every address is validated as an email on save.

### Template variables

Two, in braces (angle brackets would vanish as HTML tags in an HTML email):

- `{year}`: `2027`.
- `{months}`: the selected months, lowercase, space-separated, in the settings' language.

| Template                        | Months | Result                                    |
| ------------------------------- | ------ | ----------------------------------------- |
| `Munkaidőnapló {year} {months}` | 1      | Munkaidőnapló 2027 január                 |
| `Munkaidőnapló {year} {months}` | 1–3    | Munkaidőnapló 2027 január február március |
| `Timesheet {year} {months}`     | 1      | Timesheet 2027 january                    |

Saving refuses any other `{…}` token; the settings form shows the rendered subject for the current
month as a live example. CR and LF are stripped from the rendered subject. The body is plain text; the
HTML part is the same text escaped, with line breaks.

### Send flow

1. Admin clicks "Küldés a könyvelőnek" for the selected months.
2. A dialog shows To and CC **read-only** (from the settings; changing them is a settings edit, so
   health data cannot be sent to an ad-hoc address), the subject and body rendered and editable for
   this send only, and the attachment name. Disabled, with a link to the settings, while any
   recipient's domain is `example.com`, while the year's holidays are unavailable, or while the mail
   delivery mode is not `smtp` (outside production the e2e `file` mode is allowed, so tests can send).
3. The request carries a client-generated idempotency key and the hash of the model the admin is
   looking at. The server rebuilds the model and refuses with "a hónap közben változott" if the hash
   differs, so nothing unreviewed is sent.
4. In one transaction: insert `attendance_exports` (`status = PENDING`, unique `idempotency_key`; a
   duplicate key returns the existing export instead of sending again) and the stored workbook as a
   `documents` row of new type `ATTENDANCE_EXPORT`.
5. Send, with nodemailer connection and socket timeouts (this runs inside a server action).
6. Mark the export `SENT` with the returned `messageId`, or `FAILED` with the error; write
   `attendance_export.sent` or `.send_failed`. The file is kept either way: a timeout can still have
   delivered, and the record shows what was attempted. On `SENT` the month snapshots move forward.

As built: the hash in step 3 is one SHA-256 over the selected months' own hashes, in month order
(`combinedAttendanceHash`). Only a mail error marks an export `FAILED`; once the server accepted the
email, a later database error is not caught, so a delivered email is never recorded as failed. After
a `FAILED` result the dialog draws a new idempotency key, so trying again is a new attempt; after a
dropped connection it keeps the key, so trying again cannot send twice. A repeated key returns the
earlier attempt with its real status: a failed one reads as failed, an unfinished one as "not
finished, check the log" (the key is kept), and only a sent one as "already sent".

Every attempt that reaches the mailer is audited before the mail goes out:
`attendance_export.send_started` is written in the same transaction as the `PENDING` row. So a
crash or database error after delivery still leaves the attempt in the audit log, and the send log
shows such a row as "outcome unknown" once it has been `PENDING` for ten minutes. Marking `SENT`
and its audit row is one transaction; moving the month snapshots forward is a separate, best-effort
step, so a failure there cannot undo the record of a delivered email. The settings section is
`/settings?section=payroll`; the send log on `/admin/attendance` links each stored workbook through
`GET /api/admin/attendance/exports/[exportId]` (admin only, audited, short-lived signed URL).

### Mailer changes

`EmailMessage` (`src/server/email/mailer.ts`) gains `to: string | string[]`, `cc?: string[]` and
`attachments?: { filename, contentType, content: Buffer }[]`, passed straight to nodemailer, and
`send` returns `{ messageId }`. The file and console mailers log attachment name, type and size,
never the bytes. The sender stays `AUTH_EMAIL_FROM`; Reply-To is the sending admin.

## 7. Data model

New file `prisma/attendance.prisma`, plus enum and relation additions (each new `Member` relation
named, as the schema does elsewhere):

- `EmploymentSchedule`: `id, member_id, preset WorkSchedulePreset, valid_from date, valid_to date?,
needs_review bool default false, created_by_member_id? (null for the backfill), updated_by_member_id?,
created_at, updated_at`; index `(member_id, valid_from)`; check `valid_to >= valid_from`; partial
  unique index on `(member_id) WHERE valid_to IS NULL` (raw SQL in the migration). Non-overlap is
  checked in code under the member lock.
- `LeaveAllowance`: `id, member_id, year int, half_days int, note?, created_by_member_id,
updated_by_member_id, created_at, updated_at`; unique `(member_id, year)`; check `half_days >= 0`.
- `Leave` gains `hr_cancellation_dismissed_at timestamptz?`.
- `PayrollSettings`: as §6.
- `AttendanceExport`: `id, year, months int[], recipients text[], cc text[], subject, status
(PENDING | SENT | FAILED), idempotency_key unique, model_hash, message_id?, error?,
document_id @unique, sent_by_member_id, created_at, finished_at?`; `Document` gets the back-relation.
- `AttendanceMonthSnapshot`: `year, month` (composite id), `payload jsonb, payload_hash,
acknowledged_at, acknowledged_by_member_id`.
- Enums: `WorkSchedulePreset { FULL_40, PART_32, PART_30, PART_20 }`; `AttendanceExportStatus`;
  `DocumentType += ATTENDANCE_EXPORT`; `NotificationType += LEAVE_CHANGED_BY_ADMIN,
LEAVE_HOLIDAYS_UNAVAILABLE`.
- `LeaveErrorCode += OVER_ALLOWANCE, OUTSIDE_EMPLOYMENT`.

Three migrations in the end: phase 1 (schedules with backfill, allowances, the leave column,
notification enum values), phase 2 (`attendance_month_snapshots` only) and phase 3 (settings,
exports, document type).

Retention: stored exports contain sick-leave days, so they follow the sick-note policy: private,
and admin-only. Anonymizing a member does not rewrite them (`docs/domain-model.md`).

## 8. Audit

| Action                                                                          | Target   | Payload                                                                                              |
| ------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------- |
| `employment_schedule.created` / `.changed` / `.updated` / `.ended` / `.deleted` | member   | preset, dates, before/after                                                                          |
| `leave_allowance.set`                                                           | member   | year, before, after, note                                                                            |
| `leave.created` / `.updated` / `.deleted` (existing)                            | leave    | `memberId` on all three; add `overAllowanceBy` per year, `allowanceUnchecked: "unset" \| "holidays"` |
| `leave.hr_reset`                                                                | leave    | which field changed                                                                                  |
| `attendance.downloaded`                                                         | year     | months                                                                                               |
| `attendance.acknowledged`                                                       | year     | month                                                                                                |
| `attendance_export.send_started`                                                | export   | recipients, cc, months, subject, document id; written before the mail goes out                       |
| `attendance_export.sent` / `.send_failed`                                       | export   | recipients, cc, months, subject, document id, message id / error                                     |
| `attendance_export.file_read`                                                   | export   | none: opening a stored workbook                                                                      |
| `payroll_settings.updated`                                                      | settings | changed fields                                                                                       |

Calendar-sync audit actions belong to the OoO sync design.

## 9. Authorization

- Schedules, allowances, attendance screen, download route, acknowledging, sending, payroll
  settings: admin only, checked in the server action or route, not only by hiding UI.
- Employees: read their own schedule and allowance, cancel their own leave from yesterday on.
- The download route and the stored export contain sick-leave days (health data): never served to
  non-admins, private like the sick notes, and sent only to the addresses in the settings.

## 10. i18n and notifications

- Every new string in `messages/hu.json` and `messages/en.json`: screens, dialogs, toasts, error
  states (the `leaveErrorState` mapping for the two new codes), xlsx labels, emails of both new
  notification types.
- New notification types added to `NOTIFICATION_RULE_TYPES` / `configurableNotificationTypes`,
  `content.ts`, and the admin rules in `app/settings/NotificationSettingsClient.tsx`.

## 11. Phases

Each phase is shippable alone; one branch per phase off `develop`.

1. **Schedules + allowance + edit/cancel rules**: migration and backfill, `work-schedules.ts`,
   counting change in every caller including `week-status.ts`, `getHolidayCoverage`, allowance check
   and warnings, admin over-allowance confirmation, employee cancel, HR tick reset, the two
   notification types, UI on `/leave`, `/admin/leave`, invite form and member drawer.
2. **Attendance record**: `buildAttendanceMonth`, preview screen, snapshots and change banner,
   `exceljs` writer, download route.
3. **Accountant email**: payroll settings, templates, mailer attachments/cc/messageId, send dialog,
   export log.

Before phase 1 ships: admins review the backfilled start dates and set Tomi and Kolos's presets, then
enter the 2027 allowances (nothing blocks without them, but every recording warns).

## 12. Code map

| Area                                    | Files                                                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Presets, slots, half-day split          | `src/lib/work-schedules.ts` (new, client-safe)                                                                      |
| Workday count                           | `src/lib/leave-days.ts`                                                                                             |
| Schedules domain                        | `src/server/attendance/schedules.ts` (new); `src/server/users/profile-transition.ts`, `invitations.ts`              |
| Allowance                               | `src/server/leave/allowance.ts` (new), `leave-rules.ts`, `leave.ts`                                                 |
| Holiday coverage                        | `src/server/leave/holidays.ts`                                                                                      |
| Weekly-lock counting                    | `src/server/notifications/week-status.ts`                                                                           |
| Attendance model, xlsx, snapshots, send | `src/server/attendance/*` (new)                                                                                     |
| Mailer                                  | `src/server/email/mailer.ts`                                                                                        |
| Notifications                           | `src/server/notifications/{dispatcher,content,configuration}.ts`, `app/settings/NotificationSettingsClient.tsx`     |
| Screens                                 | `app/leave`, `app/admin/leave`, `app/admin/people`, `app/admin/attendance` (new), `app/settings`                    |
| Download                                | `app/api/admin/attendance/route.ts` (new)                                                                           |
| Seeds                                   | `scripts/dev-seed*.mjs`, `e2e/seed.ts`                                                                              |
| Docs to update when built               | `docs/domain-model.md` § Leave (workdays, who may delete), `docs/database-schema.md`, `docs/manual-qa-test-plan.md` |

## 13. Testing

- Unit: preset slots and half-day splits; workday count per preset (Tomi's Friday, Kolos's half day,
  a holiday on a scheduled day); the allowance check matrix including year split, type change on
  edit, negative balance, unset, unverifiable and the upper-bound shortcut; confirmed vs real overage;
  employment-period refusals and backdated changes; `buildAttendanceMonth` rule order for every case
  of §5 including two halves; template rendering, token validation and CR/LF stripping in both
  languages; snapshot diff ignoring label changes.
- Domain tests against the DB: concurrent recordings under the member lock cannot overshoot; admin
  overage needs confirmation and is audited; HR tick reset and cancellation listing; backfill picks
  the earlier date; profile transition ends the schedule; a duplicate idempotency key sends once; a
  changed model hash refuses the send; `leave.updated` notifications reach the employee and an
  employee's own cancel does not.
- xlsx: reopen the generated buffer with `exceljs` and assert cells, number formats, fills, formula
  results and sheet names (no binary snapshots); formula-looking names stay strings.
- Mailer: attachments, cc and messageId through nodemailer; file outbox logs metadata only.
- Seeds: dev and e2e seeds create schedules (both presets the frozen week needs) and 2027 allowances,
  so seeded leave stays inside employment.
- e2e: admin sets a schedule and an allowance and confirms an overage; attendance preview shows the
  change banner; download returns an xlsx. The employee refusal is covered by domain tests rather than
  a third magic-link session, which the 5-per-15-minutes limit cannot afford. Aria baselines for
  `/admin/attendance` use the frozen week.
- Manual QA scenarios appended to `docs/manual-qa-test-plan.md` per phase.

## 14. Deliberately left out

- Free-form schedules, uneven (varying) weekly patterns, hour-based allowances.
- Carry-over days, automatic pro-rata, statutory allowance calculation.
- Logged time in the record itself (the screen shows it beside the record, see §5).
- Editing the record online beyond the time-only day corrections of §5.
- Automatic or scheduled sending.

## Payslip reconciliation

Status: implemented. The accountant's monthly payslip (bérjegyzék) holds the official paid-leave
figures, so the app aligns to it instead of the other way round.

- **Source.** The "Fizetett szabadság" block: `Összes` (total), `Eddig felhasznált` (used so far
  this year, through the payslip's month) and `Felhasználható` (available), in days, with a decimal
  comma allowed (values are converted to half days; anything else is refused). Plus the header
  ("2026. november") and the employee line `Name (tax id)`. Only the three numbers and the period
  are stored; the tax id, salary and address are never read out of the parser or logged.
  The search is a separate reader: since 2026-12-23 it stores the distinct words of each payslip, salary
  and address included, but not the tax id, TAJ number and bank account (`docs/universal-search.md`
  §6). Only the employee and admins can find a payslip by them.
- **Parsing is deterministic.** No network, no model. `extractPdfTextItems` (`unpdf`, page 1) gives
  text items with positions; `parsePayslipLeave` is pure and finds the labels by geometry, because
  the content stream is not in reading order. A value is the number on the label's baseline to its
  right; `Összes:` must be in the column of `Eddig felhasznált:` just above it, which keeps the other
  "Összes ..." labels and the "Fizetett szabadság:" row of another column out. Total − used must
  equal available.
- **Semantics (baseline plus what is recorded after).** Allowance = the statement's total. Used = the
  statement's used + vacation recorded on dates after the end of the statement's month. Available =
  allowance − used. Leave recorded on or before that month is not counted again; the payslip
  includes it whether or not it was recorded in the app. The latest month per (member, year) wins.
  Details and invariants: `docs/domain-model.md` § Leave.
- **When.** On every payslip upload, and from "Reconcile from the latest payslips" on `/admin/leave`,
  which runs the same logic for every employee's latest uploaded payslip. The bulk run is idempotent:
  a second run reports "matched" for everyone and writes nothing.
- **Guards.** The name on the PDF must match the member (case, accents and spacing ignored; display
  name or first + last in either order) and the PDF's month must equal the payslip's month.
  Otherwise the payslip is still uploaded and the admin is told why the balance was not touched.
- **What the admin sees.** The upload toast and the bulk result list say, per member, "matched" (the
  app already agreed), what changed (allowance set or changed from → to, used from → to, remaining),
  or why it was skipped (unreadable PDF, no leave block, inconsistent numbers, name or month
  mismatch, older than the applied payslip). The allowance tables mark numbers that come from a
  payslip ("Per payslip, November 2026").
- **Not changed.** Nothing new is enforced for 2026: `ALLOWANCE_FIRST_YEAR` (2027) still only governs
  blocking.
