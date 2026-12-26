# QUiCK Integration

Date: 2026-12-24 · Status: All five steps are built. Nothing has been written to QUiCK yet

This repository is public. Names, amounts, identifiers from QUiCK and the API token never go into this
file, the seed or the tests.

## Why

Accepted contractor invoices and employees' payslips are entered in QUiCK by hand, and each is split over
cost types (_költségtípus_, one per client project) from the hours logged here. That takes hours every
month, some invoices are entered weeks late or not at all, and the same rule is not applied to everybody.
Until step 2 the margin report divided salaries by another rule, so the two never agreed on what a project
costs.

## Decisions

| Question                          | Decision                                                                          |
| --------------------------------- | --------------------------------------------------------------------------------- |
| What decides the split            | Logged hours, for everybody. No fixed percentages per person                      |
| A project QUiCK does not know yet | The integration creates it there as a cost type                                   |
| Salary of people who log nothing  | A cost type set per person, chosen from QUiCK's own list or created as new        |
| The margin report                 | Divides salaries by the same rule as the QUiCK split, instead of its own (step 2) |

Assumed until said otherwise:

- Hours count to the minute, not rounded to quarter hours.
- Hours on internal projects go to one shared internal cost type.
- Checking an invoice in QUiCK and paying it stay with a person.

## The split

**Contractor.** The submitted timesheet's snapshot lines, summed by project. Never live entries. Amounts
are rounded on the running sum, so the lines add up to the timesheet's total.

**Employee.** For each project:

```text
project share = gross salary × hours on the project ÷ max(norm hours, all logged hours)
```

- Norm hours are the working days of the month in the person's own work schedule, without public holidays
  and without days before they joined or after they left. Paid leave stays in the norm.
- The larger of the two is the divisor, so a part-timer who logs more than their schedule never gets a
  split above their gross salary.
- What is left (leave, sick days, time not logged) is the **rest**. It goes to the person's own cost type
  for the rest, which is the general salary type unless an admin sets another one. It is worked out last,
  so the lines add up to the gross salary.
- Somebody who works for one client and logs nothing is therefore booked on that client in full. The
  setting is one cost type, never a percentage.
- The gross salary is the one on the payslip, with bonuses and part months. The stored base salary is used
  only while there is no payslip.

One module works this out, and the QUiCK split, its preview and the margin report all call it.

## Steps

Each step is its own branch and PR into `develop`.

### 1. Split, pairing and preview

Built: `src/server/cost-split` (the rule), `src/server/quick` (client, pairing, preview) and the `QUiCK`
tab of the reports. The preview opens on the last finished month. A payslip is found by the partner and an
invoice number of initials and month, like `AE2611`; an invoice by the partner and its number. "Matches"
allows one forint for each line, or 0.01% of the total, because the split was rounded by hand so far.

- The shared split module, with tests.
- A read-only QUiCK client that fetches the cost types and partners. The API token is an environment
  variable, set by a person in `.env.local` and on Railway.
- Pairing: project → cost type (several projects may share one), member → QUiCK partner, member → cost type
  for the rest.
- Both cost type fields list what QUiCK has and offer "Create new" with a name. The list is
  fetched whenever the pairing page is opened, and the last one is kept, so the form also works while QUiCK is down.
- The partner is the name somebody's payslips or invoices are under in QUiCK: an employee's own name, a
  contractor's company. It only tells which item is whose; the split comes from the hours. Whoever has none
  yet is suggested one, filled in on the form and saved by an admin:
  - by an accepted invoice of the last six months that is in QUiCK with the same number and net amount,
  - otherwise by the name, in any order, with one more given name, or for a contractor with `ev.` or a
    register number next to it. Two that fit as well are no suggestion.
  - The address and tax number of a contractor's partner are offered for their next order
    (`docs/pay-changes-and-contracts.md`). They are read when needed and not kept with the pairing.
  - A partner that is only a client in QUiCK cannot be chosen. One that was is shown with a warning.
  - "No partner" is remembered: a `quick_member_pairings` row without a partner gets no suggestion. The same
    row holds somebody's own rest cost type, so whoever has only that is chosen by hand.
  - A contractor whose invoice is under a partner that is already somebody else's gets no suggestion.
- An admin preview of a month's split, compared with what was booked for past months. This step writes nothing to
  QUiCK: a new cost type is only marked as to be created.

### 2. Margin report on the same rule

Needs the split and the pairing from step 1, not the sending.

