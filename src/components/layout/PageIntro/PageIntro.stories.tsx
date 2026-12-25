import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { UserPlus, UserX } from "lucide-react";
import { expect, within } from "storybook/test";

import { Badge } from "@/src/components/ui/Badge";
import { Button } from "@/src/components/ui/Button";
import { PageIntro } from ".";

const meta = {
  title: "Layout/PageIntro",
  component: PageIntro,
  tags: ["autodocs"],
  parameters: { layout: "padded" },
  args: {
    description:
      "Invite contractors and employees, manage access, and keep the profile data that time tracking needs.",
  },
} satisfies Meta<typeof PageIntro>;

export default meta;
type Story = StoryObj<typeof meta>;

const figuresAndButtons = (
  <>
    <div className="grid min-w-48 grid-cols-2 gap-2 rounded-[var(--radius-lg)] border border-border bg-card p-3 text-center">
      <div>
        <p className="text-2xl font-semibold text-foreground">9</p>
        <p className="font-ui text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
          Members
        </p>
      </div>
      <div>
        <p className="text-2xl font-semibold text-accent">2</p>
        <p className="font-ui text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
          Invited
        </p>
      </div>
    </div>
    <Button variant="soft" icon={UserX}>
      Inactive members
    </Button>
    <Button icon={UserPlus}>Invite member</Button>
  </>
);

/** A page the shell's header names: only what the page is for. */
export const DescriptionOnly: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole("heading")).not.toBeInTheDocument();
  },
};

export const WithFiguresAndButtons: Story = {
  args: { actions: figuresAndButtons },
};

export const WithFiguresAndButtonsLight: Story = {
  args: { actions: figuresAndButtons },
  globals: { theme: "light" },
};

export const Mobile: Story = {
  args: { actions: figuresAndButtons },
  globals: { viewport: { value: "mobile1", isRotated: false } },
};

/** A page about one thing the header cannot name: the title is the page's `h1`. */
export const NamedByBody: Story = {
  args: {
    title: "Inactive members",
    description: "Members who have logged no time for at least a year.",
    actions: <Button variant="ghost">Back to people</Button>,
  },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole("heading", { level: 1, name: "Inactive members" }),
    ).toBeVisible();
  },
};

/** The eyebrow says what neither the header nor the title does, such as the type of a document. */
export const Document: Story = {
  args: {
    eyebrow: "Contract amendment",
    title: "Sample Employee",
    description: (
      <>
        SAMPLE-2026-V1 <Badge>Draft</Badge>
      </>
    ),
  },
};
