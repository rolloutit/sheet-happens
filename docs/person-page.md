# Person Page

Date: 2026-12-24 · Status: **implemented**; the open decisions are at the end

`/admin/people/<member id>` answers "show me everything about Lena" on one page. Until now that took
the People drawer, Rates, Payslips or Approvals, Leave and Reports, each filtered by hand or through
`Tab` in the `⌘K` palette. It is an overview: nothing is edited, approved, paid or deleted on it, and
every section leads to the page where that is done.

## 1. Who can open it

Admins only. `requireAdminAppMember` runs before the id is looked at, and `getPersonOverviewForAdmin`
checks again on its own. Anybody else gets the same redirect to `/account-status` for a colleague's id,
for their own and for one that does not exist, so the answer does not tell which ids are real.

For an admin, a malformed or unknown id and an anonymized member give the same 404 page, which says
nothing about who was there. An inactive member has a page: old payslips and invoices often belong to
them.

**An archived member has one too**, with a large notice on top that says so and since when. It shows
them as they left:

- Hours are those of the last month with any, and of the one before.
- Every project counts as ended, and there is no work schedule. The last internal rates stay.
- Only a timesheet that still waits is listed under "Needs attention"; with none, that part is left out.
- There is no link to the edit drawer, the rates or the leave page, which do not list an archived member.
  The notice leads to the archived people on `/admin/people`, where they can be restored.

## 2. What it shows

| Section                 | Content                                                                                                   | For                              | Leads to                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------- |
| Header                  | name, email, profile, role, state, a planned profile change, today's work schedule                        | everybody                        | the edit drawer                       |
| Needs attention         | see §3                                                                                                    | everybody                        | where each is dealt with              |
| Hours                   | this month and the one before: total, by project, the declared part                                       | everybody                        | the month's report, for this person   |
| Projects                | current, then planned, then ended ones with their dates                                                   | everybody                        | the project's drawer                  |
| Internal rate           | today's central rate and the next planned one; for a contractor also the rates of projects with their own | everybody                        | the person's rates                    |
| Timesheets and invoices | the latest 6: stored hours, stored amount, status, newest invoice                                         | contractors, and whoever has any | the review page, the filtered list    |
| Payslips                | the latest 6 months                                                                                       | employees, and whoever has any   | the list filtered to person and month |
| Leave                   | this year's balance, current and upcoming leave, the last 5, with notes                                   | employees, like the leave page   | the filtered leave list               |

Somebody who changed profile sees both kinds of paperwork, as in the palette.

- **A timesheet is shown as it was stored.** Hours and amount come from its current revision; nothing
  is worked out again from time entries. The Hours section above is live, so the two can differ.
- **Looking writes nothing.** Opening a payslip's PDF is logged in the audit log, so the page links to
  the payslip list and never to a file. A test compares the audit log before and after.
- Money and "sick leave" are shown here because the rates, timesheet and leave pages show them to an
  admin. The search still shows neither.

## 3. Needs attention

Each item follows a rule an admin page or reminder already has, and links to where it is solved. Nothing
is stored; the list is worked out on every view.

| Item                                                                        | Asked of                                                       |
| --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| a timesheet to approve, an invoice to review, one to pay                    | everybody, inactive and archived too                           |
| last month's timesheet is missing                                           | active contractors with hours in that month                    |
| last month's payslip is missing                                             | active employees who were employed in that month               |
| last week has a project without hours                                       | whoever the weekly reminder would write to                     |
| a sick note is missing                                                      | leave that ended since the start of last month                 |
| leave not processed yet                                                     | employees                                                      |
| the work schedule needs a review                                            | active employees                                               |
| no vacation allowance for the year                                          | active employees, from 2027, when the allowance starts to bind |
| no internal rate                                                            | active people, unless every current project has its own        |
| an order is missing, unsigned or shows another rate                         | active contractors                                             |
| a contract amendment is missing, a draft, unsigned or states another amount | active employees, one line for each current or planned salary  |

## 4. What it leaves out, and why

- **Client rates and project fees.** They are what the client pays, not what the member is paid, and only
  `src/server/client-billing` reads them.
- **Base salaries.** Since #84 an employee also has a gross monthly salary, apart from the internal hourly
  rate shown here. The amount is only on `/admin/rates`. A contract amendment that is not in order is
  among the items of §3, by the rule of that page: the app compares the salaries entered in it with the
  amendments made in or uploaded to it, so one that exists only on paper counts as missing. The first
  salary on record needs none.
- **Notes on rates.** Leave notes are shown: the leave page shows them to an admin as well.
- **Forms.** The edit drawer stays at `/admin/people?member=<id>`; `Back` returns from it to the page.
- **Sessions, tokens, audit log.** These concern the account, not the work.

## 5. Where it opens from

- `⌘K`: `Enter` on a person opens the page. `Tab` lists `Overview` and `Edit details` first, then the
  filtered lists (`universal-search.md` §2). An archived person is found too, marked, without the edit
  drawer and the lists that do not know them.
- `/admin/people`: the name is a link. The pencil still opens the drawer. An
  anonymized row has no link.

## 6. In the code

- `src/server/users/person-overview.ts` gathers it through the queries of the existing pages.
  `listAttention` holds §3 and is a pure function.
- `src/lib/person-links.ts` holds every address about one person, shared with the search.
- `app/admin/people/[memberId]/` has the page, the view and the 404.
- `listMemberRatesForAdmin` and `listAssignmentRatesForAdmin` take an optional `memberId`.

No migration, no new dependency.

## 7. Decisions to confirm

1. The person row in the search opens this page instead of the edit drawer.
2. ~~An archived member has no page.~~ **Decided 2026-12-24:** they have one, marked on top (§1).
3. ~~Leave notes are left out.~~ **Decided 2026-12-24:** an admin sees them here. The member reads their own on
   `/leave`; this page stays for admins only.
4. A missing timesheet is mentioned only when the month has hours. The dashboard also counts an
   assignment without any.
5. A contractor who used to be an employee has no Leave section, as they are not on the leave page.
6. An employee's base salary is only on the rates page. **Decided 2026-12-24**: a contract amendment that
   is not in order is named here as well, without the amount.
