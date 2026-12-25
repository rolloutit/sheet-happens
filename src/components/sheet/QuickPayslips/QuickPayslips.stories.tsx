import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, screen, userEvent, within } from "storybook/test";

import type { QuickPayslip, QuickPayslips as Report, QuickPayslipSplit } from "@/src/server/quick";
import { QuickPayslips, type QuickPayslipsProps } from ".";

const payslip = (memberName: string, rest: Partial<QuickPayslip> = {}): QuickPayslip => ({
  ...{ payslipId: memberName.split(" ")[0]!, memberId: memberName, memberName },
  ...{ gross: { amount: "900000.00", isApproved: false }, approvedAt: null, approvedByName: null },
  ...{ inQuick: "not_found", send: null, isReplaced: false, canApprove: true, ...rest },
});
const approved = (amount: string): Partial<QuickPayslip> => ({
  ...{ gross: { amount, isApproved: true }, approvedAt: "2026-12-07T09:30:00.000Z" },
  approvedByName: "Admin Example",
});

const report: Report = {
  ...{ month: "2026-11", quickError: null },
  payslips: [
    payslip("Anna Example"),
    payslip("Bence Example", { gross: null }),
    payslip("Csilla Example", {
      ...{ ...approved("750000.00"), canApprove: false },
      send: { status: "PENDING", lastError: null },
    }),
    payslip("Dóra Example", {
      ...{ ...approved("820000.00"), inQuick: "found", send: { status: "SENT", lastError: null } },
    }),
    payslip("Elek Example", {
      ...{ ...approved("640000.00"), inQuick: "found" },
      send: { status: "SKIPPED", lastError: "locked_differs" },
    }),
    payslip("Flóra Example", { inQuick: "found", isReplaced: true }),
    payslip("Gergő Example", { inQuick: "no_partner", canApprove: false }),
  ],
};
const split: QuickPayslipSplit = {
  ...{ payslipId: "Anna", memberName: "Anna Example", month: "2026-11" },
  ...{ grossAmount: "900000.00", currencyCode: "HUF", minutes: 7200, normMinutes: 9600 },
  ...{ holidaysMissing: false, fingerprint: "f1" },
  shares: [
    {
      ...{ costType: "Atlas", isNew: false, isRest: false, amount: "450000.00" },
      projects: [{ projectId: "p1", projectName: "Atlas app", minutes: 4800 }],
    },
    {
      ...{ costType: "Vega", isNew: true, isRest: false, amount: "225000.00" },
      projects: [{ projectId: "p2", projectName: "Vega", minutes: 2400 }],
    },
    {
      ...{ costType: "Salaries", isNew: false, projects: [], isRest: true, amount: "225000.00" },
    },
  ],
};

const meta = {
  title: "Sheet/QuickPayslips",
  component: QuickPayslips,
  args: {
    ...{ report, timezone: "Europe/Budapest", durationDisplayFormat: "DECIMAL_HOURS" },
    pairingHref: "/admin/reports/quick/pairing",
    onSplit: fn<QuickPayslipsProps["onSplit"]>(async () => ({ status: "success" as const, split })),
    onApprove: fn<QuickPayslipsProps["onApprove"]>(async () => ({
      ...{ status: "success" as const, message: "The payslip is waiting to be sent." },
    })),
  },
} satisfies Meta<typeof QuickPayslips>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvasElement }) => {
    const table = within(
      within(canvasElement).getByRole("table", { name: "Payslips of the month" }),
    );
    await expect(table.getByRole("textbox", { name: "Gross salary of Anna Example" })).toHaveValue(
      "900000",
    );
    await expect(table.getByText(/could not be read from the PDF/)).toBeVisible();
    await expect(
      table.getByRole("textbox", { name: "Gross salary of Csilla Example" }),
    ).toBeDisabled();
    await expect(table.getByText(/QUiCK keeps the old PDF/)).toBeVisible();
    // Without an amount there is nothing to divide.
    await expect(table.getByRole("button", { name: /payslip of Bence Example/ })).toBeDisabled();
    await expect(table.queryByRole("button", { name: /Gergő Example/ })).toBeNull();
  },
};
/** Nothing is sent before the split was looked at. */
export const ApprovesOne: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const gross = canvas.getByRole("textbox", { name: "Gross salary of Anna Example" });
    await userEvent.clear(gross);
    await userEvent.type(gross, "900 000,5");
    await userEvent.click(canvas.getByRole("button", { name: /payslip of Anna Example/ }));
    await expect(args.onSplit).toHaveBeenCalledWith({ payslipId: "Anna", grossAmount: "900000.5" });
    const dialog = within(await screen.findByRole("dialog", { name: "Payslip of Anna Example" }));
    const shares = within(dialog.getByRole("table", { name: "Split over the cost types" }));
    await expect(shares.getByText("To be created")).toBeVisible();
    await expect(shares.getByText(/Atlas app/)).toBeVisible();
    await expect(args.onApprove).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "Approve and send" }));
    await expect(args.onApprove).toHaveBeenCalledWith({
      ...{ payslipId: "Anna", grossAmount: "900000.00", fingerprint: "f1" },
    });
    await expect(await canvas.findByText("The payslip is waiting to be sent.")).toBeVisible();
  },
};
export const CannotBeDivided: Story = {
  args: {
    onSplit: fn<QuickPayslipsProps["onSplit"]>(async () => ({
      ...{ status: "error" as const, message: "It is not clear which cost type it belongs to." },
    })),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: /payslip of Anna Example/ }));
    await expect(await canvas.findByText(/not clear which cost type/)).toBeVisible();
    await expect(screen.queryByRole("dialog")).toBeNull();
  },
};
export const Light: Story = { globals: { theme: "light" } };
export const Phone: Story = { parameters: { viewport: { defaultViewport: "mobile1" } } };
export const Hungarian: Story = { globals: { locale: "hu" } };
export const Empty: Story = {
  args: { report: { ...report, payslips: [] } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/No payslips are uploaded/)).toBeVisible();
  },
};
export const NotConnected: Story = {
  args: {
    report: {
      ...report,
      quickError: "not_configured",
      payslips: [payslip("Anna Example", { inQuick: "not_checked", canApprove: false })],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/the access token is missing/)).toBeVisible();
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};
