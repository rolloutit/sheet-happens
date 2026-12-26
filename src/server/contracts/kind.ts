import type {
  ContractContent,
  ContractDetails,
  ContractLanguage,
  ContractValues,
} from "@/src/lib/contracts";

import type { ContractTx } from "./db";
import type { DetailsScope } from "./details";
import type { Pay, PayStretch } from "./pay";
import type { ContractRecord } from "./records";

/** The person and the terms behind a document, as the app has them now. */
export type ContractSubject = {
  memberName: string;
  /** Null for a document about the person alone. */
  projectName: string | null;
  assignmentId: string | null;
  scope: DetailsScope;
  /** Null when no such pay starts on that day any more. */
  terms: ContractTerms | null;
  buildReference: (effectiveFrom: string, version: number) => string;
};

/** What a document is about apart from its text: the pay and the day, everything but its own date. */
export type ContractTerms = Omit<ContractValues, "issuedOn">;

export const termsOf = (stretch: PayStretch): ContractTerms => ({
  fee: money(stretch),
  previousFee: stretch.previous && money(stretch.previous),
  effectiveFrom: stretch.from,
});

const money = ({ amount, currencyCode }: Pay) => ({ amount, currencyCode });

export type TextInput = {
  language: ContractLanguage;
  details: ContractDetails;
  reference: string;
  values: ContractValues;
};

/** What one kind of document does its own way. Its life is the same for all, in `documents.ts`. */
export type KindRules = {
  languages: readonly ContractLanguage[];
  read: (tx: ContractTx, record: ContractRecord) => Promise<ContractSubject>;
  /** The same with the person locked, refusing whoever such a document cannot be made for. */
  lock: (
    tx: ContractTx,
    record: ContractRecord,
  ) => Promise<ContractSubject & { terms: ContractTerms }>;
  /** Where a person has one draft at a time: the open one, of whatever kind and day. */
  findOpenDraft?: (tx: ContractTx, memberId: string) => Promise<{ id: string } | null>;
  /** The other dates in the text were counted from the paper's own, so it is only set in the form. */
  datedByForm?: boolean;
  /** Rewrites what depends on the pay, and nothing else, when the pay has changed under a draft. */
  align: (content: ContractContent, input: TextInput) => ContractContent;
  /** The start of the next version: every word of the finished one. */
  copy: (content: ContractContent, input: TextInput) => ContractContent;
};
