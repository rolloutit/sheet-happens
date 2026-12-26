# Domain Model

Date: 2026-06-29

## Purpose

This document defines the Sheet Happens business model before writing database migrations. It
captures the entities, state machines, invariants, and authorization boundaries that the database
schema must preserve.

Sources:

- The original product specification and tech-stack notes (kept outside this repository).
- Current component-library contracts in `src/components`

## Core Principles

- The system is single-tenant and internal. There is no client/customer account, no customer portal,
  and no customer invoice entity.
- Time entries are the source of truth while a period is open.
- Submitted timesheets are financial workflow records. A contractor/month timesheet is a container
  with immutable revisions; each revision snapshots time entries plus resolved rates. They must not
  keep recalculating from mutable source entries.
- Users always have exactly one active profile at a time: `employee` or `contractor`. Historical
  profile periods must remain reportable.
- Internal rates are visible to the owning user and admins, but never to other ordinary users.
- Contractor invoice files are stored documents for verification only. The system does not issue or
  send invoices.
- Reports are derived from time tracking. Timesheet/invoice screens do not provide external export.
- Server-side authorization must enforce every profile and role rule. UI hiding is not a security
  boundary.
- Every material business change must produce a domain event or audit log entry.

## Actors

### Admin

An admin has full back-office access:

- Invite, edit, inactivate, and delete users.
- Manage projects, project groups, assignments, and internal rates.
- Review time entries and monthly contractor timesheets.
- Approve or reject timesheets with a reason.
- Review uploaded contractor invoices, accept or reject invoice sets, and mark paid.
- Generate reports and exports with or without internal costs.
- Edit the information/help content.
- Upload employee payslips.

There are no partial admin roles in v1.

### Member

A non-admin member can be either an `employee` or a `contractor`.

Employee profile:

- Can track time.
- Has central effective-dated internal rates.
- Cannot access timesheet or contractor invoice workflows.
- Never produces contractor timesheets or contractor invoices.

Contractor profile:

- Can track time.
- Has central effective-dated default rates.
- May also have project-assignment-specific effective-dated override rates.
- Can submit monthly timesheets.
- Can upload contractor invoice documents after timesheet approval.

## Identity And Account Model

Better Auth should own the authentication tables: user, session, account, verification, passkey,
two-factor, and related auth records.

The Sheet Happens domain should own a separate member profile record linked one-to-one to the Better
Auth user. This keeps generated auth schema ownership separate from business data.

Domain member data:

- Legal/display name split into first name and last name.
- Normalized email mirror for admin lists and invitation checks.
- App role: `admin` or `member`.
- Account status: `invited`, `active`, `inactive`, or `deleted`.
- Current profile: `employee` or `contractor`, plus historical profile periods.
- Default currency, timezone, locale.
- Audit metadata.

Invitations are domain records because invite-only access is a business rule. Auth magic links can
be used for activation, but the allowlist and intended role/profile belong in the domain.

## Projects And Groups

Project:

- The required work target for every time entry.
- Has name, optional code/slug, color token, start date, optional end date, active flag, notes, and
  internal flag.
- Active flag gates new time entry creation.
- Internal/collector projects are allowed and should be represented as normal projects, not as a
  separate entity type.

Project group:

- Virtual reporting and filtering group.
- Contains arbitrary projects.
- Does not own assignments or rates.
- Replaces the old customer/client concept. There is no customer entity.

Assignment:

- Connects a member to a project.
- Controls whether the member can record time on that project.
- Has an active date range and active flag.
- Owns project-level contractor rate overrides.
- Owns the optional tracking-mode override.
- Must remain historically available after removal.

## Internal Rates

Rates are effective-dated and internal only.

Employee:

- One central effective-dated internal rate timeline per employee.
- No project-specific rate overrides.

Contractor:

- One central effective-dated default rate timeline.
- Optional project-assignment-specific override rate timelines.
- If an override exists for an assignment and date, it wins.
- If no override exists for the assignment/date, the central default rate for that date is used live
  while the period is open.
- On timesheet submission, the resolved rate is snapshotted. Later default-rate changes do not alter
  submitted timesheets.
- A rate change that changes currency must start at the beginning of a future month, or today if
  today is the first day of the month. This prevents one contractor month from spanning currencies.

Rate resolution output:

- Amount.
- Currency.
- Source: `member_default` or `project_override`.
- Source rate period id.
- Effective date range used.

Design rule: v1 avoids currency conversion. It can support multiple currencies globally, but a
contractor monthly timesheet revision has exactly one currency. Currency changes are only allowed at
month boundaries.

## Client Rates

What the client pays for a person's hour, or for a whole project. Admin only: never shown to the
person it is about, and separate from the internal rates above
(`docs/client-rates-and-billable-hours.md`).

- One effective-dated client rate timeline per project assignment. Optional.
- A project is `hourly` or `fixed_fee`. A fixed-fee project has instalments (project fees), and its
  assignments may still carry a client rate, billed on top of the fee.
- An hourly, non-internal project with billable time and no client rate on that day is reported as a
  missing rate. A fixed-fee project is not.
- A declared month is dated the 1st. For someone who joined later in it, the rate of their first day
  on the project counts.
- An archived person or project still takes a client rate, so the last hours can be priced. The
  internal rate can no longer change there.
- A new rate closes the one before it. The internal rule that a new currency starts on the first of a
  month does not apply here; it protects contractor timesheets.
- Client rates do not feed timesheets, contractor pay, the hours report, MCP or REST.
- The revenue report (`/admin/reports/revenue`) is worked out live from them, so correcting a past
  rate changes past revenue. It covers whole months, includes declared hours, counts a project fee in
  the month of its date, and never adds two currencies together.
- The margin report (`/admin/reports/margin`) takes the cost of the people from that revenue and shows it
  in forints: submitted timesheets or internal rates for contractors, base salary and employer
  contribution for employees, divided by the rule of the QUiCK report below. What is left of a salary
  counts in the total cost, on the project its QUiCK cost type stands for or in a row of its own. The
  contribution and the monthly exchange rates are entered by an admin, are used for nothing else, and a
  row with anything missing shows no margin.
