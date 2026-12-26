import type { TerminationInput } from "@/src/lib/contracts";
import type { ContractDetailsForm, ContractDetailsInput } from "@/src/server/contracts";

export type TerminationSubmission = {
  input: TerminationInput;
  fields: ContractDetailsInput;
  /** The admin has said that no ban on dismissal applies. */
  lawConfirmed: boolean;
};

export type TerminationFormProps = {
  /** What is known about the two parties, and what a payslip suggests for the rest. */
  details: ContractDetailsForm;
  /** The draft the form is opened on again: all of it, or only what its text still says. */
  initial?: Partial<TerminationInput>;
  /** `YYYY-MM-DD`, the reader's calendar day. */
  today: string;
  /** Days of leave the app has left for the year; null when it does not know. */
  remainingLeaveDays?: number | null;
  pending?: boolean;
  error?: string | null;
  onSubmit: (submission: TerminationSubmission) => void;
};
