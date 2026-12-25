# Client Rates And Billable Hours

Date: 2026-12-23 · Status: Parts 1, 2 and 3 built; margin is planned

## Why

What a client pays for a person's hour is known by one colleague and kept in their calendar. It is
in no system, so nobody can answer "what do we bill for X today", "what did this project bring in"
or "what is the margin". The app must hold it, with history, without showing it to the person it is
about. Hours the client does not pay for must also be told apart, by the person who logs them.

## Decisions

| Question                           | Decision                                                                           |
| ---------------------------------- | ---------------------------------------------------------------------------------- |
| Who sees client rates              | Every admin. No separate permission. Never a member, not even their own            |
| Is a client rate required          | No. Some projects are sold for a fixed fee, so the rate is optional per assignment |
| Are all hours billable             | Billable by default; the member can switch an entry off with a `$` toggle          |
| Reports                            | Must filter on billable / non-billable                                             |
| Encrypting amounts in the database | No. Nobody has production access who may not see the rates                         |

- **Non-billable is about the client only** (confirmed 2026-12-23). It changes neither the contractor's
  own amount nor anyone's worked hours. A contractor is still paid for a non-billable hour.

Assumed until said otherwise:

- Hours on an internal project (`Project.isInternal`) are never billable, and show no toggle.
- "Fixed fee" means an amount agreed for the project, not one hourly rate shared by everyone on it.

## Part 1: billable hours

### Data

- `TimeEntry.billable Boolean @default(true)` and `RunningTimer.billable Boolean @default(true)`.
  Existing rows become billable.
- Effective value, from one shared helper: `entry.billable && !project.isInternal`. The stored flag
  is left alone when a project's internal flag changes, so that change also moves past hours.
- Not added to `TimesheetSnapshotLine`: that is the contractor's pay record, which this must not
  touch.

### The toggle

A `$` toggle button, on by default. Off is a struck-through `$` in a muted tone, so the state never
depends on colour alone. Accessible name "Billable to the client" / "Számlázható az ügyfélnek", with
`aria-pressed`.

| Place                                 | Behaviour                                                           |
| ------------------------------------- | ------------------------------------------------------------------- |
| Entry dialog (`EntryModal`)           | Toggle beside the description                                       |
| Timer composer and timer start dialog | Toggle; the running timer keeps it and the stopped entry gets it    |
| Day log row (`DayLog`)                | Mark on non-billable rows only; the row menu switches it either way |
| Weeks and Months views                | No mark: they show chips and totals, and a click opens the day      |
| Continue, copy day, duplicate week    | Carry the source entry's value                                      |
| Timer split at the weekly cutoff      | Every piece keeps the timer's value                                 |
| Draft autosave                        | Optional field; an older draft without it reads as billable         |
| Declared monthly hours                | No toggle, always billable: the figure is already the client's      |

`TimeEntryForm` already has a `billable` switch, but only its story uses it. The real dialog is
`EntryModal`.

Explanation, on an info button next to the toggle. Tooltip on hover and focus, popover on touch,
because the Radix tooltip does not open on tap:

> **HU:** Kapcsold ki, ha ezt az időt nem számlázzuk ki az ügyfélnek, például betanulásnál, belső
> egyeztetésnél vagy saját hiba javításánál. A munkaidődbe és a díjazásodba ugyanúgy beleszámít. Ha
> nem vagy biztos benne, hagyd bekapcsolva.
>
> **EN:** Turn this off if we don't bill this time to the client, for example onboarding, internal
> meetings or fixing our own mistake. It still counts towards your hours and your pay. If you are not
> sure, leave it on.

### Locks and corrections

- A member can switch it only while the entry is editable. The weekly lock and a submitted timesheet
  close it like every other field.
- An admin can correct it from the report line editor (`saveAdminReportLineEdits`), with a reason, an
  audit row and the usual notification. A correction that changes **only** `billable` is allowed on
  an entry locked by a submitted timesheet, because no amount in that timesheet depends on it. Any
  other change on such an entry stays `ENTRY_LOCKED`.

### Reports

