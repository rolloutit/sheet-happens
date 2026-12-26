import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, screen, userEvent, within } from "storybook/test";

import type { PayslipSalary, SalaryProposal } from "@/src/server/salaries/payslip-salaries";
import { SalaryProposalsDialog } from ".";

const found = (memberName: string, salary: Partial<PayslipSalary> = {}): SalaryProposal => ({
  ...{ memberId: memberName.split(" ")[0]!, memberName, status: "found" },
  salary: {
    ...{ amount: "654321.00", currencyCode: "HUF", month: "2026-11" },
    ...{ validFrom: "2026-01-01", basis: "first_payslip", isUnpaid: false, ...salary },
  },
});

const proposals: SalaryProposal[] = [
  found("Anna Example"),
  found("Bence Example", { amount: "1234567.00", validFrom: "2026-04-01", basis: "change" }),
  found("Csilla Example", { validFrom: "2026-09-14", basis: "employment" }),
  found("Dóra Example", { isUnpaid: true }),
  { memberId: "Elek", memberName: "Elek Example", status: "unreadable", month: "2026-11" },
  { memberId: "Flóra", memberName: "Flóra Example", status: "no_payslip", month: null },
];

const meta = {
  title: "Sheet/SalaryProposalsDialog",
  component: SalaryProposalsDialog,
  args: {
    open: true,
    state: { status: "ready", proposals },
    onOpenChange: fn(),
    onRetry: fn(),
    onSave: fn(),
  },
} satisfies Meta<typeof SalaryProposalsDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

const person = (name: string) => within(screen.getByRole("group", { name }));

/** What is ticked is saved, as it was corrected. Somebody who was not paid is not ticked. */
export const Default: Story = {
  play: async ({ args }) => {
    const amount = person("Anna Example").getByLabelText("Gross monthly salary (HUF)");
    await expect(amount).toHaveValue("654 321");
    await expect(person("Dóra Example").getByRole("checkbox")).not.toBeChecked();
    await expect(
      person("Dóra Example").getByLabelText("Gross monthly salary (HUF)"),
    ).toBeDisabled();

    await userEvent.clear(amount);
    await userEvent.click(screen.getByRole("button", { name: "Save 3 salaries" }));
    await expect(screen.getByText("Enter an amount above zero.")).toBeVisible();
    await expect(args.onSave).not.toHaveBeenCalled();

    await userEvent.type(amount, "660 000");
    await userEvent.click(person("Csilla Example").getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: "Save 2 salaries" }));
    await expect(args.onSave).toHaveBeenCalledWith([
      { memberId: "Anna", validFrom: "2026-01-01", amount: "660000" },
      { memberId: "Bence", validFrom: "2026-04-01", amount: "1234567" },
    ]);
  },
};
export const Light: Story = { globals: { theme: "light" } };
export const Phone: Story = { parameters: { viewport: { defaultViewport: "mobile1" } } };
export const Hungarian: Story = { globals: { locale: "hu" } };

export const Loading: Story = { args: { state: { status: "loading" } } };
export const Saving: Story = { args: { pending: true } };
export const Refused: Story = {
  args: {
    error:
      "Somebody has entered the salary of one of them meanwhile. Close this window and open it again.",
  },
};
export const LoadFailed: Story = {
  args: { state: { status: "error", message: "The rates could not be loaded. Try again." } },
  play: async ({ args }) => {
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await expect(args.onRetry).toHaveBeenCalled();
  },
};

/** Nothing could be read, so there is nothing to save either. */
export const NobodyFound: Story = {
  args: { state: { status: "ready", proposals: proposals.slice(-2) } },
  play: async () => {
    await expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
    await expect(screen.getByText(/has no payslip uploaded/)).toBeVisible();
  },
};
export const Empty: Story = { args: { state: { status: "ready", proposals: [] } } };