- The QUiCK report (`/admin/reports/quick`) divides a finished month's gross salaries by
  `hours on a project ÷ max(norm hours, all logged hours)`, and contractor fees by the submitted
  timesheet. It lists the accepted invoices that are not in QUiCK, and an admin can send one from there.
  Accepting a contractor invoice sends it too, when that is switched on.
  A payslip is sent only after an admin has confirmed its gross salary and approved the split, and exactly
  that is booked. The approval is pay data and is taken back when the file is replaced. What is checked in QUiCK is
  never changed, and a cancellation is never sent. See [QUiCK integration](quick-integration.md).
- Only `src/server/client-billing` reads them. `access.test.ts` there lists the few admin files that
  may import it, so a new caller has to be added on purpose.
- "Change pay" saves an internal and a client rate in one transaction: both or neither. The two may
  start on different days.

## Subcontractor Orders

The signed paper behind a contractor's internal rate on one project
(`docs/pay-changes-and-contracts.md`). Admin only; the contractor does not see it in the app.

- One order per assignment and pay start, in versions, always in Hungarian and English.
- draft → downloaded → signed, or void. A draft follows the rate; from `downloaded` on, text and
  amounts never change, and an edit makes a new version.
- The rate applies whether or not its order is signed. A missing or unsigned order is listed as open
  work, never a block.
- The amounts and the effective date come from the rate and cannot be typed over.
- Orders of ended assignments, archived projects and archived people stay listed, apart from the open
  work, because they are records.
- An order never contains, or has a field for, the client rate.
- Anonymizing a member deletes their business data and drafts. Finished and signed orders stay as
  records, for 5 years after the contract ended; nothing deletes them by itself yet.

## Base Salaries And Contract Amendments

An employee's gross monthly base salary over time, and the signed paper behind each change of it. Admin
only, like the orders above, and with the same life: versions, draft → downloaded → signed, or void.

- One effective-dated timeline per employee. It is separate from the internal hourly rate, which the
  employee can see and which a salary change leaves alone.
- An amendment belongs to a person and the first day of a salary, has no project, and is in Hungarian
  only.
- It states the salary it replaces. The first salary on record therefore needs no amendment, and the
  first change asks once for the earlier amount.
- The first salary can be taken from the payslips: `src/server/salaries/payslip-salaries.ts` reads the
  "Besorolási bér" line of the latest one, and goes back through the earlier ones to the month it became
  this much. That is only offered. An admin confirms the amount and the first day, and nobody who has a
  salary on record is offered one or can be given one this way.
- Removing a salary lets the one before it run on. An amendment already made for it is kept, and its
  draft can no longer be finished.
- A finished document that states another new or earlier pay than the app has now is marked in the list,
  orders included. One uploaded from elsewhere is only compared on its new pay.
- Becoming a contractor ends the salary on that day and drops a planned one. After a new hire the next
  salary is a first one again, with nothing to amend.
- The employee's identifiers live in `employee_legal_profiles`, read only by `src/server/contracts`.
  They are masked on screen until asked for, appear in no audit row, log, report, MCP or REST answer,
  and are deleted when the member is anonymized.

## Ending An Employment

Two more documents with the life of an amendment, for employees only: the mutual agreement and the
employer's notice (`docs/employment-termination.md`).

- They are about no pay, and `effective_from` is the last day of the employment.
- A person has one open draft at a time. Writing its text again replaces it, whichever kind it was.
- Finishing or signing one makes every other unsigned one of the person void, whatever its day or kind.
- The notice period, the release from work and the severance pay are counted from the first day of
  employment and the day of handing over. A notice shorter than the law's is only warned about, because
  the app does not know the unpaid periods that do not count.
- A notice needs a reason and the confirmation that no ban on dismissal applies.
- The answers of the form live with the draft only. Finishing or voiding it deletes them.
- A document changes nothing else: the schedule is ended and the person archived separately.

## Time Tracking

Tracking mode:

- Two ways a member's hours reach the system. `tracked` means Sheet Happens holds them entry by
  entry — the grid, the form, the timer. `declared` means another company's system holds them, and
  the member records one figure per project per month plus a proof PDF.
- `members.default_tracking_mode` is the member-level default; `project_assignments.tracking_mode`
  is a nullable override where `null` inherits the default. A hybrid member — some projects tracked
  here, some declared — falls out of that for free.
- `resolveTrackingMode(member, assignment)` is the single authority, the way
  `resolveTimesheetLineRate` is for rates.
- **Deliberately not effective-dated**, unlike rates. It governs what a member may create now, not
  how past records are read, because a declaration and a time entry are distinct records, so
  history is self-describing. Assignment-level history is still available where it matters, since an
  assignment already has a valid-from/valid-to range.
- Switching the mode is **refused** while an open month already holds data of the other kind, with
  an error naming what has to be removed first — orphaning a month's entries or a declaration
  silently is worse than refusing. An open month is any month that is not locked: for a contractor
  that is every month without an active period lock, and for an employee, who has no lock at all,
  every month holding data. A change to the member default only checks the assignments that inherit
  it; one carrying an explicit override is unaffected.

Time entry:

- Belongs to one member, one project, and the assignment used at entry time.
- Has a local work date, timezone, optional start/end instants, duration in minutes, description, and
  input source: grid, form, timer, or declared.
- Project is mandatory.
- Is billable to the client by default; the member can switch that off per entry. Time on an internal
  project is never billable. The flag is about the client only: worked hours, timesheets and the
  contractor's pay do not read it, and it is not in a timesheet snapshot
  (`docs/client-rates-and-billable-hours.md`).
- The source records are not individually approved.
- Warnings such as more than 8 hours/day, overlaps, or very long sessions are data quality signals,
  not hard database blocks.
