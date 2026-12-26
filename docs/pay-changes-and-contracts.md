# Pay Changes And Contract Documents

Date: 2026-12-23 · Status: steps 1 (the dialog), 2 (the order) and 3 (the
amendment) built · Companion to
[client rates and billable hours](client-rates-and-billable-hours.md)

## Why

When someone's pay changes, an admin edits last year's Word file by hand, and the rate in the app is
a separate step. This joins them: one place to enter the change, and a document made from it.

- **Contractor:** a subcontractor order (megrendelő) for one project, in Hungarian and English.
- **Employee:** an amendment to the employment contract (munkaszerződés-módosítás), Hungarian only.

The layouts follow three signed samples supplied by the company. **This repository is public:** the
samples, and any real name, address, identifier, amount or client name, never go into code, tests,
fixtures, stories or docs.

## Entering a change

One "Change pay" dialog, opened from `/admin/rates`, `/admin/projects` and `/admin/people`.

| Field            | Contractor                                                | Employee                                   |
| ---------------- | --------------------------------------------------------- | ------------------------------------------ |
| Scope            | One project, or the default rate                          | The person                                 |
| New internal pay | Hourly rate and currency                                  | Gross monthly base salary                  |
| Effective from   | Any date the existing rate rules accept                   | Any date                                   |
| Client rate      | Optional, with its own date; only when a project is named | Per project, optional                      |
| Then             | Create order · Upload signed order · Neither              | Create amendment · Upload signed · Neither |

- A contractor's project rate is the existing `AssignmentRatePeriod`, the default rate the existing
  `MemberDefaultRatePeriod`. All current rules stay: no overlap, a submitted month cannot change, a
  new currency starts on the first of a month.
- Changing the default rate lists the projects it affects and offers an order for each.
- The rate applies from its date whether or not the document is signed. Unsigned documents are listed
  as open work instead of blocking the rate.
- **The client rate never reaches a document.** The document builder's input type has no field for it,
  and a test enters a recognisable client rate and looks for it in every generated file.

### Employee salary

New `BaseSalaryPeriod`: member, gross monthly amount, currency, valid from/to, note, author. Admin
only. It is separate from the employee's internal hourly rate, which that employee can see on
`/rates` and which this does not change by itself. It also supplies the employee cost that the margin
report was missing.

After a change the app offers the missing documents (create, upload or not now): an order for each
affected project of a contractor, the amendment of an employee.

## Data the documents need

Asked for once, in a form that shows **only what is missing**, then kept. Two parts of that form are folded
up, with a note when something in them is blank: our own company, which is always there to look at and is
otherwise edited on Settings → Company details, and the standard terms (hand-over, duration, expected hours,
penalty, other terms).

| Belongs to           | Fields                                                                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Company (one record) | Legal name, seat, registration number, tax number, representative and title, contact name and email, place of signing                                |
| Contractor           | Business name, seat, registration number (optional), tax number, contact name and email, framework contract date, "+ VAT" or not, preferred language |
| Employee             | Legal name, place and date of birth, mother's name, social security number (TAJ), tax identifier, original contract date                             |
| Project (HU and EN)  | Name on the order, client's legal name, task, list of services, hand-over, duration, expected hours, penalty clause, other terms                     |

- The contractor's business name and contact name are two fields: they differ in one sample.
- Already known and only offered as defaults: member name and email, employer name from
  `PayrollSettings`, contract date from the first `EmploymentSchedule`, logo from `ORG_LOGO_PDF_PATH`.
- A contractor's business name, seat and tax number are offered from the QUiCK partner they are paired with
  (`docs/quick-integration.md`). QUiCK is asked only while one of the three is missing. When it does not
  answer within 8 seconds, only the name kept with the pairing is offered.
- The task and the services have a default text too (`DEFAULT_PROJECT_TERMS`), one item per line.
- Project terms are the starting text for a new person. The next order for the same person and project
  starts from their last one, with the rate and the dates replaced.
- Preferred language is a setting, not nationality: it only decides which tab opens first.
- Contract wording is kept in the database, with neutral defaults in the code.

### Protecting the employee identifiers

- Own table (`EmployeeLegalProfile`), read by one module, admin only.
- Masked on screen until asked for. The audit log records that a field changed, never its value.
- Never in MCP, REST, reports, notifications or error logs.
- Not encrypted separately: payslips with the same data are already in the same storage.
- Deleted, with the contractor's profile and all drafts, when a member is anonymized. Finished and
  signed documents stay as records for **5 years** (accountant, 2026-12-23), counted from the end of the
  year in which the contract ended. Employment that began before 2025 stays outside this: the app
  already never offers those people for erasure, because pension rules need their records.

## The documents

### Subcontractor order

Title with a reference, the two parties side by side, then a two-column table: framework contract,
contacts, project, duration, task, services, hand-over, fee, expected hours, penalty, other terms,
date; two signature blocks.

Two changes to the samples:

- **The fee says when it starts and what it replaces.** The samples carry only the date of the order,
  which is not enough for a rate change. Example: "40 EUR/óra + áfa, 2027.02.01-től; a korábbi
  35 EUR/óra helyébe lép."
- **Amounts are formatted per language by `Intl`.** One sample writes a forint amount with a comma as
  the thousands separator. In Hungarian a comma is the decimal sign, so it can be read as a thousand
  times less.

Hungarian and English are always both made, as two files from the same data. The English one says
the Hungarian version prevails (approved by the lawyer, 2026-12-23).

### Employment contract amendment

Employer and employee tables, the clause with the old and new salary, the new one also in words, the
effective date, the unchanged-terms clause, three copies, place and date, two signatures. The amount in
words needs a small Hungarian number writer with its own tests.

