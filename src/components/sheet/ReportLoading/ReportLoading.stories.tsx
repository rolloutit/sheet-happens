import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect } from "storybook/test";

import { ReportLoading } from ".";

const meta = {
  title: "Sheet/ReportLoading",
  component: ReportLoading,
  args: { label: "Loading from QUiCK…" },
} satisfies Meta<typeof ReportLoading>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Loading from QUiCK…");
  },
};
export const Light: Story = { globals: { theme: "light" } };
export const Phone: Story = { parameters: { viewport: { defaultViewport: "mobile1" } } };
