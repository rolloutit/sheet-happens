import type { ContractKind } from "@/src/lib/contracts";

export type SignedCopyDialogProps = {
  open: boolean;
  kind: ContractKind;
  /** Whose document it is: the person, and the project of an order. */
  subject: string;
  /** Already formatted: what the uploaded PDF has to say. A paper about no pay has only the date. */
  pay?: string;
  date: string;
  pending?: boolean;
  error?: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (file: File) => void;
};