- A work date after today, in the member's own timezone, is refused (`DATE_IN_FUTURE`): creating an
  entry on it, moving an entry onto it, restoring a deleted entry on it, and copy/duplicate skip it.
  The rule lives in `src/server/time-tracking`, so the web app and MCP share it. Entries that were
  already future-dated when the rule arrived are not touched: they stay in the day log, count toward
  their month as before, and can be edited in place, moved to today or earlier, or deleted.

Editable period rule:

- Users can edit open periods. A date is open only when **both** locks below are open.
- Once a contractor submits a monthly timesheet, that member/month is locked.
- Locked source time entries cannot be edited by the member.
- Admin rejection or admin unlock is required for corrections. One exception: an admin may correct
  only the billable flag of a locked entry, because no amount in the timesheet depends on it.
- **Weekly time lock** (`docs/weekly-time-lock.md`): from 2027-01-05 00:00 Budapest, a week
  (Mon–Sun) closes at Monday 24:00 Budapest, the same instant for every member.
  A closed date refuses every write path (`DATE_CLOSED`): create, edit (old and new date), move,
  delete, restore, timer start, inactive-week mark/unmark; copy/duplicate skip it. The lock is
  derived from the date and the clock, never stored; only reopenings are (`time_reopenings`).
- **Admins are exempt from the weekly lock**: a write whose actor is an admin passes on a closed
  date. The monthly lock of a submitted timesheet still binds them.
- An admin reopens one member's week, or one calendar month's dates, for 24 hours with a reason. A
  timesheet rejection opens the rejected month the same way. A month with a submitted timesheet
  cannot be reopened; rejecting the timesheet is the way in.
- Declared hours (`saveMonthlyHourDeclaration`), leave recording and the admin report write-back
  are not gated by the weekly lock. A timer still running at its week's deadline stops there and keeps its hours,
  split into one entry per day within the 24-hour daily cap.

Inactive project week:

- A member can mark a project/week inactive.
- This removes the member/project/week from missing-hours flags.
- Applies to both employees and contractors.

Running timer:

- A member can have at most one running timer.
- Stopping a timer creates a time entry.
- Timer state is operational state, not financial history.

Draft/autosave:

- Draft grid or form input can be stored separately from committed time entries.
- Drafts should not affect reports or timesheet previews.

## Timesheet Workflow

Timesheet is contractor-only and monthly-only. A `timesheet` represents one contractor and one
month. A `timesheet_revision` represents one immutable submitted financial snapshot for that month.

The current timesheet status is the status of the current revision. Older revisions stay available
for audit and invoice correction history.

Derived statuses:

- `not_created`: no persisted timesheet exists, but the contractor has relevant time or active
  assignments for the month.
- `missing`: admin dashboard/reporting label for expected but absent monthly activity.

Persisted statuses:

1. `submitted`: contractor submitted a revision. A snapshot exists and the period is locked.
2. `rejected`: admin rejected the timesheet because hours need correction. The period is unlocked.
3. `approved`: admin approved the hours. Invoice upload is enabled.
4. `invoiced`: contractor uploaded one or more invoice documents. Admin review is pending.
5. `invoice_rejected`: admin rejected the uploaded invoice set. Hours remain approved and locked.
6. `accepted`: admin accepted the invoice set. Payment is pending.
7. `paid`: admin marked the timesheet paid/closed. This is terminal.

State transitions:

```mermaid
stateDiagram-v2
  [*] --> not_created: derived
  not_created --> submitted: submit month
  submitted --> approved: admin approve
  submitted --> rejected: reject hours
  rejected --> submitted: resubmit after edits as new revision
  approved --> invoiced: upload invoice document(s)
  invoiced --> accepted: accept invoice set
  invoiced --> invoice_rejected: reject invoice set
  invoice_rejected --> invoiced: upload replacement
  accepted --> paid: mark paid
  submitted --> rejected: admin unlock for correction
  approved --> rejected: admin unlock for correction
  invoiced --> rejected: correction case
  accepted --> rejected: correction case
```

Important distinction:

- Timesheet rejection before invoice upload means the time data is wrong. It unlocks the period for
  correction and the next submission creates a new revision.
- Invoice rejection means the uploaded invoice is wrong. It does not unlock source time and does not
  invalidate approved hours.

Timesheet revision snapshot:

- Created on submission/resubmission and never mutated after creation.
- Contains one line per source time entry with resolved rate, currency, project, assignment, local
  date, description, duration, and calculated amount.
- Contains one currency, total minutes, and total amount.
- Must be immutable once created; corrections create later revisions instead of mutating older
  revisions.

Period lock:

- A lock is per contractor and month.
- Lock starts on submission.
- Lock remains through approved, invoiced, accepted, and paid.
- Lock is removed on timesheet rejection or explicit admin unlock for time correction.

## Contractor Invoice Workflow

Invoice documents:

- Can only be uploaded for approved or invoice-rejected timesheet revisions, or as cancellation
  invoices in a correction case.
- One or more invoice documents can exist for a month and for a revision.
- Stored privately through object storage metadata.
- Can be replaced or deleted until they become accepted or paid-relevant audit history.
- Are not generated by Sheet Happens.
- Store invoice number, declared amount, and currency as human-entered review metadata. These values
  are useful but not trusted as proof that the PDF is correct.

Invoice roles:

- `original`: the first invoice uploaded for an approved revision.
- `replacement`: replacement for a rejected or deleted invoice before acceptance.
- `cancellation`: negative invoice or modifying document that cancels a previously accepted
  incorrect invoice.
- `corrected`: invoice uploaded for a corrected revision.

Admin invoice review:

