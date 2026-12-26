import {
  formatContractDetail,
  hasValue,
  contractField,
  PROJECT_ROW_KEYS,
  splitLines,
  text,
  type ContractBlock,
  type ContractContent,
  type ContractDetails,
  type ContractLanguage,
  type FieldRow,
  type Inline,
  type Line,
  type OrderFieldKey,
  type Party,
  type RowKey,
} from "@/src/lib/contracts";

/**
 * The text of a subcontractor order. The input has the details of the parties and the project and
 * nothing about money: amounts are linked values, filled in when the text is shown or printed.
 */
export type OrderContentInput = {
  language: ContractLanguage;
  details: ContractDetails;
  reference: string;
  /** Whether this pay replaces an earlier one, which the fee then has to say. */
  replacesEarlierPay: boolean;
};

/** Starting texts, offered in the form for a project that has none. */
export const DEFAULT_PROJECT_TERMS = {
  "project.taskHu": [
    "IT consulting",
    "Komplex IT-megoldások tervezése és fejlesztése",
    "AI-fejlesztés",
    "Webalkalmazás- és weboldal-fejlesztés és -üzemeltetés",
  ].join("\n"),
  "project.taskEn": [
    "IT consulting",
    "Design and development of complex IT solutions",
    "AI development",
    "Development and operation of web applications and websites",
  ].join("\n"),
  "project.servicesHu": "Egyedi szoftverfejlesztés",
  "project.servicesEn": "Custom software development",
  "project.durationHu": "Határozatlan",
  "project.durationEn": "Open-ended",
  "project.handoverHu":
    "Az elkészült kód, dokumentáció és egyéb eredmény átadása a projektben használt kódtárban vagy tárhelyen történik, ennek hiányában a felek által egyeztetett elektronikus úton.",
  "project.handoverEn":
    "Finished code, documentation and other results are handed over in the repository or storage used by the project or, where there is none, electronically as agreed by the parties.",
  "project.expectedHoursHu": "Megállapodás szerint",
  "project.expectedHoursEn": "As agreed",
  "project.penaltyHu": "Nincs.",
  "project.penaltyEn": "None.",
  "project.otherTermsHu": "Nincs.",
  "project.otherTermsEn": "None.",
} as const satisfies Partial<Record<OrderFieldKey, string>>;

const WORDING = {
  hu: {
    title: "Alvállalkozói megrendelő",
    company: "Fővállalkozó",
    contractor: "Alvállalkozó",
    seat: "Székhely",
    registrationNumber: "Nyilvántartási szám",
    companyRegistrationNumber: "Cégjegyzékszám",
    taxNumber: "Adószám",
    representative: "Képviseli",
    email: "E-mail: ",
    rows: {
      framework: "Keretszerződés",
      companyContact: "A Fővállalkozó kapcsolattartója",
      contractorContact: "Az Alvállalkozó kapcsolattartója",
      projectName: "A projekt neve",
      client: "Ügyfél",
      duration: "A projekt időtartama",
      task: "Feladat",
      services: "Szolgáltatások",
      handover: "Az eredmények átadása",
      fee: "Díjazás",
      expectedHours: "Várható óraszám",
      penalty: "Kötbér",
      otherTerms: "Egyéb rendelkezések",
      issuedOn: "Kelt",
    },
    framework: [
      "A felek keretszerződésének kelte: ",
      // No full stop before it: a Hungarian date ends in one.
      " Ez a megrendelő a keretszerződéssel együtt érvényes; amit nem szabályoz, abban a keretszerződés az irányadó.",
    ],
    perHour: "/óra",
    from: [", ", " napjától."],
    replaces: [" Ez a díj a korábbi ", "/óra helyébe lép."],
    prevails: null,
  },
  en: {
    title: "Subcontractor order",
    company: "Main contractor",
    contractor: "Subcontractor",
    seat: "Registered office",
    registrationNumber: "Registration number",
    companyRegistrationNumber: "Company registration number",
    taxNumber: "Tax number",
    representative: "Represented by",
    email: "Email: ",
    rows: {
      framework: "Framework contract",
      companyContact: "Contact of the Main contractor",
      contractorContact: "Contact of the Subcontractor",
      projectName: "Project",
      client: "Client",
      duration: "Duration of the project",
      task: "Task",
      services: "Services",
      handover: "Handover of results",
      fee: "Fee",
      expectedHours: "Expected hours",
      penalty: "Penalty",
      otherTerms: "Other terms",
      issuedOn: "Date",
    },
    framework: [
      "Date of the framework contract between the parties: ",
      ". This order is valid together with the framework contract, which governs everything not covered here.",
    ],
    perHour: "/hour",
    from: [", from ", "."],
    replaces: [" It replaces the earlier fee of ", "/hour."],
    prevails:
      "This is a translation of the Hungarian order. If the two differ, the Hungarian version prevails.",
  },
} as const satisfies Record<ContractLanguage, unknown>;

