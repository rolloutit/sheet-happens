import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useState } from "react";
import { expect, fn, screen, userEvent, within } from "storybook/test";

import { BillableInfo, BillableToggle } from ".";
import type { BillableToggleProps } from ".";

const labels = {
  toggle: "Billable to the client",
  about: "When to use this",
  explanation:
    "Turn this off if we don't bill this time to the client, for example onboarding, internal meetings or fixing our own mistake. It still counts towards your hours and your pay. If you are not sure, leave it on.",
};

function Controlled(props: BillableToggleProps) {
  const [billable, setBillable] = useState(props.billable);
  return (
    <div className="flex items-center gap-1 p-6">
      <BillableToggle
        {...props}
        billable={billable}
        onBillableChange={(next) => {
          setBillable(next);
          props.onBillableChange(next);
        }}
      />
      <BillableInfo labels={props.labels} />
    </div>
  );
}

const meta = {
  title: "Sheet/BillableToggle",
  component: BillableToggle,
  args: { billable: true, labels, onBillableChange: fn() },
  render: (args) => <Controlled {...args} />,
} satisfies Meta<typeof BillableToggle>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ args, canvasElement }) => {
    const toggle = within(canvasElement).getByRole("button", { name: labels.toggle });
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(toggle);
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(args.onBillableChange).toHaveBeenCalledWith(false);
  },
};

export const Off: Story = { args: { billable: false } };
export const Labelled: Story = { args: { variant: "labelled" } };
export const LabelledOff: Story = { args: { variant: "labelled", billable: false } };
export const LabelledOffLight: Story = { ...LabelledOff, globals: { theme: "light" } };
export const Disabled: Story = { args: { disabled: true } };

/** Opens on a click as well as on hover: a tooltip would never open on a phone. */
export const Explanation: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: labels.about }));
    await expect(await screen.findByText(labels.explanation)).toBeVisible();
  },
};
export const ExplanationPhone: Story = {
  ...Explanation,
  parameters: { viewport: { defaultViewport: "mobile1" } },
};