- Side-by-side timesheet snapshot and PDF preview.
- `getInvoiceChecksForAdmin` reads the text of the PDF and says whether it holds our company's and
  the contractor's name, address and tax number (from the details saved for the orders), the invoice
  number as it was entered, and the timesheet's total. It also looks for the date of issue, the time
  of the work (needed only when the invoice was issued after the month), the name of the service, the
  hourly rate, and the timesheet's hours, in total or by project. One unit and one total in place of
  the hours counts as a fault, and the admin is told so. The words for these are known in some twenty
  languages (`invoice-words.ts`), because it is the foreign invoices that go wrong. VAT, reverse
  charge and exemptions are left out on purpose. It advises: the admin decides, nothing is
  accepted or refused by it, nothing is stored, and no file leaves the app. It finds a value
  anywhere on the invoice and does not judge whether the invoice is lawful. A scan is read with OCR
  (`ocr.md`) when the PDF's own text does not answer everything, and the admin is told so.
- Our company's name, address and tax number are set by an admin on `/settings` (`company_profile`),
  together with what only the orders and amendments print: registration number, representative, contact
  and place of signing.
  Without a saved name, the employer's of the attendance record is used.
- A contractor cannot upload an invoice until their own business name, address and tax number are
  known. They are asked once, in place of the upload form, and only for what is missing. They can
  never change a detail that is there: it could be made to fit any invoice, and the orders print it.
  Until an admin confirms or changes what a contractor entered, the review page says so
  (`contractor_profiles.updated_by_member_id` is the contractor).
- An invoice number can be used once by one contractor, whatever became of the earlier invoice
  unless it was deleted. An upload with a used number is refused; case, spaces and the kind of dash
  do not make it another number. The same number from **another** contractor is only shown to the
  admin, because two issuers can both have a `2026/1`.
- Admin can accept invoice set, reject invoice set with mandatory reason, or leave without status
  change.
- Rejection reason is visible to the contractor.

Correction after invoice issue:

- Once an invoice was issued for an incorrect revision, Sheet Happens keeps the original revision and
  invoice as audit history.
- Admin opens a correction case from the incorrect revision.
- If the incorrect invoice was accepted or paid-relevant, the contractor must upload a cancellation
  invoice that references the incorrect invoice and has the negative declared amount.
- The corrected month is submitted as a new immutable timesheet revision.
- The corrected invoice is linked to the corrected revision.
- A corrected month can therefore have at least three invoice documents in history: incorrect
  original, cancellation, and corrected invoice.
- Paid corrections are allowed only as an exceptional admin flow with mandatory reason and audit log.

Payment:

- No Wise or payment-provider integration.
- `paid` is an internal marker that the admin sets after payment happens outside the system.

## Reporting And Export

Reports are based on time entries for open/current data and on timesheet revision snapshots where a
financial workflow needs frozen historical values.

Report filters:

- Date range: day, week, month, year, or custom range.
- Project.
- Project group.
- Member.
- Billing: all, billable or non-billable time.
- View mode: user view or project view.

Export modes:

- `cost_free`: hours and descriptions only. No rates, costs, or internal amounts.
- `internal`: includes rates and calculated costs.

Export behavior:

- Admin can edit export data on the fly before generating the PDF.
- Those edits do not modify source time entries unless the admin explicitly saves them back.
- Generated report PDFs are stored as private documents with signed access.
- The reporting module must be shared by the UI export and the read-only MCP endpoint.

## Notifications And Reminders

Email notification types:

- Invitation.
- Password reset or activation.
- Weekly time-entry reminder: Friday 09:00 (this week) and Monday 09:00 (last week, closes that
  night) Budapest, to every member with a tracked assignment. Before 2027-01-01 the old Friday
  16:00 reminder.
- Time reopened (member and every admin).
- Week closed summary, Tuesday 09:00 Budapest: hours per tracked project and the support address,
  which is also the Reply-To.
- Closed-week missing-hours digest to every admin, Tuesday 09:00 Budapest, also on the dashboard.
- Monthly invoice reminder for contractors.
- Timesheet submitted.
- Timesheet approved.
- Timesheet rejected.
- Invoice uploaded.
- Invoice rejected.
- Invoice accepted.
- Timesheet paid.

Notification state to track:

- User preferences where applicable.
- Delivery attempts and provider ids.
- Job runs for scheduled reminders.
- Idempotency keys for repeated jobs.

Runtime scheduling intentionally uses one in-service scheduler for v1. Every Next.js Node server
starts the same sequential 15-second loop; a PostgreSQL advisory lock permits only one application
instance to dispatch at a time. Persisted cursors and idempotency recover delayed work after a
restart. This deliberately replaces the specification's external-scheduler recommendation while
the application is deployed as a small internal service.

A second loop of the same kind reads uploaded files for the search (`src/server/search/files`,
`docs/universal-search.md` §6). It has a lock of its own, so a slow file never delays a reminder.

Missing-hours flags are derived:

- Active assignment exists for member/project/week.
- No time entry exists for that member/project/week.
- No inactive week marker exists.

## Documents

One generic document metadata model should cover:

- Contractor invoices.
- Report exports.
- Payslips.
- Signed subcontractor orders.

The database stores metadata and object-storage keys, not binary file blobs.

Document access:

- Private bucket/object.
- Signed URL generated on demand.
- Short-lived URL only.
- Audit downloads for sensitive documents if required.

## Payslips

Payslips are in v1 scope. Treat them as a small payroll-document module, not part of the contractor
timesheet workflow.

Scope:

- Admin uploads payslip PDFs for employee-profile members.
- Employee sees monthly payslip history and can preview/download.
- Contractors are hidden from the payslip employee picker.
- One payslip record per employee/month.
- Document storage uses the shared document metadata table.

### The accountant's PDF of everybody

The accountant sends one PDF with a page per person. "Process payslips" on `/admin/payslips` sorts it
(`src/server/payslips/batch.ts`, the rules in `batch-pages.ts`), an admin checks the result, and only
then is each person's page saved through the same `uploadPayslip` as a single upload.

- No model reads it and nothing leaves the app. The month, the name and the ten-digit tax identifier are
  read from the text of the page. A scanned page has no text, so the admin chooses the person.
- The tax identifier is compared with the one on the person's own latest stored payslip. It is read again
  each time and stored nowhere else. Without an earlier payslip the name decides.
