import {
  contractField,
  formatContractDetail,
  text,
  type ContractContent,
  type ContractDetails,
  type ContractFieldKey,
  type ContractValueKey,
  type Inline,
  type Line,
} from "@/src/lib/contracts";

/**
 * The text of an employment contract amendment, in Hungarian only. It gets the details of the two
 * parties and no amounts: those are linked values, filled in when the text is shown or printed.
 *
 * A Hungarian date ends in a full stop, so none of the sentences puts one right after a date.
 */
export function buildAmendmentContent(details: ContractDetails): ContractContent {
  const detail = (field: ContractFieldKey): Inline => {
    const known = details[field];
    if (!known && contractField(field).required) return { type: "gap", field };
    return text(formatContractDetail(field, known ?? "", "hu"));
  };
  const value = (key: ContractValueKey): Inline => ({ type: "value", key });
  const line = (id: string, ...content: Inline[]): Line => ({ id, content });
  const row = (id: string, label: string, ...content: Inline[]) => ({
    id,
    label: [text(label)],
    content,
  });

  return {
    version: 1,
    blocks: [
      {
        type: "title",
        id: "title",
        content: [text("Munkaszerződés-módosítás – "), detail("employee.legalName")],
      },
      {
        type: "paragraph",
        id: "intro",
        content: [
          text(
            "Az alábbi Munkáltató és Munkavállaló a közöttük fennálló munkaszerződést a munka törvénykönyvéről szóló 2012. évi I. törvény 58. §-a alapján, közös megegyezéssel, a lent írt pontok szerint módosítja.",
          ),
        ],
      },
      {
        type: "parties",
        id: "parties",
        parties: [
          {
            role: [text("Munkáltató")],
            name: [detail("company.legalName")],
            lines: [
              row("seat", "Székhely", detail("company.seat")),
              row("registration", "Cégjegyzékszám", detail("company.registrationNumber")),
              row("tax", "Adószám", detail("company.taxNumber")),
              row(
                "representative",
                "Képviseli",
                detail("company.representativeName"),
                text(", "),
                detail("company.representativeTitleHu"),
              ),
            ],
          },
          {
            role: [text("Munkavállaló")],
            name: [detail("employee.legalName")],
            lines: [
              row(
                "birth",
                "Születési hely, idő",
                detail("employee.birthPlace"),
                text(", "),
                detail("employee.birthDate"),
              ),
              row("mother", "Anyja neve", detail("employee.motherName")),
              row("taj", "TAJ-szám", detail("employee.socialSecurityNumber")),
              row("taxId", "Adóazonosító jel", detail("employee.taxIdentifier")),
            ],
          },
        ],
      },
      {
        type: "numberedList",
        id: "clauses",
        items: [
          line(
            "salary",
            text("A felek a "),
            detail("employee.contractDate"),
            text(" napján kelt munkaszerződést úgy módosítják, hogy a Munkavállaló havi bruttó "),
            value("previousFee"),
            text(" összegű alapbére havi bruttó "),
            value("fee"),
            text(", azaz "),
            value("feeInWords"),
            text(" összegre változik."),
          ),
          line(
            "effective",
            text("A módosítás "),
            value("effectiveFrom"),
            text(" napjától hatályos."),
          ),
          line(
            "unchanged",
            text(
              "A munkaszerződésnek azok a részei, amelyeket ez a módosítás nem érint, változatlanul érvényben maradnak.",
            ),
          ),
          line(
            "copies",
            text(
              "Ez a módosítás három egyező példányban készült, amelyekből legalább egy a Munkavállalóé. A felek elolvasták, megértették, és mint akaratukkal mindenben megegyezőt aláírják.",
            ),
          ),
        ],
      },
      {
        type: "paragraph",
        id: "issued",
        content: [text("Kelt: "), detail("company.signingPlace"), text(", "), value("issuedOn")],
      },
      {
        type: "signatures",
        id: "signatures",
        signatures: [
          [
            line("company-name", detail("company.representativeName")),
            line("company-title", detail("company.representativeTitleHu")),
            line("company-company", detail("company.legalName")),
            line("company-role", text("Munkáltató")),
          ],
          [
            line("employee-name", detail("employee.legalName")),
            line("employee-role", text("Munkavállaló")),
          ],
        ],
      },
    ],
  };
}
