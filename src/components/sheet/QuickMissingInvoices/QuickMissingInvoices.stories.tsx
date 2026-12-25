import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, screen, userEvent, within } from "storybook/test";

import type { QuickMissingInvoice, QuickMissingInvoices as Report } from "@/src/server/quick";
import { QuickMissingInvoices } from ".";

const invoice = (
  invoiceNumber: string,
  memberName: string,
  rest: Partial<QuickMissingInvoice> = {},
): QuickMissingInvoice => ({
  ...{ invoiceId: invoiceNumber, timesheetId: `sheet-${invoiceNumber}`, invoiceNumber },
  ...{ memberId: memberName, memberName, isCancellation: false, month: "2026-11" },
  ...{ amount: "1200000.00", currencyCode: "HUF", acceptedAt: "2026-12-07T09:30:00.000Z" },
  ...{ reason: "not_found", canSend: true, send: null, ...rest },
});

const report: Report = {
  ...{ from: "2026-06", to: "2026-12", acceptedCount: 42, quickError: null },
  sendsOnAccept: false,
  invoices: [
    invoice("E-2026-11", "Béla Example"),
    invoice("CE-0042", "Cili Example", {
      ...{ amount: "3150.50", currencyCode: "EUR", reason: "no_partner", canSend: false },
    }),
    invoice("2026/88", "Dénes Example", {
      canSend: false,
      send: { status: "PENDING", lastError: null },
    }),
    invoice("ST-7", "Emma Example", {
      ...{ month: "2026-10", amount: "-450000.00", isCancellation: true, canSend: false },
    }),
    invoice("FK-19", "Ferenc Example", {
      ...{ month: "2026-10", send: { status: "FAILED", lastError: "unclear" } },
    }),
    invoice("GG-3", "Gizi Example", {
      ...{ month: "2026-10", reason: "not_split" },
      send: { status: "SKIPPED", lastError: "locked_differs" },
    }),
  ],
};

const meta = {
  title: "Sheet/QuickMissingInvoices",
  component: QuickMissingInvoices,
  args: {
    ...{ report, timezone: "Europe/Budapest", pairingHref: "/admin/reports/quick/pairing" },
    onSend: fn(async () => ({
      ...{ status: "success" as const, message: "The invoice is waiting to be sent." },
    })),
  },
} satisfies Meta<typeof QuickMissingInvoices>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/5 of them are not in QUiCK/)).toBeVisible();
    const table = within(canvas.getByRole("table", { name: "Accepted invoices not in QUiCK" }));
    await expect(table.getByRole("link", { name: "E-2026-11" })).toHaveAttribute(
      "href",
      "/admin/timesheets/sheet-E-2026-11",
    );
    await expect(table.getByText("Cancellation")).toBeVisible();
    await expect(table.getByText("By hand in QUiCK")).toBeVisible();
    await expect(table.getByText(/may have arrived/)).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Open the pairing" })).toBeVisible();
  },
};
/** Sending writes to the books, so it is asked first. */
export const SendsOne: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole("button", { name: /^Send / })).toHaveLength(3);
    await userEvent.click(canvas.getByRole("button", { name: "Send E-2026-11 to QUiCK" }));
    const dialog = within(await screen.findByRole("dialog"));
    await expect(dialog.getByText(/Béla Example/)).toBeVisible();
    await expect(args.onSend).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "Send to QUiCK" }));
    await expect(args.onSend).toHaveBeenCalledWith("E-2026-11");
    await expect(await canvas.findByText("The invoice is waiting to be sent.")).toBeVisible();
  },
};
export const SendsOnAccept: Story = {
  args: { report: { ...report, sendsOnAccept: true } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/sent when it is accepted/)).toBeVisible();
  },
};
export const Light: Story = { globals: { theme: "light" } };
export const Phone: Story = { parameters: { viewport: { defaultViewport: "mobile1" } } };
export const Hungarian: Story = { globals: { locale: "hu" } };
export const NothingMissing: Story = {
  args: { report: { ...report, invoices: [] } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/Every one of them is in QUiCK/)).toBeVisible();
  },
};
export const NoInvoices: Story = {
  args: { report: { ...report, acceptedCount: 0, invoices: [] } },
};
export const NotConnected: Story = {
  args: { report: { ...report, invoices: null, quickError: "not_configured" } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/the access token is missing/)).toBeVisible();
    await expect(canvas.queryByRole("table")).toBeNull();
  },
};