Built: `src/server/margin` calls `src/server/cost-split`, and asks `src/server/quick/rest-targets.ts` where
the rest of a salary goes. It reads the pairing kept in this app and never asks QUiCK. The report always
divides the base salary, while the split takes the payslip once there is one, so a month with a bonus
differs by the bonus.

- An employee's salary is divided by the rule above, instead of over the logged hours alone. A project no
  longer gets more expensive because somebody logged little.
- The rest is shown in a row of its own, "Salary not on a project", and counts in the total cost. Employees
  who logged nothing are part of it, so the separate line they had goes away.
- When the person's cost type for the rest belongs to exactly one project, the rest counts on that project.
  Otherwise it stays in that row, under the name of the cost type.
- The employer contribution stays, in a column of its own. Without it, an employee's cost on a project is
  the amount in the QUiCK split.
- The running month counts salary and norm hours up to today.
- Contractor cost does not change. In a foreign currency it can still differ from QUiCK, because the report
  uses one exchange rate per month.
- Past months change as well, because the report is live. The page says which rule it uses.
- A report filtered by project leaves the rest out, unless it counts on one of those projects, and says so.
- An employee with neither a base salary on record nor any hours is named in a note. The margin is still
  shown, without their salary.

### 3. Sending to QUiCK

Built: the table `quick_sends`, the queue in `src/server/quick/sends.ts`, `writer.ts` as the only file that
changes something in QUiCK, and the tab `Missing invoices`. The queue runs in the notification
dispatcher's tick. Each kind of document has a `QuickSender` (how it is found, uploaded and booked) and a
call that asks for it, `requestQuickSend`. Invoices have them since step 4, payslips since step 5.

What keeps a document from being in QUiCK twice:

- One row for each document: kind, person, and the invoice number as numbers are compared, or the month of
  the payslip. Asking again books the split anew over the same item.
- Every attempt looks in QUiCK first.
- The upload is written down before it is made. When its answer is lost, the document is only looked for
  from then on and never uploaded again. If it does not turn up, the row gives up after eight attempts and
  the admin is told to look for it. Once somebody uploads it by hand, the daily retry books the split on it.
- Only a clear refusal by QUiCK allows another upload.
- A cost type to be created is looked for by name right before, and created only after its cost is there.

An error is kept as a code, never as an answer of QUiCK. The audit log says who was sent and which expense
it became, without the number and the amount.

The missing invoices are those accepted for the last six months. QUiCK's list leaves out items it calls
incomplete, also when they have a partner and a number, so both lists are read. The preview of step 1 does
the same since then.

- One row per document to send, with status, attempts and the last error, after the pattern of
  `LeaveExternalSync` and its processor.
- A new cost type, from a project or from a person's setting, is created when the first cost is sent to it,
  so test projects leave nothing behind. A type with the same name is reused.
- A list of accepted invoices that are not in QUiCK.

### 4. Contractor invoices

Built: `src/server/quick/invoices.ts` (dividing, uploading), `find-invoice.ts` and `same-invoice.ts` (finding
it, see "Looking for duplicates") and `invoice-lines.ts` (the change to an item).
An invoice gets in the queue in two ways:

- **When it is accepted**, in the same transaction, on the page or over MCP. Only with
  `QUICK_SEND_ACCEPTED_INVOICES=true`, which is off by default and separate from the token.
- **One by one**, with `Send` on `Missing invoices`. This works without the switch.

What is sent:

- The accepted invoices of the person with that number, divided by the lines of their submitted timesheets.
  A month that is not accepted yet is not counted, so the amounts differ and the invoice waits for it.
- Totals and VAT stay as they are in QUiCK. The VAT is divided like the net amount, and tags stay. When QUiCK
  read no amount from our upload, it is filled in (see "What QUiCK did not read").
- The partner and the number are filled in only where QUiCK has none.
- An item that is divided like this already is not written at all.

A client project without a pairing gets a cost type of its own name, and is paired with it. When QUiCK has
one of that name, that is used. When it has one with a **similar** name (a word in common), nothing is
created and an admin has to choose: two types for one client would divide its costs between them.

What a person has to look at is shown on `Missing invoices`, and nothing is written in the meantime:

