# Universal Search (`⌘K`)

Date: 2026-12-23 · Status: **steps 1 to 5 implemented** (pages, functions, data,
everyone's texts, file contents, drill-in, recent items and the manual), quick add from step 6,
scans and good photos (`ocr.md`, 2026-12-24) and the person page (`person-page.md`, 2026-12-24); hard
photos are not decided yet

One field, on every page, that finds a person, an assignment, a project, a payslip, a timesheet or an
invoice, and also runs a function ("invite member", "start timer").

## 1. Where it stood before

Before step 1; kept as the reason for the design.

- The header pill ("Ugrás bárhová...") is **disabled** and badged "Hamarosan" on every page:
  `AppShell` renders it so unless `onCommand` is passed, and no page passes it.
- `⌘K` works on `/time` only (`app/time/TimeCommandPalette.tsx`): today, view switch, new entry,
  timer, shortcut sheet. No data, no navigation.
- `layout/CommandPalette` is a list of buttons: no arrow keys or Enter, no accent folding
  (`kovacs` misses `Kovács`), and the previous query is still there on reopening. `ui/Command` (cmdk)
  already solves the first two.
- No plan existed. Earlier mentions: `time-view-redesign.md` §8 (time commands),
  `time-entry-suggestions.md` Q1 (quick add from `⌘K`), `database-schema.md` ("trigram or lower-name
  search can be added later for global search").

## 2. How it behaves

**Opening.** `⌘K` / `Ctrl+K` anywhere inside the signed-in shell, including from a text field; the
header pill; a search icon in the header on phones, where the pill is hidden. The key hint reads
`⌘K` or `Ctrl K` by platform.

**Empty field.** Recently opened items (up to 5), then the actions of the current page, then the most
useful global actions.

**Typing.** Pages and actions match instantly in the browser. Data arrives from the server after a
short debounce, into its own groups below, so a row never moves under the cursor. At most 5 rows per
group, with "Show all" leading to the filtered admin list where one exists.

**Keys.** `↑ ↓` move, `Enter` opens, `⌘Enter` opens in a new tab, `Tab` drills into a person or
project, `Backspace` on an empty field steps back out, `Esc` closes.

**Over an open dialog or drawer `⌘K` does nothing.** Leaving for another page from there would throw
away whatever was being typed.

**Every word must match, in any order**, against everything known about the item, in both languages:

| Typed                 | Finds                                               |
| --------------------- | --------------------------------------------------- |
| `kovacs`              | Kovács Lena, their assignments and recent documents |
| `lena bérjegyzék nov` | Lena's November payslip                             |
| `atlas lena`          | Lena's assignment on Atlas                          |
| `novemberi timesheet` | November timesheets                                 |
| `INV-2026-014`        | the timesheet that carries that invoice             |
| `meghívás` / `invite` | the "Invite member" action                          |
| `szabi` / `vacation`  | "Record leave" and the leave pages                  |

Hungarian endings are tolerated by one small rule: a typed word also matches a known word of at least
4 letters that it starts with, if at most 3 letters are left over (`novemberi`, `bérjegyzéke`,
`Lenának`).

**Drill-in.** `Tab` on a person lists what belongs to them: the overview page, the edit drawer, rates,
payslips or timesheets (by profile, and both for somebody who changed it), leave, this month's report,
and the projects they are assigned to. On a project: details, this month's report and its people. The
overview gathers everything about one person (`person-page.md`), and is also what `Enter` opens; the
rest are existing pages with an existing filter. For an archived person only the overview and the
payslips or timesheets are listed: the other pages do not know them.

- A person or project in such a list can be stepped into as well, to any depth. `Backspace` in the empty
  field goes back one level and restores what was typed there.
- Typing inside only filters that list; it does not search.
- An assignment that has ended is last, marked `inactive`.
- `Tab` keeps its usual meaning on every other row. With a mouse or a finger, the arrow at the end of
  the row steps in and the name beside the field leads back.
- Admins only, since only they find people and projects.

**Recent items.** The records opened from the palette, the newest first and selected, so `⌘K` `Enter`
reopens the last one. Each says what it is, because they are of every kind. Opening Lena's rates from
inside Lena remembers Lena. Pages, functions and time entries are not remembered: the first two are in
the list anyway, and a row of time entries has no id, only its text.

**Quick add.** A line that starts with a time logs it: `2h30 atlas code review`, `Enter`, saved. The
row says what will be saved (description, time, project, day), and the message after it has an undo.

- The order is time, project, description. A time needs a unit, a colon or a decimal (`2h30`, `45m`,
  `2 óra`, `2:30`, `1.5`); a bare `8` stays an ordinary search.
- `2h 30` is two and a half hours, `2h 3 bugs` two hours: apart and without a unit only fives count.
- The project is found by the beginning of its words, among the ones the member can log on that day.
  Each project that fits is a row: more words of the name first, then the one used last. Somebody with
  a single project need not name it.
- The description is saved as typed, in the member's own earlier spelling if only case or accents
  differ. Earlier descriptions that begin the same way come below it.
- Today, or a day beside the time or at the very end: `tegnap`, `monday`, `12.21` (month, day),
  `2026-12-21`. A weekday or a date without a year is the last one. Elsewhere in the line such a word
  belongs to the description ("monday standup").
- When something is missing or the day is closed (submitted month, weekly lock, leave, future), a
  disabled row says so, while the text can still be changed.
- Always the member's own time, for admins too, and billable, like a new entry on `/time`.

## 3. What is searchable, and where it leads

**Everyone, own data only.** An admin gets these too, for their own records.

| Item             | Who         | Matches on                                                         | Opens                                           | Link today |
| ---------------- | ----------- | ------------------------------------------------------------------ | ----------------------------------------------- | ---------- |
| Time entry       | everyone    | its description, project name, month; a monthly figure by its note | `/time?view=days&day=…` (monthly: `view=weeks`) | yes        |
| Leave            | employee    | its note, month, "szabadság" / "betegszabadság"                    | `/leave?month=…&leave=<id>`, details dialog     | **new**    |
| Payslip          | employee    | month                                                              | `/payslips?year=…`                              | yes        |
| Timesheet        | contractor  | month, status, rejection reason                                    | `/timesheets?month=…`                           | yes        |
| Invoice          | contractor  | invoice number, month, status, rejection reason                    | `/timesheets?month=…`                           | yes        |
| Page, function   | by role     | name and synonyms                                                  | the page, or its form                           | yes        |
| Settings section | by role     | name and synonyms                                                  | `/settings?section=…`                           | yes        |
| Manual topic     | by audience | title and summary, always below the data                           | `/help?tab=manual#<topic>`                      | **new**    |

A member's own uploaded files and payslips match on their content too (§6).

**Admin only, everyone's data.** An admin can search **every text in the app**, whoever wrote it.

| Item             | Matches on, besides names and months                                                       | Opens                                         | Link today |
| ---------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------- | ---------- |
| Person           | email, reopening reasons, profile change reasons                                           | `/admin/people/<id>`, the person page         | **new**    |
| Project          | notes                                                                                      | `/admin/projects?project=<id>`, detail drawer | **new**    |
| Project group    | description                                                                                | `/admin/projects?manageGroup=<id>`            | **new**    |
| Assignment       | notes                                                                                      | the project drawer                            | **new**    |
| Rates of someone | rate notes                                                                                 | `/admin/rates?member=<id>`                    | **new**    |
| Time entry       | description, admin modification reason                                                     | `/admin/reports` for that member and day      | yes        |
| Declared hours   | note, admin modification reason, content of the proof                                      | `/admin/declared-hours?month=…`               | yes        |
| Payslip          | file name and content                                                                      | `/admin/payslips?employeeMemberId=…&month=…`  | yes        |
| Timesheet        | rejection, unlock and correction reasons                                                   | `/admin/timesheets/<id>`                      | yes        |
| Invoice          | invoice number, rejection reason, file name and content                                    | its timesheet                                 | yes        |
| Leave            | note, file name and content of the sick note                                               | `/admin/leave?member=…&month=…&hr=all`        | yes        |
| Leave allowance  | note, year (last, this and next: what the page can show)                                   | `/admin/leave?member=…&year=…&hr=all`         | yes        |
| Exported report  | title, period                                                                              | `/admin/reports` with the filters it had      | yes        |
| Attendance sent  | subject, months, recipients                                                                | `/admin/attendance?year=…&months=…`           | yes        |
| Audit log        | not mixed into the results: a last row "Search the audit log for …" carries the query over | `/admin/audit?q=…`                            | yes        |

**Not searchable by anyone:** deleted records and files; passwords, tokens, passkeys and sessions;
other people's unsaved drafts and personal notifications; the subject and recipients of a sick-note
send; the note on a week marked as inactive. An admin has no page for these either.

**Not searched yet:** the notes on client rates and project fees. Only `src/server/client-billing` may
read those tables (`client-rates-and-billable-hours.md`), so a provider for them belongs there.

**Repeated entries are one row.** The same description on the same project is grouped, whatever its
case and accents: "Code review · Atlas · 12× · last on 18 December", opening the latest day. A daily
standup must not fill the list. An admin gets one row per person.

**A project is not a separate result for non-admins.** They have no project page; typing its name
finds their own entries on it.

**Left out for non-admins**, on purpose: colleagues and their absences, notes an admin wrote on an
assignment, project or rate (their pages do not show these either), rate amounts, notifications, and
the names of API tokens and connected apps.

The **new** links are one search param each, in the shape `?new=member` already uses, except the person's,
which is a page. The drawer must
load its record by id, because the lists are paged and the row may not be on the current page.

**Actions**: invite member, new project, new group, bulk assignment, record leave and start timer
already open from a URL (`?new=…`). New time entry, stop timer, theme, language and sign-out call
existing handlers. The palette **opens** forms and never approves, deletes, sends or marks paid
directly: those stay on their page, with their confirmation. The one thing it saves is the member's own
time entry, which can be undone (§2, "Quick add").

## 4. Privacy rules

1. The server decides the scope from the session, never from the request. A non-admin query is bound
   to the member's own id in the `where`, as in `queries.ts`. Hiding a row in the UI is not a boundary.
2. **Non-admins find only their own data.** No colleague, no colleague's absence, although the leave
   calendar shows those. A field is searchable only if the member's own pages already show it.
3. Result rows show **no money** (rate, invoice amount) and never say that a leave is **sick leave**.
   The palette is what gets opened during screen sharing. The page behind the row shows both. A hit in
   a leave note says "found in the note" and does not quote it.
4. **Admins search all text, including other people's** entry descriptions, leave notes and file
   contents (decided 2026-12-23). A hit in a payslip or a sick note says "found in the file" and does
   not quote it, for the same screen-sharing reason as above.
5. A payslip result opens the filtered list, not the PDF. Opening the PDF is audited
   (`payslip.previewed`), and arrowing through search results must not write that.
6. The query travels in a POST body, not a URL, so names stay out of access logs. It is not stored.
7. Recent items live in `localStorage` as type + id, keyed by member. Titles are resolved again on
   the server, so lost access or a rename takes effect at once. Cleared on sign-out. An id proves
   nothing: it is looked up among what the same provider gives this viewer, so somebody else's gives no
   row.

## 5. Architecture

**Server: `src/server/search`.** A registry of providers, like the MCP toolsets:

```ts
type SearchProvider = {
  type: SearchResultType;
  isAvailable: (viewer: SearchViewer) => boolean;
  moreHref?: (matches: SearchDocument[], query: string) => string | null;
} & (
  | { load: (context, db) => Promise<SearchDocument[]> } // a short list, matched in Node
  | { find: (context, db) => Promise<{ total; ranked }> } // matched in Postgres
);
// SearchContext: viewer, locale, translator
// SearchDocument: id, title, subtitle, badge, href, words[], notes[], dormant, date
```

- Providers read narrow `select`s. One shared, pure function folds, matches and ranks. A new entity is
  one provider and one line in the registry.
- `moreHref` is the "Open all … in the list" row. It is offered only when a filter of that list holds
  every match: the lists' own text filters take a phrase literally, so "lena december" would open an
  empty one. The heading says "first 5 of 23" either way.
- `isAdmin` means the admin pages' own check, authenticator app included. An admin without one finds
  only their own data.
- **Two ways to match, one result.** Short lists (people, projects, groups, assignments, payslips,
  timesheets, invoices, leave, declared months, exports) are read live and matched in Node with
  `scoreMatch` (`src/lib/search-match.ts`), the matcher step 1 already uses. What grows without limit
  (everyone's time entries, file text) is matched in Postgres.
- **Postgres side:** one migration adds the `pg_trgm` extension, an immutable `fold_text()` SQL
  function that must agree with `foldForSearch`, and GIN trigram indexes on the folded description and
  correction reason of a time entry. The extension ships with PostgreSQL and a database owner may
  create it, like `citext` and `pgcrypto` today. `unaccent` was planned and is not used: it turns `ł`
  into `l` and `ß` into `ss`, which the browser's folding does not. `fold_text()` needs PostgreSQL 17
  or newer (`pg_c_utf8`).
- **The time entry query** (`src/server/search/time-entries.ts`) repeats the rules and scores of
  `scoreMatch` in SQL. Projects, months and people are few, so their words are matched in Node and
  reach the query as ids. The Hungarian-ending rule becomes a few shortened variants of the typed word.
  `pnpm test:db` runs the query and `scoreMatch` over the same entries and expects the same rows,
  counts and scores; CI runs it before the e2e suite.
- **Nothing but file text is copied.** Entries, notes and reasons are searched where they live, so an
  edit, a delete or a lost permission shows at once and no index can drift from the data.
- No separate search engine: a second service to run, secure and keep in sync, for a volume Postgres
  handles easily.
- Ranking: start of word before middle of word, title before other fields, active before inactive or
  archived, newer month before older.

**Transport: `POST /api/search`.** A route handler rather than a Server Action: Next runs a client's
Server Actions one after another, and typing needs to cancel the previous request (`AbortController`).
Guard: `requireActiveAppMemberForAction`; Zod-validated; `Cache-Control: private, no-store`; limited
per member with the existing sliding-window limiter.

The same route answers three questions, all from the session's viewer: `{ query }` (`searchData`),
`{ records }`, the rows of up to 10 remembered ids (`findRecords`, which asks the providers of those
types only), and `{ inside }`, what belongs to a person or a project (`lookInside`).

**Client.**

- `CommandPalette` is rebuilt on `ui/Command` with cmdk's own filter off: the server ranks data, the
  shared function ranks commands.
- It is mounted once, inside `AppShell`, which already knows role and profile and is absent from the
  sign-in screens. The nav list moves out of `AppShell.tsx` so the sidebar and the palette share it.
- Pages are Server Components and cannot pass callbacks to the shell, which is why `/time` has its own
  palette. `AppShell` therefore provides a context, and a page's client component calls
  `useRegisterCommands(...)`. `/time` moves to it and `TimeCommandPalette` is deleted, so there is one
  `⌘K` everywhere.

**i18n.** Labels in `hu.json` and `en.json`. Synonyms (`szabi`, `fizetési papír`, `payslip`) are never
shown, so they live in one bilingual table in `AppShell/shell-commands.ts`: both languages always match
whichever is active, and a test checks that every command is found by its name in the other one.

**Quick add** is not a provider: nothing is searched. `src/lib/quick-entry.ts` reads the line,
`src/server/time-tracking/quick-entry.ts` finds the member's projects and what would stop the save, and
the endpoint returns the rows as `entries` beside the `groups`. It only reads. Saving is the
`createTimeEntryAction` of `/time`, handed to the shell by `QuickEntryProvider` in the root layout, so
`createTimeEntry` checks every rule again and writes the audit log. The whole line is sent (up to 1200
characters), because a description must not lose its end; only the first 120 are searched for.

## 6. File contents

**What is read.**

| File                            | Type           | Content indexed                                                     |
| ------------------------------- | -------------- | ------------------------------------------------------------------- |
| Payslip                         | PDF            | yes, with identifiers masked (below)                                |
| Contractor invoice              | PDF            | yes                                                                 |
| Hours proof                     | PDF            | yes                                                                 |
| Sick note                       | PDF, PNG, JPEG | yes, without any number                                             |
| Report PDF, attendance workbook | PDF, XLSX      | no: generated from data that is already searchable; title is enough |

**Where it goes.** One table, `document_texts`: document id, status (`READY`, `NO_TEXT`, `FAILED`),
words, extractor version, attempts, error. A GIN trigram index on the words. What is stored is not the
text but its **distinct words, folded and in alphabetical order**. That is all a word-by-word search
needs, and nobody can read a payslip out of the table or a backup.

**How it is filled.** A background job in the app, beside the notification scheduler but with its own
loop and advisory lock, so a slow PDF cannot delay reminders:

1. Pick the newest live document that has no `document_texts` row, or one from an older extractor
   version, or one that failed over an hour ago.
2. Fetch the file from object storage, extract its text with `unpdf` (already a dependency, already
   used for payslips) in a worker thread, with limits on time, memory, pages and text length. The
   thread gets none of the app's environment variables. The attempt is counted before the file is read,
   so one that takes the app down with it is not tried forever.
   A scanned page or a photo is read by Tesseract (`ocr.md`).
3. Mask, fold, store. A file that fails three times is left alone and counted on `/admin/system`. One
   that needs a password is `NO_TEXT`.

`FILE_INDEX_DISABLED=true` turns the job off. The code is in `src/server/search/files`.

One query is therefore the queue, the retry and the **backfill**: files uploaded before the feature are
simply the first ones without a row. The upload paths do not change and an upload never waits. A new
file is findable shortly after. Each file is read once; a search never opens a file.

**Who finds what.** `findInFiles` is the only reader of the table. Each provider asks it for one kind
of file and says whose: a member's providers pass their own id, which binds the query to the files they
own, and only the admin providers may pass `"everyone"`. The provider's own query is bound as well, so
a file has to pass both. The database answers with document ids and the typed words each file holds,
never with anything else from the file. Those words count together with the row's own: "lena parking"
finds Lena's invoice with a parking fee in it.

**How it stays correct.**

- A search always joins the live document and its owning record, so a deleted or replaced file, or
  one the viewer may not open, is out at once. The job then deletes the leftover text.
- **Anonymizing a member deletes the text of their files**, and the job skips those files from then
  on. Payslips and invoices outlive anonymization, and a searchable name would undo it
  (`docs/domain-model.md`).

**Payslips reverse an earlier decision** (agreed 2026-12-23). `leave-allowance-timesheet-export.md`
says tax id, salary and address are never read out of the parser. Indexing puts a second copy of the
payslip's words in the database and its backups, so the **tax id, TAJ number and bank account are masked
before storing**, and nobody can search for them. Written in groups
they are recognized by their check digit, and any eight digits in a row go, whatever they are. **Of a sick
note no number is stored at all**: it carries the TAJ number and is often a scan, where a misread digit
breaks the check. Salary and address become searchable, by admins and
by the employee. That document is updated in the same PR as the feature. The leave parser itself does
not change.

**Scans and photos** are read on our own server (Tesseract, Hungarian + English), not in a cloud service:
sick notes are health data. What it can and cannot read, and its limits, are in `ocr.md`.

## 7. Delivery

Each step is one PR into `develop` and useful alone.

1. **Working palette everywhere (M).** Done. Rebuild on cmdk, shell mount, `/time` moved over, pages,
   settings sections and actions. The pill comes alive, phone entry added. No server work.
2. **Data search (L).** Done. `src/server/search`, the endpoint, the new links; people, projects, groups,
   assignments, payslips, timesheets, invoices, leave with own notes. Non-admins get their own share of
   these in the same step. An archived project opens its drawer read-only.
3. **Everyone's texts (M).** Done. The migration; time entries, own for members and all for admins, with
   grouping; declared months, allowances and exports; the remaining notes and reasons.
4. **File contents (L).** Done. `document_texts`, the background job, the backfill, `/admin/system` counts,
   the anonymization hook.
5. **Comfort (M).** Done. Drill-in, recent items, manual topics.
6. **Quick add (M).** Done. `2h30 atlas code review` logs time (`time-entry-suggestions.md` Q1).
7. **Scans and photos.** Good ones are done; hard photos are decided later (`ocr.md` §6).
8. **Person page (M).** Done 2026-12-24. One read-only page about a member (`person-page.md`), and the
   target of a person in the search.

**Tests.** Unit: matching, endings, ranking. Per provider: a member never receives another member's
row or file text, an employee gets no timesheets, a contractor no payslips, rows carry no amount, no
"sick" and no quote from a leave note, payslip or sick note. Files: scanned, damaged and
password-protected PDFs, retry limit, deletion, replacement, anonymization, masking.
Route: 401, 403, 429, bad input. Storybook `play`: keyboard, loading, empty, error, both themes,
phone. Files on a real Postgres (`pnpm test:db`): every member looks for a word of every other member's
files, and tries to open each of their files by its id. E2E: a member tries the addresses that work
for an admin; `⌘K` → frozen-week project → drawer opens, under both roles. Plus HU/EN strings and a
scenario in `manual-qa-test-plan.md`.

## 8. Decisions

Decided 2026-12-23:

1. ~~A person result opens the existing edit drawer. No person page for now.~~ **Replaced on 2026-12-24:**
   a person result opens the person page, `/admin/people/<id>`. The edit drawer keeps its address and
   is one step away, on the page and under `Tab`.
2. **Inactive people and archived projects are found**, ranked last, with a badge: old payslips and
   invoices often belong to them. **Archived people too, since 2026-12-24**: the person is found and
   their page leads on to their paperwork, but their payslips, timesheets and hours are not results of
   their own. Anonymized people and deleted projects never appear.
3. **Non-admins cannot search colleagues**, only their own data, including text they wrote: entry
   descriptions and leave notes.
4. Contractors also find their timesheets and invoices by the rejection reason an admin wrote to them.
5. **Admins search every text**, other people's included, and file contents.
6. **Payslip contents are indexed with the tax id, TAJ number and bank account masked** (§6).
7. **Files: an admin finds all of them, everyone else strictly their own**, with tests that a member
   cannot reach another's data or files.
8. **Quick add saves at once**, with an undo, instead of opening the filled-in form. It takes today or
   a typed day, in Hungarian and English.
