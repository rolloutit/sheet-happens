# Weekly Time Lock

Date: 2026-12-09 · Status: implemented, goes live 2027-01-05 00:00 Budapest

## Why

Contractors pushed a whole month of hours at the start of the next month. From 2027 hours must be
kept weekly: only logged hours are billable for contractors, and employees are held to the same
weekly upkeep. The system enforces it by closing every week for good, with reminders before the
deadline and an admin-only, time-boxed way back in.

## Rules

### When a week closes

- A week is Monday–Sunday. It closes at **Monday 24:00 (Tuesday 00:00) `Europe/Budapest`** after it
  ends — CET or CEST, whichever is in force. The instant is the same for every member, whatever
  their own time zone; entries keep their member-local `localDate` as today.
- **Go-live:** nothing is closed before `2027-01-05T00:00 Europe/Budapest`. At that instant every
  date up to and including 2027-01-03 closes at once; from then on one week closes each Tuesday
  00:00 (2027-01-12 00:00 closes 2027-01-04…10).
- So a date `d` is **closed** when `now ≥ max(cutoff(weekOf(d)), GO_LIVE)` and no live reopening
  covers it. Nothing is written to close a week: the rule is evaluated on every write, so a missed
  job or a restart cannot leave a week open. `GO_LIVE` is a constant with an env override
  (`TIME_LOCK_STARTS_AT`) so tests and the e2e server can move it.
- Applies to every member who tracks time, **except admins** (changed 2026-12-22; the first design
  included them). The exemption follows the role of the person writing, read in `findLockedDates` on
  every write, so it holds for the web app and MCP alike. An admin sees no closed days on `/time`,
  gets no reopen form in `/admin/people`, and their reminders and summary say they can still make
  changes. The monthly `PeriodLock` binds admins as before.

### What a closed date refuses

Everything that changes tracked time on that date, through the web app and MCP alike (the guard
lives in `src/server/time-tracking`): create, edit (the old and the new date), move, delete,
restore, copy/duplicate onto it (skipped, like future and leave days), start a timer, and set or
clear an inactive-project-week marker. Error code `DATE_CLOSED`, distinct from `PERIOD_LOCKED`, so
the UI and the agent can say "ask an admin to reopen it".

The monthly `PeriodLock` (submitted timesheet) is unchanged and independent: a date is writable
only if **both** locks are open.

### Exceptions

- **Declared projects** (monthly figure + proof PDF) are outside the weekly lock: their single
  entry sits on the 1st of the month and arrives at month end. No deadline for them; the monthly
  timesheet lock still applies. They are also left out of weekly reminders and the missing-hours digest.
- **Leave** recording is not time logging and is not gated by the weekly lock (employees can only
  record from yesterday on anyway; admins keep editing the past).

### Running timer at the cutoff

This applies to admins too: it keeps the hours of a run the daily cap would otherwise discard.

A timer whose start date becomes closed is stopped at the cutoff instant: by the dispatcher tick
(every 15 s), or by the stop path itself if the member stops it first (`endedAt = min(now,
cutoff)`). Such a timer has always run for more than a day (its day is at the latest the Sunday
before the Tuesday 00:00 deadline), so the ordinary stop path would discard it under the 24-hour
daily cap. Its hours are kept instead: the run is cut at each local midnight in the timer's time
zone and every day gets its own `TIMER` entry, trimmed to the room that day still has under the
cap. A day the member cannot log on anyway (a submitted month, a full-day leave) is skipped. The
`running_timer.stopped` audit row lists the entries written and the days skipped.

### Reopening

- An admin reopens **one member** for **one week** or **one calendar month**. A month reopens only
  that month's dates: the days of a boundary week that fall in the neighbouring month stay closed.
  An admin's own time never needs reopening.
- A reason is mandatory, any length, prefilled with "Órakorrekció céljából" / "For time correction".
- A reopening lasts **24 hours** and then lapses by itself; no job is needed, the window is just
  `opensAt + 24 h`. The member's `/time` and the admin screens show which dates are open and until
  when.
- **Timesheet rejection** opens the rejected month the same way (same table, `source =
timesheet_rejection`, the rejection reason as reason, 24 h). The contractor fixes and resubmits
  within that window (an admin's own timesheet needs none, so no reopening is
  written); after it, another admin reopening is needed. Resubmitting does not depend on
  the window: submission writes no entries.
- A month whose timesheet is submitted stays closed by `PeriodLock` whatever the reopening says;
  the admin UI offers "reject the timesheet" there instead of a reopening.
- Notifications: the member and **every admin** get one, email and in-app, naming who reopened
  whose time, which dates, until when, and the reason. Driven from the audit row, like
  `LEAVE_RECORDED_BY_ADMIN`.

### Reminders

`WEEKLY_HOURS_REMINDER` is reworked, not replaced (members keep their preference, history stays in
one type). From 2027-01-01 its schedule is fixed:

- **Friday 09:00 Budapest** — about the current week.
- **Monday 09:00 Budapest** — about the previous week, which closes tonight at 24:00.

Recipients: every active member with at least one active **tracked** assignment in that week —
completeness matters, not whether anything was logged — except a week whose every workday is
covered by full-day leave or a public holiday. The content shows the hours logged per project that
week, the closing instant, and that inactive-week markers must be set before it. The admin-settable
weekday and time disappear from settings (and the two config columns are dropped).