- New filter `billing`: `all` (default) · `billable` · `nonbillable`. It is a URL parameter like the
  others and is carried into the PDF export and stored in `ReportExport.filters`.
- The summary shows billable and non-billable hours separately; non-billable lines carry the mark.
- The export dialog warns when the PDF would contain non-billable hours ("Includes 6.5 non-billable
  hours") and offers to leave them out. The PDF itself never labels a line non-billable, as it may
  go to the client.

### API surfaces

- MCP: optional `billable` on `time_create_entry`, `time_update_entry`, `timer_start` and
  `admin_correct_entry`; `billable` in the entry output; `billing` filter on `admin_report`. An
  omitted value means billable on create and unchanged on update.
- REST: `billable` on each entry of `GET /api/v1/hours`, plus a filter; update `openapi.ts`.

## Part 2: client rates

### Data

```prisma
model ClientRatePeriod {
  // projectAssignmentId, validFrom, validTo (exclusive), hourlyRate Decimal(14,2),
  // currencyCode, note, createdByMemberId, createdAt
}
```

- Belongs to the assignment, so one person can have different rates on two projects.
- A separate table, **not** a use of `AssignmentRatePeriod`. That one is the contractor's own pay: it
  is shown on their `/rates` page and goes into their timesheet amount.
- Same period rules as the existing rates: no overlap, and a new open-ended rate closes the previous
  one. The currency-change-at-month-start rule is not copied; it protects contractor timesheets.
- `Project.billingType`: `HOURLY` (default) or `FIXED_FEE`.
- `ProjectFee`: project, amount, currency, date, note. One row per instalment.

How the two combine:

| Project type | Person has a client rate | Result                                   |
| ------------ | ------------------------ | ---------------------------------------- |
| Hourly       | yes                      | billable hours × rate                    |
| Hourly       | no                       | reported as a missing rate               |
| Fixed fee    | no                       | covered by the fee, no warning           |
| Fixed fee    | yes                      | billable hours × rate, on top of the fee |

### Maintenance

- `/admin/projects`: optional client rate when assigning someone, with "valid from"; billing type and
  fees on the project.
- `/admin/rates?tab=client-rates`: the "Client rates" tab, listing every active assignment with its
  current rate, the next planned change, and the history. A change can be entered ahead of time, which
  replaces the calendar.
- Filters there: missing rate, and unchanged for more than 12 months.
- Admin dashboard: hours last month on hourly projects with no client rate.
- A re-created assignment starts without a rate, so the form offers the person's last client rate on
  that project.
- First load: typed in from the calendar and checked against outgoing invoices.

### Keeping it from members

- Only `src/server/client-billing` reads these tables, and only behind `requireAdminAppMember` /
  `requireAdminAppMemberForAction`.
- Billing type and fees are not sent to member pages either.
- Two guards. `src/server/client-billing/access.test.ts` scans the source and fails when a file
  outside a short list of admin files reads these tables, which covers MCP, REST, reports and PDFs.
  `e2e/authenticated/member/client-rate-privacy.spec.ts` puts a recognisable amount in the member's
  own client rate and looks for it in the pages that member can open.
- Client rates stay out of MCP, including the admin tools, and out of REST. Audit rows may carry the
  amounts, as only admins can open the audit log.
- The admin manual used to call the contractor override a "project-specific billing rate", which
  invited entering the client rate there. The text is corrected; check existing overrides for that
  mistake before launch.

## Part 3: revenue report

A "Revenue" view beside the current reports, admin only, on screen first.

- By person, project and month: billable hours, non-billable hours, revenue, missing-rate hours.
- Fixed-fee projects: fees dated in the period, hours spent, and the resulting effective hourly rate.
- One total per currency, never converted or added together.
- **Includes declared monthly hours.** The existing reports leave them out
  (`buildReportTimeEntryWhere`), so this needs its own query. A declared month sits on its first day
  and uses the rate valid then, or on the person's first day on the project if they joined later in
  the month; a mid-month rate change is flagged.
- Calculated live from the rate history, so a corrected past rate changes past revenue. The audit log
  keeps what it was.

As built (`src/server/client-billing/revenue.ts`, `/admin/reports/revenue`):

- The period is whole months, because a declared month cannot be cut in half. It opens on last month.
- "This year" ends with the current month, so fees planned for later months are not counted yet.
- "Enter the rates" opens the client rates with `since` set to the start of the period, which also lists
  people who left the project long ago.
- A fourth view lists person and project together with the rates used, to check against an invoice.
- Amounts are rounded once per assignment, month and rate, so every view adds up to the same total.
- A project fee belongs to no person: it is not in the person views, and a report filtered by member
  leaves fees out and says so.
- The effective hourly rate is all the project's revenue divided by all its hours, billable or not. It
  is empty without a fee in the period or when the project was paid in two currencies.

## Part 4: margin

`/admin/reports/margin`, the third report tab: revenue, cost and what is left, by project, person and
month, in forints. It has the same months and filters as the revenue report.

- **Contractor cost.** A submitted month costs what its timesheet says. An open one costs the internal
  rate of the day, the project's own rate first. Non-billable hours cost the same as billable ones.
- **Employee cost.** The base salary for every calendar day it is valid, divided by the rule of the
  [QUiCK split](quick-integration.md): a project gets `hours ÷ max(norm hours, all logged hours)`, internal
  projects included. The employer contribution follows the salary, in a column of its own. The running
  month counts salary and norm hours up to today. The hourly rate the employee can see is not used.
- **The rest of a salary** (leave, sick days, time not logged, people who log nothing) counts in the total
  cost, in the row "Salary not on a project", one for each QUiCK cost type. When the type stands for
  exactly one project, it counts on that project. In the person view it is part of the person's cost. A
  report filtered by project leaves the row out and says so.
- **End of a salary.** Somebody who leaves keeps an open salary on record, so it stops at the last day
  of their work schedule or when they are archived. The days between two schedules are not paid.
- **No salary on record.** An employee with hours makes the projects they worked on incomplete. One
  without hours is only named in a note, and the margin is shown without them.
- **Employer contribution and exchange rates** are entered at the bottom of the page: a percentage that
  holds from a month on, and one rate per month and currency for the months in view. Nothing fetches
  them. Both are audited.
- **Incomplete.** Where a client rate, a pay, a contribution or an exchange rate is missing, the row says
  "Incomplete" instead of a margin, because half of the costs would look like a very good margin. The
  page lists what is missing, with links.
- **Fixed-fee projects** are not in the person view and are left out of a report filtered by member: the
  fee belongs to nobody in particular.
- Not counted: bonuses, benefits, overhead, and anything a contractor invoices beyond the timesheet.

Code: `src/server/margin`, the only module that joins client rates with salaries. Its `access.test.ts`
allows only this page and its actions to import it.

## Order

1. **Part 1**, first, because it cannot be recovered afterwards: from 2027-01-05 a closed week can no
   longer be marked by the member. Client rates can be entered backdated at any time.
2. **Part 2**, in the same "Change pay" dialog as the internal rate, then load the current rates.
3. Subcontractor orders and employment contract amendments, from the
   [companion plan](pay-changes-and-contracts.md).
4. **Part 3**.
5. **Part 4**, once the first months of revenue look right.

Each part is its own branch and PR into `develop`. Parts 1 and 2 each carry one migration; both only
add columns and tables. Each part needs HU and EN texts, Storybook coverage for new components, both
themes, the manual and `docs/domain-model.md` updated, and a scenario in `docs/manual-qa-test-plan.md`.

## Tests that matter

- Every path that writes a time entry or timer keeps `billable`: create, edit, timer stop, timer
  switch, cutoff split, copy, duplicate, continue, delete and undo.
- Switching `billable` leaves the contractor's preview, submitted revision and amount unchanged.
- A billable-only admin correction passes on a submitted entry; one that also changes minutes fails.
- The filter gives the same lines on screen, in the PDF and over MCP.
- Revenue on the last day of a rate and the first day of the next; all four rows of the table above.
- The guard test for members, above.
