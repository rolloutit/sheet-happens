import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, screen, userEvent, within } from "storybook/test";

import { SignedCopyDialog } from ".";

const meta = {
  title: "Sheet/SignedCopyDialog",
  component: SignedCopyDialog,
  args: {
    open: true,
    kind: "order",
    subject: "Example Contractor, Aurora Portal",
    pay: "40 EUR/h",
    date: "Feb 1, 2027",
    onOpenChange: fn(),
    onSubmit: fn(),
  },
} satisfies Meta<typeof SignedCopyDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ args }) => {
    const element = await screen.findByRole("dialog");
    const dialog = within(element);
    const input = element.querySelector<HTMLInputElement>('input[type="file"]')!;
    const submit = dialog.getByRole("button", { name: "Upload" });
    const confirm = dialog.getByRole("checkbox");
    const pdf = new File(["%PDF-"], "signed.pdf", { type: "application/pdf" });

    await userEvent.upload(input, pdf);
    await expect(submit).toBeDisabled();
    await userEvent.click(confirm);
    await expect(submit).toBeEnabled();

    // Another file has not been checked yet.
    await userEvent.upload(input, new File(["%PDF-"], "other.pdf", { type: "application/pdf" }));
    await expect(confirm).not.toBeChecked();
    await userEvent.click(confirm);
    await userEvent.click(submit);
    await expect(args.onSubmit).toHaveBeenCalledTimes(1);
  },
};

export const Amendment: Story = {
  args: { kind: "amendment", subject: "Example Employee", pay: "345,000 HUF/month" },
};
/** About no pay: only the last day is to be checked. */
export const Termination: Story = {
  args: { kind: "employerNotice", subject: "Example Employee", pay: undefined },
};
export const Uploading: Story = { args: { pending: true } };
export const Failed: Story = { args: { error: "Only a PDF can be uploaded." } };
export const Mobile: Story = { parameters: { viewport: { defaultViewport: "mobile1" } } };