export function buildOrderContent(input: OrderContentInput): ContractContent {
  const { language, details } = input;
  const words = WORDING[language];
  const localized = (field: string) =>
    `${field}${language === "hu" ? "Hu" : "En"}` as OrderFieldKey;
  const detail = (field: OrderFieldKey) => detailInline(field, details, language);
  const row = (key: RowKey, lines: Line[]): FieldRow => ({
    id: key,
    key,
    label: [text(words.rows[key])],
    lines,
  });
  const line = (id: string, content: Inline[]): Line => ({ id, content });
  const detailRow = (key: RowKey, field: OrderFieldKey) =>
    row(key, detailLines(key, field, details, language));

  const company: Party = {
    role: [text(words.company)],
    name: [detail("company.legalName")],
    lines: [
      partyLine("seat", words.seat, [detail("company.seat")]),
      partyLine("registration", words.companyRegistrationNumber, [
        detail("company.registrationNumber"),
      ]),
      partyLine("tax", words.taxNumber, [detail("company.taxNumber")]),
      partyLine("representative", words.representative, [
        detail("company.representativeName"),
        text(", "),
        detail(localized("company.representativeTitle")),
      ]),
    ],
  };
  const contractor: Party = {
    role: [text(words.contractor)],
    name: [detail("contractor.businessName")],
    lines: [
      partyLine("seat", words.seat, [detail("contractor.seat")]),
      ...(details["contractor.registrationNumber"]
        ? [
            partyLine("registration", words.registrationNumber, [
              detail("contractor.registrationNumber"),
            ]),
          ]
        : []),
      partyLine("tax", words.taxNumber, [detail("contractor.taxNumber")]),
    ],
  };
  const contact = (key: "companyContact" | "contractorContact", owner: "company" | "contractor") =>
    row(key, [
      line(`${key}-name`, [detail(`${owner}.contactName`)]),
      line(`${key}-email`, [text(words.email), detail(`${owner}.contactEmail`)]),
    ]);

  const rows: FieldRow[] = [
    row("framework", [
      line("framework-text", [
        text(words.framework[0]),
        detail("contractor.frameworkContractDate"),
        text(words.framework[1]),
      ]),
    ]),
    contact("companyContact", "company"),
    contact("contractorContact", "contractor"),
    detailRow("projectName", localized("project.name")),
    ...(details["project.clientName"] ? [detailRow("client", "project.clientName")] : []),
    detailRow("duration", localized("project.duration")),
    detailRow("task", localized("project.task")),
    detailRow("services", localized("project.services")),
    detailRow("handover", localized("project.handover")),
    buildFeeRow(input),
    detailRow("expectedHours", localized("project.expectedHours")),
    detailRow("penalty", localized("project.penalty")),
    detailRow("otherTerms", localized("project.otherTerms")),
    row("issuedOn", [
      line("issuedOn-text", [
        detail("company.signingPlace"),
        text(", "),
        { type: "value", key: "issuedOn" },
      ]),
    ]),
  ];

  const blocks: ContractBlock[] = [
    { type: "title", id: "title", content: [text(`${words.title} (${input.reference})`)] },
    { type: "parties", id: "parties", parties: [company, contractor] },
    { type: "fieldTable", id: "terms", rows },
    ...(words.prevails
      ? [{ type: "paragraph" as const, id: "prevails", content: [text(words.prevails)] }]
      : []),
    {
      type: "signatures",
      id: "signatures",
      signatures: [
        [
          line("company-name", [detail("company.representativeName")]),
          line("company-title", [detail(localized("company.representativeTitle"))]),
          line("company-company", [detail("company.legalName")]),
        ],
        [
          line("contractor-name", [detail("contractor.contactName")]),
          line("contractor-company", [detail("contractor.businessName")]),
        ],
      ],
    },
  ];

  return { version: 1, blocks };
}

