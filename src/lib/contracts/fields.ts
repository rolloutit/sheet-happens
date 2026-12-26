/**
 * What a document needs to know about its parties and the project. One list per document, so the
 * form, the check before a download and the gaps in the text can never disagree.
 */

import type { TerminationKind } from "./termination";

export type ContractLanguage = "hu" | "en";
export const CONTRACT_LANGUAGES = ["hu", "en"] as const satisfies readonly ContractLanguage[];

/**
 * A contractor's order for one project, the amendment of an employee's contract, or a paper that ends
 * the employment.
 */
export type ContractKind = "order" | "amendment" | TerminationKind;

export const CONTRACT_FIELD_GROUPS = ["company", "contractor", "employee", "project"] as const;
export type ContractFieldGroup = (typeof CONTRACT_FIELD_GROUPS)[number];
export type ContractFieldKind =
  | "text"
  | "email"
  | "date"
  | "yesNo"
  | "language"
  | "paragraph"
  | "list"
  | "socialSecurityNumber"
  | "taxIdentifier";

type FieldDefinition = {
  key: string;
  kind: ContractFieldKind;
  /** The document cannot be downloaded without it. */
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
  { key: "project.taskHu", kind: "list", required: true },
  { key: "project.taskEn", kind: "list", required: true },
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

/** Only what a leaver's papers use, and only once for all of them. */
const TERMINATION_FIELDS = [
  { key: "company.handoverPlace", kind: "text", required: false },
  { key: "employee.address", kind: "text", required: true },
  { key: "employee.jobTitle", kind: "text", required: true },
  { key: "employee.employmentStart", kind: "date", required: true },
] as const satisfies readonly FieldDefinition[];

const EMPLOYEE_FIELDS = [
  { key: "employee.legalName", kind: "text", required: true },
  { key: "employee.birthPlace", kind: "text", required: true },
  { key: "employee.birthDate", kind: "date", required: true },
  { key: "employee.motherName", kind: "text", required: true },
  { key: "employee.socialSecurityNumber", kind: "socialSecurityNumber", required: true },
  { key: "employee.taxIdentifier", kind: "taxIdentifier", required: true },
  { key: "employee.contractDate", kind: "date", required: true },
] as const satisfies readonly FieldDefinition[];

const CONTRACT_FIELDS = [...ORDER_FIELDS, ...EMPLOYEE_FIELDS, ...TERMINATION_FIELDS];

export type ContractFieldKey = (typeof CONTRACT_FIELDS)[number]["key"];
export type OrderFieldKey = (typeof ORDER_FIELDS)[number]["key"];

/**
 * What is known, for the fields of one document. Null: never asked. An empty string: an optional
 * field left blank on purpose.
 */
export type ContractDetails = Partial<Record<ContractFieldKey, string | null>>;

const keysOf = <Key extends ContractFieldKey>(fields: readonly { key: Key }[]) =>
  fields.map((field) => field.key) as [Key, ...Key[]];

export const CONTRACT_FIELD_KEYS = keysOf(CONTRACT_FIELDS);
export const ORDER_FIELD_KEYS = keysOf(ORDER_FIELDS);
const EMPLOYEE_FIELD_KEYS = keysOf(EMPLOYEE_FIELDS);

export type CompanyFieldKey = Extract<ContractFieldKey, `company.${string}`>;
export const COMPANY_FIELD_KEYS = CONTRACT_FIELD_KEYS.filter((key): key is CompanyFieldKey =>
  key.startsWith("company."),
);

/** What an invoice to us has to show, so these cannot be left blank in the settings. */
export const INVOICE_COMPANY_KEYS: readonly CompanyFieldKey[] = [
  "company.legalName",
  "company.seat",
  "company.taxNumber",
];

/** The terms that are the same on nearly every order, so the form keeps them out of the way. */
export const STANDARD_TERM_KEYS: readonly ContractFieldKey[] = ORDER_FIELD_KEYS.filter((key) =>
  /^project\.(handover|duration|expectedHours|penalty|otherTerms)/.test(key),
);

/** The employer's papers are in Hungarian only and name no contact, so they ask for less of it. */
const EMPLOYER_FIELD_KEYS = [
  "company.legalName",
  "company.seat",
  "company.registrationNumber",
  "company.taxNumber",
  "company.representativeName",
  "company.representativeTitleHu",
  "company.signingPlace",
] as const satisfies readonly ContractFieldKey[];

const AMENDMENT_FIELD_KEYS = [
  ...EMPLOYER_FIELD_KEYS,
  ...EMPLOYEE_FIELD_KEYS,
] as const satisfies readonly ContractFieldKey[];

/**
 * A name, an address and a tax identifier tell who somebody is, so a leaver's papers ask for no TAJ
 * number, birth data or mother's name: personal data the paper does not need has no place on it.
 */
const TERMINATION_FIELD_KEYS = [
  ...EMPLOYER_FIELD_KEYS,
  "company.handoverPlace",
  "employee.legalName",
  "employee.address",
  "employee.taxIdentifier",
  "employee.jobTitle",
  "employee.employmentStart",
] as const satisfies readonly ContractFieldKey[];

const FIELD_KEYS_OF: Record<ContractKind, readonly ContractFieldKey[]> = {
  order: ORDER_FIELD_KEYS,
  amendment: AMENDMENT_FIELD_KEYS,
  mutualTermination: TERMINATION_FIELD_KEYS,
  employerNotice: TERMINATION_FIELD_KEYS,
};

export function contractFieldKeys(kind: ContractKind): readonly ContractFieldKey[] {
  return FIELD_KEYS_OF[kind];
}

export function contractField(key: ContractFieldKey): FieldDefinition {
  return CONTRACT_FIELDS.find((field) => field.key === key)!;
}

export function contractFieldGroup(key: ContractFieldKey) {
  return key.split(".")[0] as ContractFieldGroup;
}

/** Longest text a field takes. */
export function contractFieldLimit(key: ContractFieldKey) {
  const { kind } = contractField(key);
  return kind === "paragraph" || kind === "list" ? 4000 : 300;
}

/** Lines in one row of a document, and so in one detail: a text with more could not be read back. */
export const CONTRACT_FIELD_MAX_LINES = 100;

/** The largest signed PDF. Under the 12 MB a Server Action takes, with room for the rest of the form. */
export const SIGNED_COPY_MAX_BYTES = 10 * 1024 * 1024;