- A full name or a known tax identifier is a certain match and is ticked. A name that fits only in part,
  a different tax identifier, two pages for one person, a month that is missing, in the future or already
  uploaded, and another employer each wait for the admin's own tick, with the reason written out.
- Two pages of the same person and month are one payslip.
- Nothing is saved before the admin finishes: the browser keeps the file and sends it again for the
  review, for a page to look at and for the upload.
- Each stored file is cut from the PDF and holds nothing of anybody else's page. The cut is read back and
  compared before it is saved.
- The payslips are saved one by one. One that fails is reported and the others stand. A month that is
  taken is replaced only when the admin ticked it knowing that.
- The leave balance follows here also when the name fits only in part, because the admin confirmed the
  person. A single upload and the "from payslips" run on `/admin/leave` still want the full name.
- Somebody unknown can be added as an employee on the spot, from the first day of the payslip's month
  unless changed. That is an ordinary invitation, email included.

## Leave

Leave is an employee-only module: who is away when, recorded by the employee (or, for them, by an
admin) and bookkept by the admin. Contractors neither see it nor appear in it. Code: `src/server/leave`, screens `/leave` and
`/admin/leave`.

Model:

- `leaves`: member, type (`vacation` | `sick`), start and end date, day part (`full` | `morning` |
  `afternoon`), optional note, optional sick note (a `documents` row of type `sick_note`), the
  admin's HR tick (`hr_processed_at`, `hr_processed_by_member_id`), soft delete.
- A half day is only possible on a single date; the database enforces it with a check constraint,
  alongside `end_date >= start_date`.
- Workdays are never stored. A day counts when the member is employed on it, their work schedule
  has hours that weekday, and it is not a public holiday. `countLeaveWorkdays`
  (`src/lib/leave-days.ts`) counts on read, and the form uses it for its live count. A half day is
  0.5.
- `public_holidays` caches Hungary's holidays from the keyless Nager.Date API per year
  (`public_holiday_years` marks a year as fetched). A missing year is fetched on demand, at most
  five years from today; the notification dispatcher refreshes this year and next every 30 days.
  If the API is down the calendar shows no holidays for that year and nothing else breaks.
- `transferred_workdays` pairs a Saturday that is worked with the weekday off it replaces. Admins
  keep the list at the bottom of `/admin/attendance`; the holiday API does not publish it. The day
  off joins the days off (`getPublicHolidaysInRange`), and every schedule period carries the pairs,
  so `scheduleSlotOn` gives the Saturday the hours of the weekday it stands in for. Leave counts,
  allowances, the attendance record and the reminders all follow it. Changing the list re-counts
  leave that is already recorded, like a corrected holiday does.
- The daily target on `/time` (Days view) comes from `src/lib/daily-target.ts`: the hours of an
  employee's work schedule, 8 hours a weekday for everyone else, nothing on a day off and half on a
  half-day leave. `members.weekly_target_minutes` overrides the week's total and is spread over the
  same days. It is display only, has no history, and does not touch the 8-hour soft warning.
- `/time` reads the same cache to mark holidays in Days, Weeks and Months
  (`src/server/time-tracking/day-holidays.ts`). Display only: a past holiday is never flagged as a
  "nothing logged" gap, but it still takes entries, and timesheets, reports and the dashboard ignore
  holidays entirely.

Work schedules (`employment_schedules`, `src/server/attendance/schedules.ts`):

- An employee's schedule over time is a run of periods, each a preset with inclusive
  `valid_from`/`valid_to`. At most one period is open (`valid_to` null), and periods never overlap.
  The presets (`src/lib/work-schedules.ts`) are 40 h Mon–Fri 9–17, 32 h Mon–Thu 9–17 (Friday off),
  30 h Mon–Wed 9–17 plus Thu 9–15, and 20 h Mon–Fri 9–13. A half day splits a day's slot at its
  midpoint.
- The periods are the employment record. The first period's start is the start of employment, and a
  closed last period is its end. A day outside every period is not a workday, and a leave on one is
  refused (`OUTSIDE_EMPLOYMENT`). Changing a period so that live leave would fall outside the
  employment is refused (`LEAVE_OUTSIDE`).
- An admin sets the first period when inviting an employee, changes the schedule from a date, and
  corrects, ends or deletes periods in the member drawer. A profile change to contractor ends the
  open period the day before. A change back to employee opens a 40 h period marked `needs_review`.
  The migration backfilled every existing employee the same way. `/admin/leave` lists the periods
  still waiting for a check.
- Audit: `employment_schedule.created`, `.changed`, `.updated`, `.ended`, `.deleted`.

Attendance record (`/admin/attendance`, `src/server/attendance/attendance-month.ts`,
`attendance.ts`, `attendance-xlsx.ts`, `attendance-send.ts`):

- The monthly "munkaidő-nyilvántartás" for the accountant, derived on demand from the schedules,
  live leave and public holidays. It shows the schedule, never logged time. Columns are every
  employee with at least one employed day in the month (admins with the employee profile included),
  in Hungarian name order.
