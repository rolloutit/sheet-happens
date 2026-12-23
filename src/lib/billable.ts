/**
 * Whether the client is billed for an entry. Hours on an internal project never are, whatever the
 * entry's own flag says; the flag is left as it was, so changing the project back restores it.
 *
 * About the client only: a contractor is paid for a non-billable hour like for any other, so nothing
 * that calculates worked hours, timesheets or pay may read this.
 */
export function isEffectivelyBillable(
  entry: { billable: boolean },
  project: { isInternal: boolean },
) {
  return entry.billable && !project.isInternal;
}

/** Which time a list or a report shows, by whether the client is billed for it. */
export const billingFilters = ["all", "billable", "nonbillable"] as const;

export type BillingFilter = (typeof billingFilters)[number];

export function parseBillingFilter(value: unknown): BillingFilter {
  return billingFilters.find((filter) => filter === value) ?? "all";
}

/** `billable` is the effective value, see {@link isEffectivelyBillable}. */
export function matchesBilling(billable: boolean, filter: BillingFilter) {
  return filter === "all" || billable === (filter === "billable");
}
