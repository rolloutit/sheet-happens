import type { PayslipBatchReview, PayslipBatchRow } from "@/src/lib/payslip-batch";

export type PayslipBatchReviewListProps = {
  review: PayslipBatchReview;
  rows: readonly PayslipBatchRow[];
  /** The row whose pages are shown beside the list. */
  openIndex: number | null;
  disabled?: boolean;
  onRowChange: (index: number, row: PayslipBatchRow) => void;
  onOpen: (index: number) => void;
  className?: string;
};