- One rule list decides a day, first match wins: not employed (empty), weekend, public holiday, no
  slot that weekday, full-day vacation, full-day sick leave, a morning plus an afternoon leave (0 h,
  both half labels), one half-day leave (the other half's times), otherwise the schedule's slot.
  The model holds kinds and minutes, no labels; the screen and the xlsx label it.
- The xlsx (`GET /api/admin/attendance?year=&months=`, admin only) has one sheet per month in the
  layout of the hand-kept sheet it replaces. It is refused (409) while a selected year's holidays
  are unknown, since it would print them as workdays. A download is audited
  (`attendance.downloaded`) and acknowledges nothing.
- Change since last look: `attendance_month_snapshots` keeps, per month, the record as an admin last
  acknowledged it. The screen diffs the live record against it, ignoring names. Only the explicit
  "Láttam" action (`attendance.acknowledged`) moves it forward, and only if the record is still the
  one the admin was shown (`STALE` otherwise). Past months are not locked: a later leave change
  simply shows up as a change.
- Sending to the accountant (`src/server/attendance/attendance-send.ts`, `payroll-settings.ts`):
  the recipients, employer, language and email templates live in `payroll_settings`, edited on
  `/settings` (Könyvelő). The send dialog shows To and CC read-only and lets the admin edit this
  email's subject and body; the action never takes addresses, so health data can only go where the
  settings say. A send is refused while any recipient is on `example.com` (the default is a
  placeholder), while a selected year's holidays are unknown, or while mail only goes to the
  console; and when the record changed since the dialog was rendered (`STALE`, compared on the
  hash of the month hashes). Each attempt is an `attendance_exports` row with its workbook stored
  as an `ATTENDANCE_EXPORT` document, private and admin-only like a sick note, kept on failure too.
  The dialog's idempotency key makes a retried request return the first attempt, reported as what
  it was (sent, failed, or not finished), never as "already sent" unless it was. A successful send
  moves the month snapshots forward, best effort and after the send is recorded. An attempt still
  `PENDING` after ten minutes shows as "outcome unknown" in the send log. Audit:
  `attendance_export.send_started` (written with the `PENDING` row, before the mail goes out),
  `.sent`, `.send_failed`, `.file_read` (opening a stored workbook), `payroll_settings.updated`
  (changed fields only).

Vacation allowance (`leave_allowances`, `src/server/leave/allowance.ts`):

- One number of days per employee per calendar year (stored in half days), with a free-text note
  for how it was made up. An admin sets it on `/admin/leave`, in the member drawer, or when
  inviting. Lowering it is allowed even below what is already booked: the remainder goes negative.
- Only vacation counts. There is no carry-over or pro-rating. A leave across New Year counts
  against each year separately.
- Enforced from 2027 (`ALLOWANCE_FIRST_YEAR`). An employee can never go over it
  (`OVER_ALLOWANCE`). An admin can, after confirming the overage (`OVER_ALLOWANCE_CONFIRM`): the form
  sends the confirmed amount back, and the write goes through only if the overage is no larger than
  that. The audit row records `overAllowanceBy`.
- Without an allowance for the year, or when that year's holidays could not be fetched, the leave
  is still recorded. The form shows an orange warning, and the audit row records
  `allowanceUnchecked`. A missing holiday year also notifies every admin once a year
  (`LEAVE_HOLIDAYS_UNAVAILABLE`).
- Employees see their own allowance (total, taken up to today, planned after today, remaining). Admins see
  everyone's. Colleagues see none.
- Audit: `leave_allowance.set`.
- **Payslip statements** (`leave_balance_statements`, `src/server/leave/payslip-balance.ts`): the
  accountant's payslip carries the official "Fizetett szabadság" figures (total, used so far,
  available). Uploading a payslip reads them from the PDF and stores them as a statement for
  (member, year), as of the payslip's month. For that year the allowance is the statement's total
  and used is the statement's used plus the vacation recorded in the app on dates **after** that
  month's end (counted like every other leave: schedule, holidays, half days); leave recorded on or
  before that month no longer counts, because the payslip already includes it. Available is the
  allowance minus used. Without a statement everything works as before. The latest month per
  (member, year) wins; an older payslip is stored but changes nothing; re-uploading a month replaces
  its statement, deleting a payslip deletes its statement so the previous one applies again. The
  `leave_allowances` row is upserted to the statement total with the note "Bérjegyzék alapján (2026.
  november)" so the allowance UI and the enforcement keep working. A hand-edited allowance wins in
  the numbers shown until the next reconcile. `ALLOWANCE_FIRST_YEAR` still only governs blocking.
  Audit: `leave_balance.reconciled` (before/after numbers, the payslip id), written only when
  something changed.

Rules:

- No approval. A leave is valid the moment it is recorded. The admin's only state is the HR tick,
  which the employee never sees.
- An employee records leave for themselves only, starting no earlier than yesterday (their own
  time zone, calendar day: on a Monday that is Sunday, so Friday is already the admin's). Anything
  earlier is recorded by an admin. The month-end reminder's "by 12:00 tomorrow" is a request, not a
  lock.
- Sick leave is the exception: an employee may start it as early as the 1st of the previous month
  (`BEFORE_PREVIOUS_MONTH` otherwise), because people often record an illness only once they are
  back. Sick leave that is already over (end date before today) must carry its sick note when an
  employee records it (`SICK_NOTE_REQUIRED`); ongoing or future sick leave saves without one, since
  the doctor issues the note at the end. The rule is `sickNoteRequired` in `leave-rules.ts`, and an
  admin is never held to it.
- Until a sick leave has a live note, `SICK_NOTE_REMINDER` emails its employee at 09:00 company
  time: on the first day, the last day, the first workday back, then every workday until the 6th of
  the month after the one the illness ended in, the accountant's deadline for that month's payroll
  (`SICK_NOTE_DEADLINE_DAY`; the first workday back, if that is ever later). The last workday on or
  before the deadline is the final call. Every reminder asks the employee to tell an admin at once
  if the note will not be in by the deadline (`projectSickNoteReminders`, one idempotency key per
  stage and day). Uploading the note stops them.
- The month's sick notes are an admin surface on the dashboard: missing notes per month, a zip of
  the month's notes (`GET /api/admin/sick-notes?month=`, audited as
  `leave.sick_notes_downloaded`), and a send to the accountant on the same model as the attendance
  record (below): recipients only from `payroll_settings`, a hash of the note ids for `STALE`, an
  idempotency key, `sick_note_exports` rows with the leave and document ids sent (never copies of
  the files), and `sick_note_export.send_started|sent|send_failed` audit rows. The subject, body and
  whether the notes go as separate files or one zip are `payroll_settings.sick_note_*`.
- An admin can record leave for any active employee, for any date, sick note included. Every other
  rule below still applies. `created_by_member_id` then holds the admin, and so does the audit
  actor; the HR tick stays a separate step.
