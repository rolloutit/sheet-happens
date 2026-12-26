# Ending An Employment

Date: 2026-12-26 · Status: built · Companion to
[pay changes and contract documents](pay-changes-and-contracts.md), whose editor, files and signed
copies these documents share

Two documents, made from a form on `/admin/people/{id}/termination`, for employees only:

- **Mutual agreement** (`mutualTermination`, "Munkaviszony megszüntetése közös megegyezéssel")
- **Notice by the employer** (`employerNotice`, "Munkáltatói felmondás")

They are in Hungarian only. The law is the Labour Code, [2012. évi I. törvény][mt] ("Mt."), and for the
court [2016. évi CXXX. törvény][pp] ("Pp."), read as in force in December 2026. **This is not legal
advice:** an employment lawyer has to approve the texts before they are used, and again when the law
changes. The page says so, too.

**This repository is public.** The texts are generic. Company details come from the settings, and no
real name, address, identifier, reason or sample goes into code, tests, stories or docs.

## What is asked for, and where it is kept

| Kept as            | Fields                                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| General setting    | Company name, seat, registration and tax number, representative and title, place of signing, place of handing over         |
| With the person    | Legal name, address, tax identifier, job title, first day of employment                                                    |
| Only this document | Date, last day, last working day, notice period, release from work, leave to pay out, special situation, reason, other job |

- The general details are in `CompanyProfile`, shared with the other contract documents and edited on
  `/settings`, too. The place of
  handing over is optional: left blank, it is the seat.
- What is missing about the person is offered from their **latest payslip** (name, address, tax
  identifier, job title, first day of employment), then from the member and the work schedule. It is
  only offered: nothing is saved before the admin sends the form. The payslip has to carry the
  member's name, or nothing is taken from it.
- The answers of the form are in `contract_documents.termination` while the document is a draft,
  so the form can be opened again. They are deleted when it is finished or made void, because the
  special situation can be about health or family. Only the finished text stays.

## One employment, one document in force

- A person has one draft at a time, of either kind. A new version of a finished document is refused
  while another draft is open.
- Finishing or signing a document makes every other unsigned one of the person void, also one with
  another last day or of the other kind.
- A wrong signed copy can be removed from the list. The document then waits for its signature again.
- The finished documents of somebody anonymized are kept and can be read, not changed. Their row among
  the archived people links to them (`Documents kept`).

## Clause by clause

### Both documents

| Clause               | Law                       | Note                                                                                                    |
| -------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------- |
| In writing           | Mt. 22. § (3), (5), 23. § | One original each                                                                                       |
| Leave paid out       | Mt. 121. §, 125. §        | The untaken share up to the last day                                                                    |
| Handing over         | Mt. 80. § (1)             | The employer has to make it possible                                                                    |
| Pay and certificates | Mt. 80. § (2)             | Within five working days: of the last day worked after a notice, else of the last day of the employment |

### Mutual agreement

| Clause                       | Law              | Note                                                                      |
| ---------------------------- | ---------------- | ------------------------------------------------------------------------- |
| Legal ground                 | Mt. 64. § (1) a) | It ends the employment (munkaviszony), not only the contract              |
| Released before the last day | By agreement     | On absence pay (távolléti díj), which the text promises                   |
| No notice, no severance pay  | Mt. 69. §, 77. § | Neither is due by law. The parties may agree on more, by hand in the text |
| No further claims            | Mt. 163. § (1)   | Only known ones, and never what cannot be waived, such as wages           |

### Notice by the employer

| Clause            | Law                          | Note                                                                                                                       |
| ----------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Legal ground      | Mt. 64. § (1) b), 65. §      | Employment of indefinite duration                                                                                          |
| Notice period     | Mt. 68. §, 69. §             | From the next day at the earliest; 30 days and 5 to 60 more after 3 to 20 years; at most six months                        |
| Release from work | Mt. 70. §                    | At least half, in at most two parts as the employee wishes, on absence pay                                                 |
| Severance pay     | Mt. 77. §                    | 1 to 6 months after 3 to 25 years, 1 to 3 more near retirement; none for a pensioner, conduct, or ability not about health |
| Reasons           | Mt. 64. § (2), 66. § (1)–(2) | Clear, true and a sound cause. The employer proves it                                                                      |
| Protected people  | Mt. 66. § (4)–(7)            | Conduct has to be grave; otherwise no other suitable job, or one that was turned down                                      |
| Pensioner         | Mt. 66. § (9)                | May do without a reason, and the text then says so                                                                         |
| Remedy            | Mt. 22. § (5), 287. § (1) b) | 30 days. Left out, the employee has six months                                                                             |
| Court             | Pp. 20. § (2), 513. §        | The regional court (törvényszék), with the employee's choice                                                               |
| Receipt           | Mt. 24. §                    | Proves only that it was received                                                                                           |

### Bans on dismissal

Mt. 65. § (3) is a checklist for the admin, not a declaration by the employee. Mt. 10. § allows asking
only for what is essential, and asking about pregnancy or treatment is not. The employee can rely on it
after the notice, and the employer then has 15 days to withdraw it in writing (65. § (5)).
The server refuses a notice without the confirmation, but stores no answer.

## The reason

Most lawsuits turn on it, so the form does more than offer a field:

- the kind of reason is chosen first, because severance pay and the extra conditions follow from it,
- each kind has a guide and an example, which cannot be copied in with a click,
- a notice cannot be made without a text of at least 40 characters, except for a pensioner,
- hints appear when it is short, names no year, or rests on a phrase that courts find too general,
- for health it says not to name an illness.

The hints never block: only the employer knows whether a reason is true.

## Not covered

Notice by the employee, dismissal with immediate effect, probation, fixed-term employment, executives
(Mt. 210. §), collective redundancy (Mt. 71. §), consent of a trade union or works council, and the
certificates themselves, which payroll makes. The page names the ones that could be mistaken for this
case. Unpaid periods over 30 days that do not count (Mt. 77. § (2), 115. §) are not known here, so the
form asks to check the severance pay with payroll.

Making a document changes nothing else: ending the schedule and archiving the person are separate
steps.

[mt]: https://net.jogtar.hu/jogszabaly?docid=a1200001.tv
[pp]: https://net.jogtar.hu/jogszabaly?docid=a1600130.tv
