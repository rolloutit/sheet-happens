import type { DurationDisplayFormat } from "@/src/lib/formatting";
import type { QuickPayslips, QuickPayslipSplit } from "@/src/server/quick";

type PayslipInput = { payslipId: string; grossAmount: string };

export type QuickPayslipsProps = {
  report: QuickPayslips;
  /** The admin's, for the days the payslips were approved on. */
  timezone: string;
  durationDisplayFormat: DurationDisplayFormat;
  /** Where people are paired with a partner. */
  pairingHref: string;
  /** Works out the split of one payslip, to be looked at. */
  onSplit: (
    input: PayslipInput,
  ) => Promise<
    { status: "success"; split: QuickPayslipSplit } | { status: "error"; message: string }
  >;
  /** Approves the split that was looked at, and asks for it to be sent. */
  onApprove: (
    input: PayslipInput & { fingerprint: string },
  ) => Promise<{ status: "success" | "error"; message: string }>;
};
