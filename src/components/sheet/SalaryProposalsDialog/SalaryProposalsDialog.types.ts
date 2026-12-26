import type { FirstSalary, SalaryProposal } from "@/src/server/salaries/payslip-salaries";

export type SalaryProposalsState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; proposals: SalaryProposal[] };

export type SalaryProposalsDialogProps = {
  open: boolean;
  state: SalaryProposalsState;
  pending?: boolean;
  /** The last refusal. A success closes the dialog, so it is never shown here. */
  error?: string | null;
  onOpenChange: (open: boolean) => void;
  onRetry: () => void;
  /** Only the people that are ticked. */
  onSave: (salaries: FirstSalary[]) => void;
};
