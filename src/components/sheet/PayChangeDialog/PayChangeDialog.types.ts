import type { SelectOption } from "@/src/lib/member-preferences";
import type { ChangePayInput, PayChangeContext } from "@/src/server/client-billing";

export type PayChangeResult = {
  status: "success" | "error";
  message: string;
  section?: "internal" | "client" | "salary";
};

export type PayChangeState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; context: PayChangeContext };

export type PayChangeDialogProps = {
  open: boolean;
  /** Known before the rates arrive, so the title never changes under the reader. */
  memberName: string;
  state: PayChangeState;
  currencyOptions: readonly SelectOption[];
  /** The project to start on. Without it the dialog starts on the default rate. */
  initialAssignmentId?: string;
  /** The day of a salary to start on, for what was paid before it. */
  initialSalaryFrom?: string;
  pending?: boolean;
  /** The last refusal. A success closes the dialog, so it is never shown here. */
  result?: PayChangeResult | null;
  onOpenChange: (open: boolean) => void;
  onRetry?: () => void;
  onSubmit: (input: ChangePayInput) => void;
};