/**
 * The next order of the same person on the same project: what an admin wrote about the project last
 * time, with everything about the parties, the fee and the dates made anew.
 */
export function carryOverText(fresh: ContractContent, earlier: ContractContent): ContractContent {
  const earlierRows = tableRows(earlier);
  if (!earlierRows) return fresh;

  return withRows(fresh, (freshRows) => {
    const carried = earlierRows.flatMap((row) => {
      if (row.key && !(PROJECT_ROW_KEYS as readonly string[]).includes(row.key)) {
        return freshRows.filter((candidate) => candidate.key === row.key);
      }
      return [row];
    });
    // The parties' own rows are never lost, whatever was taken out of the last one.
    const lost = freshRows.filter(
      (row) =>
        !(PROJECT_ROW_KEYS as readonly string[]).includes(row.key ?? "") &&
        !carried.some((candidate) => candidate.key === row.key),
    );
    return [...carried, ...lost];
  });
}

/**
 * A first pay says nothing of an earlier one and a later pay must. When a change of the rates turns
 * one into the other, only the fee is written again.
 */
export function alignFeeRow(content: ContractContent, input: OrderContentInput): ContractContent {
  if (hasValue(content, "fee") && hasValue(content, "previousFee") === input.replacesEarlierPay) {
    return content;
  }
  return withRows(content, (rows) =>
    rows.map((row) => (row.key === "fee" ? buildFeeRow(input) : row)),
  );
}

function buildFeeRow({
  language,
  details,
  replacesEarlierPay,
}: Pick<OrderContentInput, "language" | "details" | "replacesEarlierPay">): FieldRow {
  const words = WORDING[language];
  return {
    id: "fee",
    key: "fee",
    label: [text(words.rows.fee)],
    lines: [
      {
        id: "fee-text",
        content: joinText([
          { type: "value", key: "fee" },
          text(words.perHour),
          detailInline("contractor.vatAdded", details, language),
          text(words.from[0]),
          { type: "value", key: "effectiveFrom" },
          text(words.from[1]),
          ...(replacesEarlierPay
            ? [
                text(words.replaces[0]),
                { type: "value" as const, key: "previousFee" as const },
                text(words.replaces[1]),
              ]
            : []),
        ]),
      },
    ],
  };
}

function detailInline(
  field: OrderFieldKey,
  details: ContractDetails,
  language: ContractLanguage,
): Inline {
  const value = details[field];
  if (!value && contractField(field).required) return { type: "gap", field };
  return text(formatContractDetail(field, value ?? "", language));
}

function detailLines(
  id: string,
  field: OrderFieldKey,
  details: ContractDetails,
  language: ContractLanguage,
): Line[] {
  const bullet = contractField(field).kind === "list";
  const value = details[field];
  if (!value) {
    return [{ id: `${id}-1`, bullet, content: [detailInline(field, details, language)] }];
  }
  return splitLines(value).map((part, index) => ({
    id: `${id}-${index + 1}`,
    bullet,
    content: [text(part)],
  }));
}

function partyLine(id: string, label: string, content: Inline[]) {
  return { id, label: [text(label)], content };
}

/** Neighbouring plain texts become one, so the editor shows one run to type in. */
function joinText(inlines: Inline[]): Inline[] {
  return inlines.reduce<Inline[]>((joined, item) => {
    const last = joined.at(-1);
    if (item.type === "text" && last?.type === "text" && item.bold === last.bold) {
      return [...joined.slice(0, -1), { ...last, text: last.text + item.text }];
    }
    return [...joined, item];
  }, []);
}

export function tableRows(content: ContractContent): FieldRow[] | null {
  const table = content.blocks.find((block) => block.type === "fieldTable");
  return table?.type === "fieldTable" ? table.rows : null;
}

function withRows(content: ContractContent, change: (rows: FieldRow[]) => FieldRow[]) {
  return {
    ...content,
    blocks: content.blocks.map((block) =>
      block.type === "fieldTable" ? { ...block, rows: change(block.rows) } : block,
    ),
  };
}
