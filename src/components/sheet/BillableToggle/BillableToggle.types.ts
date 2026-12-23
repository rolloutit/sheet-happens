export type BillableToggleLabels = {
  /** The toggle's constant name; `aria-pressed` carries the state — `Billable to the client`. */
  toggle: string;
  /** Name of the info button — `When to use this`. */
  about: string;
  /** What the info button opens. */
  explanation: string;
};

export type BillableToggleProps = {
  billable: boolean;
  labels: BillableToggleLabels;
  /** `icon`: the `$` alone. `labelled`: with its name beside it, for forms. */
  variant?: "icon" | "labelled";
  disabled?: boolean;
  className?: string;
  onBillableChange: (billable: boolean) => void;
};

export type BillableInfoProps = {
  labels: Pick<BillableToggleLabels, "about" | "explanation">;
  className?: string;
};
