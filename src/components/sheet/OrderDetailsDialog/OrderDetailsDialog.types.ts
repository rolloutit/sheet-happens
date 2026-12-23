import type { OrderFieldKey } from "@/src/lib/contracts";
import type { OrderDetailsForm } from "@/src/server/contracts";

export type OrderDetailsState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; form: OrderDetailsForm };

export type OrderDetailsDialogProps = {
  open: boolean;
  /** `missing` asks only for what nobody has given yet; `all` edits everything. */
  mode: "missing" | "all";
  memberName: string;
  projectName: string;
  state: OrderDetailsState;
  /** The field that gets the caret on opening. */
  focusField?: OrderFieldKey;
  submitLabel?: string;
  pending?: boolean;
  error?: string | null;
  onOpenChange: (open: boolean) => void;
  onRetry?: () => void;
  onSubmit: (fields: Partial<Record<OrderFieldKey, string>>) => void;
};
