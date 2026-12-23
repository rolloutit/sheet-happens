import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect } from "storybook/test";

import { Button } from "@/src/components/ui/Button";
import { AttentionBadge } from ".";

const meta = {
  title: "UI/AttentionBadge",
  component: AttentionBadge,
  args: { label: "2 members need a decision" },
} satisfies Meta<typeof AttentionBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Light: Story = { globals: { theme: "light" } };

export const InButton: Story = {
  render: (args) => (
    <Button variant="soft">
      Inactive members
      <AttentionBadge {...args} />
    </Button>
  ),
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", { name: /^Inactive members\s*, 2 members need a decision$/ }),
    ).toBeVisible();
  },
};
