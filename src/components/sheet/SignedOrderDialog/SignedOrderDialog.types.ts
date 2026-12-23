export type SignedOrderDialogProps = {
  open: boolean;
  memberName: string;
  projectName: string;
  /** Already formatted: what the uploaded PDF has to say. */
  rate: string;
  date: string;
  pending?: boolean;
  error?: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (file: File) => void;
};