- A leave must contain at least one workday, may not be longer than a year, and may not overlap the
  member's other live leave, except that a morning and an afternoon can share a day. Writes take a
  row lock on the member so two tabs cannot both pass the overlap check.
- After recording, an employee can add or replace the sick note on a sick leave, at any time, also
  for a past month. They can also cancel their own leave if it starts yesterday or later
  (`CANCEL_TOO_LATE` otherwise). Editing, deleting any leave, and removing a sick note are admin
  actions. An admin edit may move a leave into the past, but every rule still applies to it,
  including the allowance.
- An edit that changes the dates, the day part or the type clears the HR tick
  (`leave.hr_reset`, carrying the changed fields), because what HR registered no longer matches. A
  leave HR had registered and that was then deleted stays listed on `/admin/leave` until an admin
  marks it handled (`hr_cancellation_dismissed_at`, `leave.hr_cancellation_dismissed`).
- A full-day leave and logged time exclude each other, in both directions. No time entry can be
  created, moved onto, restored onto or timed on a day a live full-day leave covers (every date of
  its range, weekends and holidays included), and a full-day leave cannot be recorded or edited over
  days that already hold live time entries or the start of a running timer. A half day blocks
  nothing, and a declared month does not count as time on its 1st. Copying a day or week skips the covered days instead of failing. Both
  sides take the member row lock, so a leave and an entry for the same day cannot both slip through.
  Deleting an entry on a covered day stays allowed. Code: `src/server/time-tracking/leave-guard.ts`.

Visibility:

- Colleagues see each other's leave on the calendar as `Away`: name and dates, never the type, the
  note or the sick note. The redaction happens in `listLeaveCalendar`, not in the UI.
- The owner and admins see everything. The sick note is served through a short-lived signed URL
  from `/api/leave/[leaveId]/attachment`, which answers 404 to anyone else.

Audit: `leave.created`, `leave.updated`, `leave.deleted`, `leave.hr_processed`,
`leave.hr_unprocessed`, `leave.attachment_uploaded`, `leave.attachment_removed`,
`leave.attachment_read`.

Reminder: `LEAVE_MONTH_END_REMINDER` goes to every active employee, email and in-app, on the
second-to-last day of the month at 9:00 company time.

Changed by an admin: `LEAVE_CHANGED_BY_ADMIN` tells the employee, email and in-app, when an admin
edited or deleted their leave (from the `leave.updated` / `leave.deleted` audit rows, which carry
the `memberId`).

Recorded by an admin: `LEAVE_RECORDED_BY_ADMIN` tells the employee, email and in-app, when someone
else recorded their leave. The dispatcher reads it from the `leave.created` audit row, whose `after`
carries the employee's `memberId`, and skips rows the employee wrote themselves.

External channels: recorded leave is published outside Sheet Happens, each channel off until it is
configured (`LEAVE_SYNC_*`, see `docs/self-hosting.md`). Code: `src/server/leave-sync`.

- Google Calendar: an out-of-office event (`eventType: outOfOffice`) in the employee's own primary
  calendar, written by a service account with domain-wide delegation, scope `calendar.events` only.
  The title is `<display name> – OoO` and nothing else. A full day runs 08:00 on the first day to
  18:00 on the last, one event across the range; a morning is 09:00–13:00, an afternoon
  13:00–17:00, all in the member's own time zone. The employee may adjust the event; an admin edit
  of the leave sets the times again. The event declines only new conflicting invitations.
- Slack: a post in one channel, in English by default (`LEAVE_SYNC_LOCALE`). An edit changes the
  post and replies in its thread with the previous dates; a deleted or cancelled leave's post is
  struck through, not removed. A leave whose last day has passed is posted in the past tense.
  Its working-day count uses the member's work schedule, the same count the leave page shows (a
  32-hour week's Friday is not a working day). A member with no schedule period at all, or a failed
  schedule lookup, falls back to Monday to Friday, so a post never reads 0 for want of a schedule.
  The count is not part of what is published, so a schedule change alone does not edit old posts.
- Neither channel ever says what kind of leave it is: vacation and sick leave look the same, the
  redaction colleagues get in `listLeaveCalendar`.
- Trigger: the notification dispatcher's tick marks the leaves touched by `leave.created`,
  `.updated` and `.deleted` rows as due in `leave_external_syncs` (one row per leave and
  channel), then reconciles the due rows against the leave as it is now, so a retry never
  publishes twice. Each channel reads the audit rows from its own cursor (kept in the
  `leave_sync:state` job run), which moves only once they are enqueued: a failed tick, or a channel
  that was switched off, catches up instead of skipping changes; a pause replays at most 14 days.
  Windows overlap by a minute to catch rows committed late; the state also remembers which audit
  rows in that minute were already enqueued, so re-reading them does not mark the leave due again
  and reset a failing row's backoff.
  Slack only learns of a leave from its `leave.created` row; the calendar also publishes, once,
  the live leave that had not ended when it was enabled.
- Failures: calls retry with backoff (1 minute up to a day, eight attempts), then the row is
  `failed` for `/admin/system` and is still tried once a day. A change to the channel's
  configuration (key, domains, token or the admin-chosen channel) gives its failed rows fresh
  attempts at once. A tick spends at most 30 s on external calls, since it holds the dispatcher's
  lock; the rest wait for the next tick.
- A member whose address Google does not know as a Workspace user (a plus address such as
  `name+admin@`, a group, a deleted account: `invalid_grant` "Invalid email or User ID") is skipped
  with that reason, like an address outside the Workspace domains, instead of failing and being
  retried. Every other refused token, such as a revoked key or missing delegation, still retries.
- Slack has no idempotency key, so every post carries its leave in Slack message metadata, the
  attempt is recorded before the call, and a retry first looks for the post (or thread note) the
  earlier attempt may have made. That lookup needs the bot scope `channels:history`
  (`groups:history` in a private channel); without it the retry posts again, so a lost answer can
  still duplicate a post.