| Code               | When                                                                               |
| ------------------ | ---------------------------------------------------------------------------------- |
| `partner_unpaired` | The contractor has no QUiCK partner. A new one is created in QUiCK by hand         |
| `project_unpaired` | An internal project without the shared cost type, or a similar name in QUiCK       |
| `not_read_yet`     | QUiCK has not read the amount from the uploaded file                               |
| `details_missing`  | It never read it, and the total, the VAT or the currency is not sure enough        |
| `rate_unavailable` | Divided, but the central bank (MNB) has not given the exchange rate                |
| `amount_differs`   | Another currency than on the timesheets, or a net amount off by more than rounding |
| `mixed_vat`        | More than one VAT rate: the hours do not say which part has which                  |
| `details_differ`   | The same invoice under another partner or none, or with other signs in its number  |
| `maybe_there`      | An item that may be this one, and its file cannot tell. An admin decides           |
| `number_differs`   | An item of the partner under another number, whose file is this invoice            |
| `still_comparing`  | Comparing the files took longer than one attempt. The next one goes on             |
| `invalid_number`   | The number here is a bank account number, or has no digit. It has to be corrected  |
| `several_items`    | More than one item with that partner and number                                    |
| `excluded`         | Somebody took it out of the accounting                                             |
| `locked_differs`   | Checked already, with another split. Not tried again until somebody asks           |

The others are tried again: eight times within a day, then once a day.

#### Looking for duplicates

An item cannot be deleted over the API, so an invoice is uploaded only when nothing in QUiCK may be it. In
doubt nothing is uploaded and an admin is asked. In this order:

1. **The partner and the number.** That item is used.
2. **The number, but another partner with the same amount, no partner, or other signs in it.** Asks
   (`details_differ`).
3. **An item without a number yet**, of the partner or of nobody, that got into QUiCK since the first day of
   the invoice's month. Its file is fetched and compared:

   | The file                                                           | What happens         |
   | ------------------------------------------------------------------ | -------------------- |
   | The same bytes, or our number, net amount and issuer are all on it | That item is used    |
   | Read well, with neither our number nor our issuer on it            | Not this one         |
   | Anything else: unreadable, no file, only a part of it fits         | Asks (`maybe_there`) |

   "Read well" means that no page was left out, and our company is on it or QUiCK has another amount.
   For a scan or a photo that amount does not count, because QUiCK may have misread it too.

4. **An item of the partner with the same net amount, or none yet, under another number.** The same amount
   every month is normal, so the numbers of the person's other invoices here are passed over. The rest is
   asked about: `number_differs` when the file is this invoice, `maybe_there` when it cannot be told. A number
   in QUiCK is never changed from here.

What another document of ours was already booked on is never asked about. A PDF is read as in the search, with
Tesseract for scans and photos (`docs/ocr.md`), and neither the file nor its text is stored.

`Missing invoices` shows the item with two answers, kept in `quick_sends`:

- **This is it**: that item is divided, whatever number or partner is on it. It can belong to one invoice
  only. If its amount turns out to be another one, both answers are offered again.
- **Another invoice**: it is not asked about again for this invoice, and the search goes on.

#### Correcting the number of an invoice

Built: `src/server/quick/number-correction.ts`. Some people gave the bank account number on their invoice for
its number. That finds nothing in QUiCK, so the PDF would be uploaded a second time, and two invoices with the
same account number would be added up as one. An invoice with such a number, or one without a digit like
`no-invoice`, is therefore never sent.

`Correct number` on `Missing invoices` changes the number of an accepted invoice, also of one that is paid. It
writes in this app only. When QUiCK has an item with that partner and number, the row disappears.

- It suggests the numbers of the partner's items in QUiCK that are on the PDF. When there is none, those with
  the same amount, and what the PDF calls its number. The numbers of the person's other invoices are left out.
- A number that another invoice of the person has is saved only when the admin says that it is one invoice for
  both months.
- What the queue knows of the invoice moves to the new number, unless another month still has the old one. An
  item that was only found by the wrong number is let go. A sending that was asked for goes on, and the dialog
  says so.
- The old and the new number are in the audit log (`invoice.number_corrected`).

What arrives in QUiCK _after_ our upload, from NAV or by hand, is not noticed.

#### What QUiCK did not read

Built: `src/server/quick/invoice-fill.ts`, `readInvoiceDays` in `src/server/invoices/invoice-dates.ts` and
`src/server/exchange-rates/mnb.ts`.

In the first live run QUiCK recognised the partner, the number and the currency at once, and put the cost
types of the partner's last invoice on the item, but no amount, day or exchange rate. So on an item that was
**uploaded from here**, what is still empty is filled in:

