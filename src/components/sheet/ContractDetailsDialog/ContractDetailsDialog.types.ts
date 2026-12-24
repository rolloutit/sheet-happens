import type { ContractFieldKey, ContractKind } from "@/src/lib/contracts";
import type { ContractDetailsForm, ContractDetailsInput } from "@/src/server/contracts";

export type ContractDetailsState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; form: ContractDetailsForm };

export type ContractDetailsDialogProps = {
  open: boolean;
  kind: ContractKind;
  /** `missing` asks only for what nobody has given yet; `all` edits everything. */
  mode: "missing" | "all";
  /** Whose details these are: the person, and the project of an order. */
  subject: string;
  state: ContractDetailsState;
  /** The field that gets the caret on opening. */
  focusField?: ContractFieldKey;
  submitLabel?: string;
  pending?: boolean;
  error?: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (fields: ContractDetailsInput) => void;
};