**Tuesday 09:00 Budapest — week-closed summary to every member** (email + in-app, new type
`WEEK_CLOSED_SUMMARY`), to the same recipients as the reminders, an empty week included: the system
has closed the week, the hours per tracked project and the week's total, and a support address
to write to if something is wrong. The address is an admin setting, `support_email` on
`notification_configuration`, defaulting to `hello@rolloutit.net`. Admins change it beside the
company time zone in the notification settings; it is validated as an email, required, and the
change is audited with the rest of that configuration. It is shown in the email body and set as the
email's `Reply-To`. A week reopened later is not summarised again.

**Tuesday 09:00 Budapest — missing-hours digest to every admin** (email + in-app, new type
`CLOSED_WEEK_MISSING_DIGEST`), and the same list on the admin dashboard. It is the dashboard's
existing per-project rule, `deriveFlaggedUsers` in `src/server/dashboard/dashboard.ts`, run against
the week that just closed instead of the current one: every **tracked** member/project pair with an
active assignment in that week and neither an entry nor an inactive-week marker. That catches a
member who logged on one project and forgot another, not only a fully empty week. On top of the
existing rule, a member whose every workday that week is covered by full-day leave or a public
holiday is left out; declared pairs are not passed in (they keep their monthly rhythm on the
dashboard as today). The digest lists each member with the projects they left empty, and is only
sent when someone did; the dashboard shows the same list, empty or not. The first one (2027-01-05)
covers 2026-12-28…2027-01-03 only, like every later one.

### Deliberately left out

- No notification when a reopening lapses after 24 h: its closing time is on screen and in the
  reopening notification.
- No admin setting for the reminder schedule: Friday and Monday 09:00 Budapest are constants, like
  `LEAVE_REMINDER_TIME`.
- No notification when a timer is stopped at the cutoff: the resulting entries and their audit
  row are the record.

## Data model

One migration (needs sign-off per `CLAUDE.md`):

- `time_reopenings`: `id`, `member_id`, `from_date`, `to_date` (date range: a week, or a month's
  dates), `source` (`admin` | `timesheet_rejection`), `timesheet_id` (nullable), `reason`,
  `opened_at`, `closes_at`, `opened_by_member_id`. Index `(member_id, closes_at)`.
- `notification_type`: add `TIME_REOPENED`, `WEEK_CLOSED_SUMMARY`, `CLOSED_WEEK_MISSING_DIGEST`.
- `notification_configuration`: drop `weekly_weekday`, `weekly_time`; add `support_email`
  (`citext`, not null, default `hello@rolloutit.net`).
- Audit actions: `time.reopened`; a timer stopped at the cutoff writes its existing
  `running_timer.stopped` row with `stoppedAtCutoff: true` and the per-day `entries` and `skipped`
  days.

## Code map

| Area                                                       | Change                                                                                                                                                           |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/server/time-tracking/time-lock.ts` (new)              | `getWeekCutoff`, `getClosedThrough`, `isDatePastCutoff`, `findLockedDates(tx, …)`; one query for reopenings, only when a date is past its cutoff                 |
| `src/server/time-tracking/reopenings.ts` (new)             | `reopenMemberTime`, `openRejectedTimesheetMonth`, `listLiveTimeReopenings`                                                                                       |
| `time-entries.ts`                                          | `assertDatesNotClosed` next to `assertDateOpen` on every write path, copy skips, timer stop at the cutoff split per day, `stopRunningTimersPastCutoff` sweep     |
| `timesheets/admin-review.ts`                               | rejection inserts a month reopening in the same transaction                                                                                                      |
| `notifications/schedule.ts`, `dispatcher.ts`, `content.ts` | Fri/Mon/Tue occurrences, timer cutoff sweep, reopen notifications, closed-week summary, digest; declared + leave exclusions; `Reply-To` support in the mailer    |
| `notifications/week-status.ts` (new), `dashboard.ts`       | one per-member week status (tracked pairs only, leave-covered members flagged) behind the reminders, summary, digest and the dashboard's last-closed-week list   |
| `notifications/configuration.ts`, `/settings`              | `supportEmail` in the configuration value, Zod email validation, audit `before`/`after`; field in `NotificationSettingsClient` replacing the weekday/time fields |
| `/time`                                                    | closed state per day (`TimeGridDay.closed`, `DayLog` read-only rows), banner with each live reopening's closing time                                             |
| `/admin/people` member drawer                              | reopen form (week/month + reason), live reopenings with expiry; a submitted month points to rejecting the timesheet instead                                      |
| `src/server/mcp`                                           | `time_get_context` gains `closedThrough` and `reopenings`; `DATE_CLOSED` error text; `docs/mcp-server.md`                                                        |
| i18n                                                       | every new string in `messages/hu.json` and `messages/en.json`                                                                                                    |
| Docs                                                       | `domain-model.md` (editable period rule, notifications), `manual-qa-test-plan.md`                                                                                |

## Testing

- Unit: cutoff across DST changes (last Sundays of March and October), member in another time
  zone, go-live boundary, week vs month reopening clipping, reopening expiry, both locks combined.
- Domain: every write path refuses a closed date and accepts a reopened one; timer stopped at the
  cutoff; rejection opens the month.
- Notifications: occurrence keys idempotent per week, recipients with declared/leave exclusions.
- e2e: the frozen week (2025-03-03) is in the past, so the e2e server runs with
  `TIME_LOCK_STARTS_AT=off` (`playwright.config.ts`, `pnpm dev:e2e`), as do the unit tests
  (`vitest.config.ts`; lock tests switch it on with `vi.stubEnv`). The closed day state is covered
  by the `DayLog` `ClosedWeek` stories with a `play` test rather than e2e, since the env value is
  per server process.
