import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import type { QuickMissingInvoice, QuickMissingInvoices as Report } from "@/src/server/quick";
import { QuickMissingInvoices } from ".";

const invoice = (
  invoiceNumber: string,
  memberName: string,
  rest: Partial<QuickMissingInvoice> = {},
): QuickMissingInvoice => ({
  ...{ invoiceId: invoiceNumber, timesheetId: `sheet-${invoiceNumber}`, invoiceNumber },
  ...{ memberId: memberName, memberName, isCancellation: false, month: "2026-11" },
  ...{ hasUsableNumber: true },
  ...{ amount: "1200000.00", currencyCode: "HUF", acceptedAt: "2026-12-07T09:30:00.000Z" },
  ...{ reason: "not_found", canSend: true, send: null, suspect: null, ...rest },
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
    onDecide: fn(async () => ({ status: "success" as const, message: "Saved." })),
    onSuggestNumbers: fn(async () => ({
      status: "success" as const,
      suggestions: [
        {
          ...{ invoiceNumber: "E-2026-12", isOnPdf: true },
          inQuick: { amount: "1200000.00", currencyCode: "HUF" },
        },
      ],
    })),
    onCorrectNumber: fn(async () => ({ status: "success" as const, message: "Number corrected." })),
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
const suspect = {
  ...{ expenseId: 7, invoiceNumber: "E-2026-l1", partnerName: "Béla Example e.v." },
  ...{ amount: "1200000.00", currencyCode: "HUF", fulfilledOn: "2026-11-30" },
  filename: "invoice-november.pdf",
};
/** It may be there already: nothing is uploaded until somebody has decided. */
export const MayBeThere: Story = {
  args: {
    report: {
      ...report,
      invoices: [
        invoice("E-2026-11", "Béla Example", {
          send: { status: "PENDING", lastError: "number_differs" },
          suspect,
        }),
        invoice("CS-4", "Csaba Example", {
          send: { status: "PENDING", lastError: "maybe_there" },
          suspect: {
            ...{ expenseId: 8, invoiceNumber: null, partnerName: null, amount: null },
            ...{ currencyCode: null, fulfilledOn: null, filename: "IMG_0042.jpg" },
          },
        }),
      ],
    },
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const table = within(canvas.getByRole("table"));
    await expect(table.getByText(/E-2026-l1.*invoice-november.pdf/)).toBeVisible();
    await expect(table.getByText(/no invoice number, no amount yet, IMG_0042.jpg/)).toBeVisible();
    await expect(table.getAllByText("May already be there")).toHaveLength(2);
    await expect(table.queryByText("Not found in QUiCK")).toBeNull();
    await expect(canvas.queryByRole("button", { name: /^Send / })).toBeNull();

    await userEvent.click(canvas.getByRole("button", { name: "E-2026-11: this is it in QUiCK" }));
    const same = within(await screen.findByRole("dialog"));
    await expect(same.getByText(/Nothing is uploaded/)).toBeVisible();
    await userEvent.click(same.getByRole("button", { name: "Yes, this is it" }));
    await expect(args.onDecide).toHaveBeenLastCalledWith({
      ...{ invoiceId: "E-2026-11", expenseId: 7, isSame: true },
    });

    const other = await canvas.findByRole("button", {
      name: "CS-4: the one in QUiCK is another invoice",
    });
    await waitFor(() => expect(other).toBeEnabled());
    await userEvent.click(other);
    const dialog = within(await screen.findByRole("dialog"));
    await expect(dialog.getByText(/the PDF is uploaded/)).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Yes, another one" }));
    await expect(args.onDecide).toHaveBeenLastCalledWith({
      ...{ invoiceId: "CS-4", expenseId: 8, isSame: false },
    });
    await expect(args.onSend).not.toHaveBeenCalled();
  },
};
export const MayBeThereOnPhone: Story = {
  ...{ args: MayBeThere.args, globals: { locale: "hu" } },
  parameters: { viewport: { defaultViewport: "mobile1" } },
};
const wrongNumber: Report = {
  ...report,
  invoices: [
    invoice("11111111-11111111-11111111", "Béla Example", {
      ...{ hasUsableNumber: false, canSend: false },
      send: { status: "PENDING", lastError: "invalid_number" },
    }),
    invoice("E-2026-11", "Cili Example"),
  ],
};
/** A bank account number was given for it. It cannot be sent, only corrected. */
export const CorrectsNumber: Story = {
  args: { report: wrongNumber },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const table = within(canvas.getByRole("table"));
    await expect(table.getByText("Wrong number")).toBeVisible();
    await expect(canvas.getAllByRole("button", { name: /^Send / })).toHaveLength(1);
    await userEvent.click(
      canvas.getByRole("button", { name: /Correct the number of 11111111-11111111-11111111/ }),
    );
    const dialog = within(await screen.findByRole("dialog"));
    await expect(dialog.getByRole("link", { name: "Open the invoice" })).toHaveAttribute(
      "href",
      "/admin/timesheets/sheet-11111111-11111111-11111111/invoice/11111111-11111111-11111111",
    );
    await expect(dialog.getByText(/goes on after the correction/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Save the number" })).toBeDisabled();
    await userEvent.click(await dialog.findByRole("button", { name: /E-2026-12/ }));
    await expect(dialog.getByRole("textbox", { name: /Right number/ })).toHaveValue("E-2026-12");
    await userEvent.click(dialog.getByRole("button", { name: "Save the number" }));
    await expect(args.onCorrectNumber).toHaveBeenCalledWith({
      ...{ invoiceId: "11111111-11111111-11111111", from: "11111111-11111111-11111111" },
      ...{ to: "E-2026-12", isShared: false },
    });
    await expect(await canvas.findByText("Number corrected.")).toBeVisible();
  },
};
/** The number is on the invoice of another month: saved only when it is one invoice for both. */
export const CorrectsToSharedNumber: Story = {
  args: {
    report: wrongNumber,
    onSuggestNumbers: fn(async () => ({ status: "success" as const, suggestions: [] })),
    onCorrectNumber: fn(async ({ isShared }: { isShared: boolean }) =>
      isShared
        ? { status: "success" as const, message: "Number corrected." }
        : { status: "shared" as const, months: ["2026-10"] },
    ),
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: /number of 11111111/ }));
    const dialog = within(await screen.findByRole("dialog"));
    await expect(await dialog.findByText(/No number was found/)).toBeVisible();
    const input = dialog.getByRole("textbox", { name: /Right number/ });
    await userEvent.type(input, "E-10");
    await userEvent.click(dialog.getByRole("button", { name: "Save the number" }));
    await expect(await dialog.findByText(/used here too: October 2026/)).toBeVisible();
    // Another number is asked about again.
    await userEvent.type(input, "0");
    await expect(dialog.queryByText(/used here too/)).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Save the number" }));
    await userEvent.click(await dialog.findByRole("button", { name: "Yes, it is one invoice" }));
    await expect(args.onCorrectNumber).toHaveBeenLastCalledWith(
      expect.objectContaining({ to: "E-100", isShared: true }),
    );
    await expect(await canvas.findByText("Number corrected.")).toBeVisible();
  },
};
export const WrongNumberOnPhone: Story = {
  ...{ args: { report: wrongNumber }, globals: { locale: "hu" } },
  parameters: { viewport: { defaultViewport: "mobile1" } },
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
