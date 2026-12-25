import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, userEvent, within } from "storybook/test";

import type { RevenueReport as RevenueReportData } from "@/src/server/client-billing";
import { RevenueReport } from ".";

const eur = (amount: string) => ({ currencyCode: "EUR", amount });
const atlas = {
  ...{ projectId: "atlas", projectName: "Atlas Platform", projectColorToken: "teal" },
  billingType: "HOURLY" as const,
};
const vega = {
  ...{ projectId: "vega", projectName: "Vega Integration", projectColorToken: "amber" },
  billingType: "FIXED_FEE" as const,
};
const anna = { memberId: "anna", memberName: "Anna Example" };
const bence = { memberId: "bence", memberName: "Bence Example" };

const report: RevenueReportData = {
  ...{ from: "2026-10", to: "2026-11" },
  totals: {
    ...{ billableMinutes: 15600, nonBillableMinutes: 900, missingRateMinutes: 0 },
    revenue: [eur("29800.00")],
  },
  people: [
    {
      ...anna,
      ...{ billableMinutes: 9600, nonBillableMinutes: 900, missingRateMinutes: 0 },
      revenue: [eur("14800.00")],
    },
    {
      ...bence,
      ...{ billableMinutes: 6000, nonBillableMinutes: 0, missingRateMinutes: 0 },
      revenue: [],
    },
  ],
  projects: [
    {
      ...atlas,
      ...{ billableMinutes: 9600, nonBillableMinutes: 900, missingRateMinutes: 0 },
      revenue: [eur("14800.00")],
    },
    {
      ...vega,
      ...{ billableMinutes: 6000, nonBillableMinutes: 0, missingRateMinutes: 0 },
      revenue: [eur("15000.00")],
    },
  ],
  months: [
    {
      month: "2026-10",
      ...{ billableMinutes: 7800, nonBillableMinutes: 900, missingRateMinutes: 0 },
      revenue: [eur("22200.00")],
    },
    {
      month: "2026-11",
      ...{ billableMinutes: 7800, nonBillableMinutes: 0, missingRateMinutes: 0 },
      revenue: [eur("7600.00")],
    },
  ],
  lines: [
    {
      ...{ ...atlas, ...anna },
      ...{ billableMinutes: 9600, nonBillableMinutes: 900, missingRateMinutes: 0 },
      revenue: [eur("14800.00")],
      rates: [
        { hourlyRate: "90", currencyCode: "EUR", minutes: 4800 },
        { hourlyRate: "95", currencyCode: "EUR", minutes: 4800 },
      ],
    },
    {
      ...{ ...vega, ...bence },
      ...{ billableMinutes: 6000, nonBillableMinutes: 0, missingRateMinutes: 0 },
      ...{ revenue: [], rates: [] },
    },
  ],
  fixedFees: [
    {
      ...{ projectId: vega.projectId, projectName: vega.projectName },
      ...{ projectColorToken: vega.projectColorToken, minutes: 6000 },
      ...{ fees: [eur("15000.00")], effectiveRate: eur("150.00") },
    },
  ],
  feesLeftOut: false,
  declaredRateChanges: [],
};

const meta = {
  title: "Sheet/RevenueReport",
  component: RevenueReport,
  args: {
    report,
    durationDisplayFormat: "DECIMAL_HOURS",
    ratesHref: "/admin/rates?tab=client-rates&clientRates=missing",
  },
} satisfies Meta<typeof RevenueReport>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Each view is a table of its own, and the last one shows the rates behind the amounts. */
export const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("table", { name: "Revenue by person" })).toBeVisible();
    await expect(canvas.getByText(/they are not in this table/)).toBeVisible();

    await userEvent.click(canvas.getByRole("radio", { name: "Person and project" }));
    const lines = within(canvas.getByRole("table", { name: "Revenue by person and project" }));
    await expect(lines.getByText(/90 EUR\/h × 80/)).toBeVisible();

    await userEvent.click(canvas.getByRole("radio", { name: "By month" }));
    await expect(canvas.queryByText(/they are not in this table/)).toBeNull();
  },
};
export const Light: Story = { globals: { theme: "light" } };
export const Phone: Story = { parameters: { viewport: { defaultViewport: "mobile1" } } };
export const Hungarian: Story = { globals: { locale: "hu" } };

/** Two currencies side by side, and everything the reader has to know about the numbers. */
export const Incomplete: Story = {
  args: {
    report: {
      ...report,
      totals: {
        ...report.totals,
        missingRateMinutes: 750,
        revenue: [eur("29800.00"), { currencyCode: "HUF", amount: "1250000.00" }],
      },
      declaredRateChanges: [
        { memberName: anna.memberName, projectName: atlas.projectName, month: "2026-10" },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/12\.5.* of billable time has no client rate/)).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Enter the rates" })).toBeVisible();
    await expect(
      canvas.getByText(/earlier rate: Anna Example, Atlas Platform \(October 2026\)/),
    ).toBeVisible();
    await expect(canvas.getByText("Currencies are not added together.")).toBeVisible();
  },
};

export const FilteredByMember: Story = {
  args: { report: { ...report, fixedFees: [], feesLeftOut: true } },
};

export const Empty: Story = {
  args: {
    report: {
      ...report,
      ...{ people: [], projects: [], months: [], lines: [], fixedFees: [] },
    },
  },
};
