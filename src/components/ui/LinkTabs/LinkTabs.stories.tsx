import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect } from "storybook/test";

import { LinkTabs } from ".";

const meta = {
  title: "UI/LinkTabs",
  component: LinkTabs,
  args: {
    label: "Rates and pay",
    items: [
      { id: "hourly-rates", label: "Hourly rates", href: "/admin/rates?tab=hourly-rates" },
      { id: "client-rates", label: "Client rates", href: "/admin/rates?tab=client-rates" },
      { id: "orders", label: "Orders", href: "/admin/rates?tab=orders" },
      { id: "salaries", label: "Base salaries and amendments", href: "/admin/rates?tab=salaries" },
    ],
    current: "client-rates",
  },
} satisfies Meta<typeof LinkTabs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("navigation", { name: "Rates and pay" })).toBeVisible();
    await expect(canvas.getAllByRole("link")).toHaveLength(4);
    await expect(canvas.getByRole("link", { current: "page" })).toHaveTextContent("Client rates");
    await expect(canvas.getByRole("link", { name: "Orders" })).toHaveAttribute(
      "href",
      "/admin/rates?tab=orders",
    );
  },
};
export const Light: Story = { globals: { theme: "light" } };
/** The tabs wrap, so all of them stay in view. */
export const Phone: Story = { parameters: { viewport: { defaultViewport: "mobile1" } } };

const barOnItsLine: Story = {
  args: { variant: "bar", className: "-mb-px" },
  render: (args) => (
    <div className="border-b border-border">
      <LinkTabs {...args} />
    </div>
  ),
};

/** The main tabs of a page, on the bottom line of the box around them. */
export const Bar: Story = {
  ...barOnItsLine,
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("link")).toHaveLength(4);
    await expect(canvas.getByRole("link", { current: "page" })).toHaveTextContent("Client rates");
  },
};
export const BarLight: Story = { ...barOnItsLine, globals: { theme: "light" } };
/** Two columns, and a line under each row. */
export const BarPhone: Story = {
  ...barOnItsLine,
  parameters: { viewport: { defaultViewport: "mobile1" } },
};
