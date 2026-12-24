import type {
  ContractContent,
  ContractDetails,
  ContractLanguage,
  ContractValues,
} from "@/src/lib/contracts";

import type { ContractTx } from "./db";
import type { DetailsScope } from "./details";
import type { PayStretch } from "./pay";
import type { ContractRecord } from "./records";

/** The person and the pay behind a document, as the app has them now. */
export type ContractSubject = {
  memberName: string;
  /** Null for a document about the person alone. */
  projectName: string | null;
  assignmentId: string | null;
  scope: DetailsScope;
  /** Null when no such pay starts on that day any more. */
  stretch: PayStretch | null;
  buildReference: (effectiveFrom: string, version: number) => string;
};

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
  ) => Promise<ContractSubject & { stretch: PayStretch }>;
  /** Rewrites what depends on the pay, and nothing else, when the pay has changed under a draft. */
  align: (content: ContractContent, input: TextInput) => ContractContent;
  /** The start of the next version: every word of the finished one. */
  copy: (content: ContractContent, input: TextInput) => ContractContent;
};