- **The amounts**, 20 minutes after the upload: the net amount of the invoice, divided by the hours. The VAT is
  that of the rate on the item, which QUiCK takes over from the last invoice. So the total with that VAT has to
  stand on the PDF, and for 0% no total with a VAT of 1 to 27% may. Otherwise nothing is written and a person
  is asked (`details_missing`).
- **The day of issue and the due date**, only when the PDF says them clearly next to their label. A day that
  can be read in two ways is left empty.
- **Without a due date on the invoice** it is 15 days after the day of issue (`DEFAULT_TERM_DAYS`), because
  QUiCK lists an item without one as incomplete. Only when nothing on it is about when to pay. With a number
  of days, with a day that is not clear, or on a scan, where it may only be unread, it stays empty for a
  person.
- **The day of performance**: the one on the PDF. Without one, or with a period, the last day of the
  timesheet's month.

An amount that is there is never changed. On an item somebody else entered none of this is filled in.

**A day that QUiCK misread** is corrected on our own upload, when it is booked for the first time. In the live
run QUiCK swapped the day and the month, and entered one date of the invoice as all three days (`planDays`):

- What the PDF clearly says wins over what QUiCK shows.
- A day that the PDF does not say is replaced, by the end of the month or by the 15 days, only when it cannot
  be right (work before the timesheet's month, a due date before the issue), is the same as one that was
  misread, or when all three are the same: then QUiCK had only one day to enter.
- With the day of performance the exchange rate changes too. While MNB does not answer, the days stay.
- On a scan nothing is corrected, because we may have misread it ourselves.
- When it is sent again later, the days stay: by then they are somebody's decision.

**The invoice may round in another place** than the timesheet, which rounds the amount of every entry. An
invoice has the hours of a project in one row, to two decimals, so 65 minutes at 20.00 are 21.60 there and
21.67 here. The books need the total of the invoice, so that one is taken and divided by the hours. How far it
may be from the timesheet is calculated from the submitted minutes and rates (`roundingOf`): some cents, or in
forints some tens of them. Anything farther is a real difference, and a person is asked. So is one where the
timesheet's own total is not on the PDF and two others would fit. An amount that QUiCK read itself, or
somebody entered, may be off by the same.

**The exchange rate** is filled in on any item in another currency that has none: the official daily rate of
MNB for the day of performance. On a day without a rate, such as a weekend, that is the last one before it, and
when the day is still to come, the last one there is. Out of 67 items in euro in QUiCK 63 had the rate of that
day. When MNB does not answer, the split is written without it, and the next attempt adds the rate. The service
has no HTTPS address, so the answer is used only in exactly the expected form.

**A cancellation is not sent.** The invoice it cancels was never accepted here, so it may not be in QUiCK,
and a cancellation alone would make the costs too low. It stays on the list for a person.

The first live run:

1. Set `QUICK_API_TOKEN` where the app runs, and leave `QUICK_SEND_ACCEPTED_INVOICES` out.
2. Fill in the pairing of partners and projects.
3. Choose one invoice on `Missing invoices`, best one with two projects, and have it approved.
4. Press `Send` and compare the item in QUiCK: totals, VAT, split, tags, partner.
5. Set `QUICK_SEND_ACCEPTED_INVOICES=true` only when it is right.

The plan was:

- Sent when an invoice is accepted. QUiCK is searched first, because some invoices arrive there from NAV:
  a match gets only the split, otherwise the PDF is uploaded.
- One invoice may cover several months. They are joined by partner and invoice number.
- An item already checked in QUiCK is never changed, because its amounts are locked there. A difference is
  shown to the admin instead.
- QUiCK's expense list also leaves out what is excluded from accounting. The search before an upload has to
  ask for those too, and for incomplete ones.
- The first live write is one invoice, approved beforehand.

### 5. Payslips

Built: the tab `Payslips` of the QUiCK report, `src/server/quick/payslip-approval.ts` (the gross salary and
the split an admin approves), `payslips.ts` (finding, uploading), `payslip-item.ts` (the change to an item)
and the tables `quick_payslip_approvals` and `quick_payslip_shares`.

Nothing is sent on its own. For each uploaded payslip of a finished month:

1. The gross salary is read from the PDF (`src/server/payslips/gross-salary.ts`, the line "Összes
   járandóság:"), when the name and the month on it are right. Otherwise the field is empty. What is read is
   shown and not stored.
2. The admin corrects it or types it in, and looks at the split.
3. `Approve and send` stores the gross salary and the amount of each cost type, and queues the payslip. When
   the hours, the pairing or the file changed since the split was shown, the approval is refused and the
   admin has to look again.

**Exactly the approved split is booked.** Hours that change later do not change it; approving again does.
Another PDF for the same month, or deleting the payslip, takes the approval back. An upload that is already
in QUiCK keeps the old PDF, because the API cannot replace the file of an item.

How it is found: the partner, with a number of initials and month like `AE2611`. SZÉP card top-ups have the
same form and are passed over. Before an upload, these also stop it with `details_differ`:

- an incomplete item of the partner without a number, uploaded since the 20th of the month,
- an incomplete item without a partner whose file has the person's name, or is called a payslip and has
  nobody else's name,
- the same number without a partner, or with this amount under a partner nobody is paired with.

What is written:

| Item                             | Written                                                                                                                                 |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Uploaded from here               | Everything: partner, number, forint, last day of the month, due on the 10th, transfer, amounts, the item's tags of the last payslip     |
| Entered by somebody, not checked | The split. The rest only where it is empty. Another total than the approved gross salary is `amount_differs`, unless there is no amount |
| Checked                          | Nothing. Another split is `locked_differs`                                                                                              |

The initials, the tags and the ids of the forint and of the 0% VAT rate are taken from the payslips of the
last three months in QUiCK, the person's own first. QUiCK has no list of VAT rates to ask for. Without an
earlier one the initials are made from the name (family name first, one given name).

QUiCK reads an uploaded file later, and leaves the amounts of some payslips empty for good. So an own upload
is filled in once it has an amount, or 20 minutes after the upload.

The gross salary and the split are pay data: admin only, and not in the audit log, the search, MCP or the
REST API. The audit log says whose payslip of which month was approved. They stay when a person is
anonymized, like the payslip and the base salary.

The first live run: steps 1 and 2 of the invoices, then one payslip in `Payslips`, approved beforehand.
Compare the item in QUiCK: partner, number, dates, total, VAT, split, tags.

The plan was:

- The gross salary is read from the uploaded payslip and confirmed by an admin, who also approves the split
  before it is sent.
- Storing the gross salary is new: today the payslip reader deliberately keeps no pay data. Admin only, and
  never in audit rows, logs, search, MCP or REST.
- The first live write is one payslip, approved beforehand.

## Open question

Contractors who log hours but have no rate and submit no timesheet have no invoice to accept here. They
need both before their invoices can be sent.

## Not tried yet

The QUiCK documentation says that uploading, editing the split and creating cost types all work over the
API. Nothing has been written to it so far. The API has no way to delete an expense, so sending twice has to
be prevented here. Reading was tried: the search finds a number by a part of it, on the incomplete list
too, and a checked item says that its amounts cannot be edited. The link to the file of an item works too.

To see in the first live run:

- Whether QUiCK ever reads the amounts of an uploaded file. It had not after 20 minutes in the first run.
- Whether the day of issue is kept. An item shows it as `issued_at`, which cannot be written, and the only
  name for it among the fields that can is `created_at`. When it is not kept, the log says so.
- Whether what is written on a payslip stays when QUiCK reads the file afterwards. If it is overwritten, the
  20 minutes have to be longer.
- Which day it shows as the issue date of a payslip. The API has no `issued_at` to write, and `created_at`
  is not described, so it is left out.
- Whether the gross salary is read from the real payslips. The reader was only tried on made-up ones with
  the same labels. When it is not, the field is empty and the admin types it in.
- What it does when an invoice we uploaded arrives from NAV afterwards. If it makes a second item, invoices
  of Hungarian contractors should wait for NAV instead of being uploaded.

An item from NAV gets the split and no PDF: the API can read the invoice file of an item, but has no call
that adds one to an item that is there.

## Tests that matter

- The lines add up to the invoice and to the gross salary, for every rounding.
- A part-timer below and above their schedule, a month with a public holiday, somebody who joins or leaves
  mid-month, a month with only leave, and no hours at all.
- For the same month and person, the margin report without the contribution equals the QUiCK split.
- Sending the same document twice, or after a timeout, leaves one item in QUiCK.
- A checked item is left alone.
- What is booked for a payslip is what was approved, also when the hours change in between.
- Another file takes the approval back, and a split that has changed since it was shown is not approved.
- The same invoice under another partner, without one, or excluded, is not uploaded next to it.
- Somebody who logs nothing goes in full to their own cost type, and to the general one without a setting.
- A cost type chosen as new by two people, or already in QUiCK under that name, is created once.
