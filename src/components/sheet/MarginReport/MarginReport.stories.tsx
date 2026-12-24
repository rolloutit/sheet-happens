import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, userEvent, within } from "storybook/test";

import type { MarginReport as MarginReportData } from "@/src/server/margin";
import { MarginReport } from ".";

const figures = (minutes: number, revenue: number, cost: number) => ({
  ...{ minutes, revenue: revenue.toFixed(2), cost: cost.toFixed(2) },
  margin: (revenue - cost).toFixed(2),
  marginRatio: revenue === 0 ? null : (revenue - cost) / revenue,
});
const atlas = {
  ...{ projectId: "atlas", projectName: "Atlas Platform", projectColorToken: "teal" },
  ...{ billingType: "HOURLY" as const, isInternal: false },
};
const vega = {
  ...{ projectId: "vega", projectName: "Vega Integration", projectColorToken: "amber" },
  ...{ billingType: "FIXED_FEE" as const, isInternal: false },
};
const ops = {
  ...{ projectId: "ops", projectName: "Internal Tools", projectColorToken: "slate" },
  ...{ billingType: "HOURLY" as const, isInternal: true },
};

const report: MarginReportData = {
  ...{ from: "2026-10", to: "2026-11", currencyCode: "HUF" },
  totals: figures(16500, 10000000, 6250000),
  projects: [
    { ...atlas, ...figures(9600, 6000000, 3500000) },
    { ...ops, ...figures(900, 0, 250000) },
    { ...vega, ...figures(6000, 4000000, 2500000) },
  ],
  people: [
    {
      ...{ memberId: "anna", memberName: "Anna Example" },
      ...figures(10500, 6000000, 3750000),
    },
  ],
  months: [
    { month: "2026-10", ...figures(8250, 5000000, 3125000) },
    { month: "2026-11", ...figures(8250, 5000000, 3125000) },
  ],
  fixedFeeLeftOut: false,
  unlogged: null,
  missing: { clientRateMinutes: 0, rates: [], salaries: [], contributionMonths: [] },
  exchangeRates: [{ month: "2026-10", currencyCode: "EUR", hufRate: "400" }],
};

const meta = {
  title: "Sheet/MarginReport",
  component: MarginReport,
  args: {
    report,
    durationDisplayFormat: "DECIMAL_HOURS",
    clientRatesHref: "/admin/rates?tab=client-rates&clientRates=missing",
    settingsHref: "#margin-settings",
  },
} satisfies Meta<typeof MarginReport>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("38% of the revenue")).toBeVisible();
    const projects = within(canvas.getByRole("table", { name: "Margin by project" }));
    await expect(projects.getByText(/-.*250,000/)).toBeVisible();
    await expect(canvas.queryByText(/not in this table/)).toBeNull();

    await userEvent.click(canvas.getByRole("radio", { name: "By person" }));
    await expect(canvas.getByRole("table", { name: "Margin by person" })).toBeVisible();
    await expect(canvas.getByText(/not in this table/)).toBeVisible();
  },
};
export const Light: Story = { globals: { theme: "light" } };
export const Phone: Story = { parameters: { viewport: { defaultViewport: "mobile1" } } };
export const Hungarian: Story = { globals: { locale: "hu" } };

const incomplete = { margin: null, marginRatio: null };

/** Everything that can be missing at once. No row it touches shows a margin. */
export const Incomplete: Story = {
  args: {
    report: {
      ...report,
      totals: { ...report.totals, ...incomplete },
      projects: [{ ...report.projects[0]!, ...incomplete }, ...report.projects.slice(1)],
      unlogged: { cost: null, people: 2 },
      missing: {
        clientRateMinutes: 750,
        ...{ rates: ["Bence Example"], salaries: ["Anna Example"] },
        contributionMonths: ["2026-10"],
      },
      exchangeRates: [{ month: "2026-11", currencyCode: "EUR", hufRate: null }],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const projects = within(canvas.getByRole("table", { name: "Margin by project" }));
    await expect(projects.getAllByText("Incomplete")).toHaveLength(1);
    await expect(canvas.getAllByRole("listitem")).toHaveLength(5);
    await expect(
      canvas.getByText(/No exchange rate is entered for: EUR \(November 2026\)/),
    ).toBeVisible();
    await expect(canvas.getByText(/2 employees logged no hours.*once nothing is/)).toBeVisible();
  },
};

export const UnloggedSalaries: Story = {
  args: { report: { ...report, unlogged: { cost: "1500000.00", people: 1 } } },
  play: async ({ canvasElement }) => {
    const note = within(canvasElement).getByText(/1 employee logged no hours/);
    await expect(note).toHaveTextContent(/1,500,000/);
  },
};

export const FilteredByMember: Story = { args: { report: { ...report, fixedFeeLeftOut: true } } };

export const Empty: Story = {
  args: { report: { ...report, people: [], projects: [], months: [] } },
};
