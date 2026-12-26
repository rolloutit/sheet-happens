import { z } from "zod";

import {
  CONTRACT_FIELD_KEYS,
  CONTRACT_FIELD_MAX_LINES,
  CONTRACT_VALUE_KEYS,
  FIXED_ROW_KEYS,
  hasValue,
  PROJECT_ROW_KEYS,
  type ContractContent,
  type ContractKind,
  type ContractValueKey,
} from "@/src/lib/contracts";

import { ContractError } from "./errors";

/** Far above any real document; keeps a broken client from filling the table. */
const LIMITS = { text: 8_000, inlines: 200, lines: CONTRACT_FIELD_MAX_LINES, rows: 60, blocks: 60 };

const id = z.string().min(1).max(80);
const inlines = z
  .array(
    z.discriminatedUnion("type", [
      z.strictObject({
        type: z.literal("text"),
        // A pasted control character would make the Word file unreadable and the database refuse it.
        text: z
          .string()
          .max(LIMITS.text)
          .transform((value) => value.replace(/\p{Cc}+/gu, " ")),
        bold: z.boolean().optional(),
      }),
      z.strictObject({ type: z.literal("value"), key: z.enum(CONTRACT_VALUE_KEYS) }),
      z.strictObject({ type: z.literal("gap"), field: z.enum(CONTRACT_FIELD_KEYS) }),
    ]),
  )
  .max(LIMITS.inlines);
const lines = z
  .array(z.strictObject({ id, bullet: z.boolean().optional(), content: inlines }))
  .max(LIMITS.lines);
const party = z.strictObject({
  role: inlines,
  name: inlines,
  lines: z.array(z.strictObject({ id, label: inlines, content: inlines })).max(LIMITS.lines),
});
const contentSchema = z.strictObject({
  version: z.literal(1),
  blocks: z
    .array(
      z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("title"), id, content: inlines }),
        z.strictObject({ type: z.literal("parties"), id, parties: z.tuple([party, party]) }),
        z.strictObject({
          type: z.literal("fieldTable"),
          id,
          rows: z
            .array(
              z.strictObject({
                id,
                key: z.enum([...PROJECT_ROW_KEYS, ...FIXED_ROW_KEYS]).optional(),
                label: inlines,
                lines,
              }),
            )
            .max(LIMITS.rows),
        }),
        z.strictObject({ type: z.literal("paragraph"), id, content: inlines }),
        z.strictObject({ type: z.literal("numberedList"), id, items: lines }),
        z.strictObject({ type: z.literal("signatures"), id, signatures: z.tuple([lines, lines]) }),
      ]),
    )
    .max(LIMITS.blocks),
});

/** What the database holds. It was checked when it was saved, so a failure here is a bug. */
export function parseStoredContent(value: unknown): ContractContent | null {
  return value === null ? null : contentSchema.parse(value);
}

const REQUIRED_VALUES = {
  order: ["fee", "effectiveFrom", "issuedOn"],
  amendment: ["fee", "feeInWords", "effectiveFrom", "issuedOn"],
  mutualTermination: ["effectiveFrom", "issuedOn"],
  employerNotice: ["effectiveFrom", "issuedOn"],
} as const satisfies Record<ContractKind, readonly ContractValueKey[]>;

/** What an editor sent: well formed, and still with every amount and date the document has to state. */
export function parseEditedContent(
  value: unknown,
  kind: ContractKind,
  replacesEarlierPay: boolean,
): ContractContent {
  const parsed = contentSchema.safeParse(value);
  if (!parsed.success) throw new ContractError("invalid_content");
  const content: ContractContent = parsed.data;

  if (!REQUIRED_VALUES[kind].every((key) => hasValue(content, key))) {
    throw new ContractError("value_missing");
  }
  // Nobody can type this one in or out: the pay has changed since the editor was opened.
  if (hasValue(content, "previousFee") !== replacesEarlierPay) throw new ContractError("conflict");
  return content;
}