- The Slack channel is a setting, not configuration: an admin chooses it from the channels the bot
  is in (`notification_configuration.leave_slack_channel_id`, audited as
  `leave_sync.slack_channel_updated`), and with none chosen Slack stays off even with a token. A
  post remembers its own channel (`external_target`), so choosing another channel moves only new
  posts; edits and cancellations of older ones still land where they were made.
- Facts the Calendar API fixed, checked against a live Workspace calendar: out-of-office events
  cannot be all-day and must not carry a description (the leave id rides in
  `extendedProperties.private`), `eventType` cannot be patched, and a deleted event keeps its id
  as `cancelled`, so publishing a leave again patches it back to `confirmed`. The event id is
  `sh` + the leave UUID's hex, which is valid base32hex.

Audit: every external write leaves a row with no actor: `leave.calendar_created`,
`leave.calendar_updated`, `leave.calendar_removed`, `leave.slack_posted`, `leave.slack_updated`,
`leave.slack_cancelled`.

## Information Page

The functional spec mentions Contentful, while the tech-stack document later suggests Postgres-backed
markdown with a built-in editor. The current component library has a markdown editor.

Recommended v1:

- Store markdown in Postgres.
- Maintain draft/published states.
- Keep versions for rollback and audit.
- Revisit Contentful only if non-admin content editors need a separate CMS.

## Audit And Observability

Use two related records:

- Workflow events for user-visible history on timesheets, invoices, reports, and documents.
- Generic audit logs for security/operational accountability.

Audit log should record:

- Actor.
- Action.
- Target type and target id.
- Before and after summaries where useful.
- Request id, IP address, user agent where available.
- Timestamp.

Audit should cover at minimum:

- User invite/edit/inactivate/delete.
- Profile transitions.
- Project and assignment changes.
- Rate changes.
- Time period unlocks.
- Timesheet submit/approve/reject/resubmit.
- Invoice upload/accept/reject/delete/replace.
- Paid marking.
- Payslip upload/delete/replace.
- Info page publish.

## Authorization Invariants

Server-side rules must enforce:

- Only admins can manage users, projects, assignments, rates, reports, payslips, and info-page
  publishing.
- Members can only read/write their own time entries for open periods.
- Employees cannot create timesheets or upload contractor invoices.
- Contractors can only create/view their own timesheets and invoices.
- Members can only view their own rates.
- Cost-free exports must never expose rates or amounts.
- Report export with internal costs is admin-only.
- Document signed URLs must be scoped to a user who can access the document.

## Resolved Design Decisions

- Payslips are included in v1.
- Referenced business records use soft deletion by default. Hard delete is allowed only for
  unreferenced setup mistakes with extra admin care.
- Members with no sign of life for 12 months are offered for archiving, never archived automatically
  (`src/server/users/inactive-members.ts`). Hours, a sign-in, leave, an audited action or being
  brought back all count as a sign of life.
  - Every admin gets one digest on the first workday of the month, 9:00 company time, with the last
    project and the date of the last hours. A member stays in it, with the time growing, until
    archived or snoozed for a year.
  - `/admin/people/inactive` archives only a member with no open work schedule and no unpaid
    timesheet. The ordinary archive action on `/admin/people` has no such condition.
- Archived members are offered for anonymization once their records no longer have to be kept
  (`src/server/users/anonymization-due.ts`), on `/admin/people/inactive` and in the same monthly
  digest. An admin decides, or snoozes the question for a year; nothing is anonymized automatically.
  - The period is 8 years (`RETENTION_YEARS`), for employees and contractors alike, from the end of
    the calendar year of the last hours, timesheet period, payslip period, contractor invoice, leave
    or work schedule, whichever is latest: last hours in March 2026 means offered from 1 January 2035. A work schedule counts by its end, or by the archiving when it was never closed. With none
    of these, the year of archiving counts. An invoice counts by its upload, because its own date is not
    stored. The accountant has yet to confirm the period.
  - Never offered: a member the app shows as employed before 1 January 2025, because pension rules
    require keeping those records. That is an employee profile period, a work schedule or a payslip
    starting before that day, or earlier hours or leave of someone whose first profile is employee.
    Employment that was never entered with its real start is not recognized, so the page asks the
    admin to check.
  - An erasure request before the period ends is an admin's own decision on `/admin/people`, which
    does not apply this rule.
- GDPR erasure is anonymization (`src/server/users/anonymize.ts`): an admin runs it on an archived
  member from `/admin/people`, once, with no way back.
  - The member row stays under a numbered pseudonym ("Volt munkatárs #7"), so hours, timesheets,
    rates, reports and the dates and types of leave keep adding up. No key to the name is kept.
  - Deleted: email, picture, the auth user with everything under it, tokens, invitations' names,
    their notifications, drafts, leave and allowance notes, and sick-note files (health data).
  - Replaced by the pseudonym: the name and addresses inside frozen report snapshots, attendance
    snapshots, other people's notifications and the audit log; IP addresses of their actions go.
    A colleague with the same name keeps it wherever the record carries that colleague's id; text
    that names nobody by id is replaced.
  - Not reached, on purpose or by nature: payslips, contractor invoices and hours proofs (kept as
    records, the name is inside the file; only the file name is replaced), report PDFs and
    attendance workbooks already generated, free text such as time-entry descriptions and
    rejection reasons, database and storage backups, and anything already in Google Calendar,
    Slack or an inbox. The app never deletes payslips and invoices by itself.
  - The words the search knows of those kept files are deleted, and the files are never indexed again,
    so nobody finds them by the name inside.
- Contractor monthly timesheets are single-currency. Currency-changing rates must begin on a month
  boundary.
- Invoice uploads collect invoice number, declared amount, and currency as untrusted review metadata.
- Invoiced/accepted corrections use immutable timesheet revisions plus correction cases, including
  cancellation invoices where legally required.
- Project groups are current-only organization helpers; they do not need effective-dated history in
  v1.
- Report exports store rendered snapshot JSON plus generated document metadata.
- `accepted` remains a persisted timesheet status.
