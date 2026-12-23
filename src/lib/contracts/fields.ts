/**
 * What an order needs to know about the company, the contractor and the project. One list, so the
 * form, the check before a download and the gaps in the text can never disagree.
 */

export type ContractLanguage = "hu" | "en";
export const CONTRACT_LANGUAGES = ["hu", "en"] as const satisfies readonly ContractLanguage[];

export type OrderFieldGroup = "company" | "contractor" | "project";
export type OrderFieldKind =
  "text" | "email" | "date" | "yesNo" | "language" | "paragraph" | "list";

type FieldDefinition = {
  key: string;
  kind: OrderFieldKind;
  /** An order cannot be downloaded without it. */
  required: boolean;
};

export const ORDER_FIELDS = [
  { key: "company.legalName", kind: "text", required: true },
  { key: "company.seat", kind: "text", required: true },
  { key: "company.registrationNumber", kind: "text", required: true },
  { key: "company.taxNumber", kind: "text", required: true },
  { key: "company.representativeName", kind: "text", required: true },
  { key: "company.representativeTitleHu", kind: "text", required: true },
  { key: "company.representativeTitleEn", kind: "text", required: true },
  { key: "company.contactName", kind: "text", required: true },
  { key: "company.contactEmail", kind: "email", required: true },
  { key: "company.signingPlace", kind: "text", required: true },

  { key: "contractor.businessName", kind: "text", required: true },
  { key: "contractor.seat", kind: "text", required: true },
  { key: "contractor.registrationNumber", kind: "text", required: false },
  { key: "contractor.taxNumber", kind: "text", required: true },
  { key: "contractor.contactName", kind: "text", required: true },
  { key: "contractor.contactEmail", kind: "email", required: true },
  { key: "contractor.frameworkContractDate", kind: "date", required: true },
  { key: "contractor.vatAdded", kind: "yesNo", required: true },
  { key: "contractor.preferredLanguage", kind: "language", required: true },

  { key: "project.nameHu", kind: "text", required: true },
  { key: "project.nameEn", kind: "text", required: true },
  { key: "project.clientName", kind: "text", required: false },
  { key: "project.taskHu", kind: "paragraph", required: true },
  { key: "project.taskEn", kind: "paragraph", required: true },
  { key: "project.servicesHu", kind: "list", required: true },
  { key: "project.servicesEn", kind: "list", required: true },
  { key: "project.handoverHu", kind: "paragraph", required: true },
  { key: "project.handoverEn", kind: "paragraph", required: true },
  { key: "project.durationHu", kind: "text", required: true },
  { key: "project.durationEn", kind: "text", required: true },
  { key: "project.expectedHoursHu", kind: "text", required: true },
  { key: "project.expectedHoursEn", kind: "text", required: true },
  { key: "project.penaltyHu", kind: "paragraph", required: true },
  { key: "project.penaltyEn", kind: "paragraph", required: true },
  { key: "project.otherTermsHu", kind: "paragraph", required: true },
  { key: "project.otherTermsEn", kind: "paragraph", required: true },
] as const satisfies readonly FieldDefinition[];

export type OrderFieldKey = (typeof ORDER_FIELDS)[number]["key"];

/** Null: never asked. An empty string: an optional field left blank on purpose. */
export type OrderDetails = Record<OrderFieldKey, string | null>;

export const ORDER_FIELD_KEYS = ORDER_FIELDS.map((field) => field.key) as [
  OrderFieldKey,
  ...OrderFieldKey[],
];

export function orderField(key: OrderFieldKey) {
  return ORDER_FIELDS.find((field) => field.key === key)!;
}

export function orderFieldGroup(key: OrderFieldKey) {
  return key.split(".")[0] as OrderFieldGroup;
}

/** The fields nobody has filled in yet: the only ones the form asks for. */
export function missingOrderFields(details: OrderDetails): OrderFieldKey[] {
  return ORDER_FIELD_KEYS.filter((key) => details[key] === null);
}

/** Longest text a field takes. */
export function orderFieldLimit(key: OrderFieldKey) {
  const { kind } = orderField(key);
  return kind === "paragraph" || kind === "list" ? 4000 : 300;
}

/** Lines in one row of an order, and so in one detail: a text with more could not be read back. */
export const ORDER_FIELD_MAX_LINES = 100;

/** The largest signed PDF. Under the 12 MB a Server Action takes, with room for the rest of the form. */
export const SIGNED_COPY_MAX_BYTES = 10 * 1024 * 1024;