The old salary comes from `BaseSalaryPeriod`. The first time there is none, so the form asks for it
and stores it as the earlier period.

### The first base salary, from the payslips

Built 2026-12-26. When an employee has no salary on record, the salaries tab offers to fill it in from the
payslips. One dialog lists everybody, and an admin corrects and saves it in one step.

- **Amount:** the line "Besorolási bér (Ft/hó)", which is the contracted salary. "Összes járandóság" is
  not used, because it has bonuses in it and is lower after a sick week.
- **First day:** the day a payslip was uploaded says nothing, its month does. The payslips are read back
  to the first month with this amount. If the month before states another one, the salary changed then.
  If not, it may have started earlier, and the dialog says so. Somebody hired in that month gets the
  first day of their work schedule.
- **A raise:** only the present salary is saved, so the list says that no amendment is needed until the
  earlier one is added under Manage. The dialog says so in the row of everybody it knows a raise of.
- **No guess:** if the latest payslip cannot be read, no older one is taken instead.
- **Unpaid leave:** if nothing was paid of the salary in the latest month, the person is not ticked,
  because the margin report would count a cost that is not there.

## Editing before download

An admin page shows the document as an A4 sheet, and every text on it can be edited in place: click a
cell or paragraph and type. Rows and list items can be added, removed and reordered.

- **Linked values** (amount, currency, effective date, old amount) appear as locked chips. They are
  changed in the pay change, so the paper and the system cannot say different things.
- Contractor: Hungarian and English tabs. Text edited in one language marks the other "check the
  translation". Nothing is translated automatically.
- Missing data shows as a highlighted gap; clicking it opens the form for that field. Downloading is
  refused while a required gap remains.
- "Keep for next time" on an edited project text saves it to the project's terms.
- Autosaved as a draft, a second after the last change. Every save names the revision it started from,
  so a second open editor is told about the conflict instead of overwriting.
- Download as **Word (.docx)**, still editable, or **PDF**. Downloading freezes that version; a later
  edit makes a new one.

### How it is built

The document is stored as typed blocks (`parties`, `fieldTable`, `paragraph`, `numberedList`,
`signatures`) holding plain text, bold and bullets. The same blocks feed three outputs:

| Output | Made by                                                                  |
| ------ | ------------------------------------------------------------------------ |
| Editor | React, one component per block                                           |
| PDF    | A new Typst template reading the blocks as JSON, as the reports do       |
| Word   | The `docx` package (MIT, 9.x): **a new dependency, approved 2026-12-23** |

Not a general rich-text editor such as Tiptap: both documents have a fixed structure, and free HTML
would have to be converted to Word and to Typst, with layout lost on the way. Anything unusual can be
done in the downloaded Word file.

## Documents and signatures

`ContractDocument`: type, member, project assignment (orders only), the pay period it belongs to,
version, blocks per language, status, author. Statuses: draft → downloaded → signed, or void.

- Upload the signed PDF to a generated document, or upload an existing order or amendment with no
  generated one behind it. On upload the admin confirms that its amount and date match the system,
  because the Word file may have been edited after download.
- New `DocumentType` values `SUBCONTRACTOR_ORDER` and `EMPLOYMENT_AMENDMENT`: private storage, short
  signed links, admin only, every download audited.
- `/admin/rates` shows each person's current pay, next change, and whether its document is missing,
  unsigned or signed.

As built for orders:

- The documents live in `src/server/contracts`; the admin pages in `app/admin/contracts` and the
  `Orders` tab of `/admin/rates` (`?tab=orders`). The module never reads `src/server/client-billing`.
- An order belongs to an assignment and the first day of a pay. A pay that changes under a draft
  updates the locked values; if that pay is gone, the draft is marked and cannot be finished.
- `Finish` freezes the text, and only a finished order can be downloaded. Files are made on request
  from the frozen text, so there is no stored copy to go stale.
- A finished order can be made void until a signed copy is uploaded. A new version replaces it once
  that one is finished.
- Removing a wrong signed copy returns the order to "not signed", or to "missing" when there was no
  generated text behind it.

As built for amendments:

- Same module, page and life as an order; what differs is in `KindRules` (`src/server/contracts/kind.ts`).
  The salaries are in `src/server/salaries`.
- The `Base salaries and amendments` tab of `/admin/rates` (`?tab=salaries`) lists every employee, also
  the ones whose salary nobody has entered. The first salary on record shows as "not needed": there is nothing to amend.
- `Change pay` asks for the earlier salary only while nothing is known from before the chosen day. It
  can also be added later, and a mistyped salary removed, under `Manage`.
- TAJ and tax identifier are checked by their check digit on entry and masked once saved.
- The employee's name is offered with the family name first, because the paper is Hungarian.

The two documents that end an employment are described in
[ending an employment](employment-termination.md).

Not included: electronic signing, sending documents by email, showing them to the member, and other
contract types.

## Order

After the billable toggle (part 1 of the companion plan):

1. "Change pay" dialog with the internal and the client rate together (with part 2 of that plan).
2. Company, contractor and project data; order generator, editor, Word and PDF; signed upload.
3. Base salary history, employee data, contract amendment.
4. Revenue report, then margin.

Steps 1–3 are one PR and one additive migration each.

## Tests that matter

- The client rate is in no document, in either language or format.
- Word and PDF carry the same text as the editor, in both languages, including ő and ű.
- A linked value cannot be edited, and a changed rate updates the open draft but not a downloaded
  version.
- The form asks only for missing fields, and the next change asks for none.
- Hungarian amounts in words: 345 000, 1 000 000, 1 250 000 and 2 002 000, among others.
- TAJ and tax identifier are absent from audit rows, logs, MCP and REST; anonymization deletes them.
- Members get "not found" for every document address.
