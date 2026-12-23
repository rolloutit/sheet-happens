import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect } from "storybook/test";

import { TimesheetStepper } from ".";

const meta = {
  title: "Sheet/TimesheetStepper",
  component: TimesheetStepper,
  globals: {
    theme: "light",
    locale: "hu",
  },
  args: {
    status: "approved",
  },
} satisfies Meta<typeof TimesheetStepper>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Approved: Story = {
  play: async ({ canvas }) => {
    const current = canvas
      .getByText("Approved")
      .parentElement?.querySelector("[aria-current='step']");
    await expect(current).toBeTruthy();
  },
};

export const Rejected: Story = {
  args: {
    status: "rejected",
  },
};

export const InvoiceRejected: Story = {
  args: {
    status: "invoice_rejected",
  },
};

export const AwaitingPayment: Story = {
  args: {
    status: "accepted",
  },
};

export const LockedExplanations: Story = {
  args: {
    status: "submitted",
    lockedDescriptions: {
      approved: "Available after an admin approves the submitted timesheet.",
      invoiced: "Invoice upload is available after approval.",
      paid: "An admin closes this step after payment.",
    },
  },
};

/**
 * The steps scroll inside their own box. The grid around them has to stay as wide as the phone: its
 * auto track is what used to take the stepper's minimum width and stretch the whole page.
 */
export const NarrowContainer: Story = {
  decorators: [
    (Story) => (
      <div data-testid="phone" className="w-[278px]">
        <div className="grid">
          <div>
            <Story />
          </div>
        </div>
      </div>
    ),
  ],
  play: async ({ canvas }) => {
    const phone = canvas.getByTestId("phone");
    await expect(phone.scrollWidth).toBe(phone.clientWidth);

    const scroller = canvas.getByRole("list").parentElement!;
    await expect(scroller.clientWidth).toBe(phone.clientWidth);
    await expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
  },
};

export const CustomSteps: Story = {
  args: {
    steps: [
      { id: "draft", label: "Draft", state: "done" },
      { id: "review", label: "Review", state: "current" },
      { id: "finance", label: "Finance", state: "locked" },
    ],
  },
};
