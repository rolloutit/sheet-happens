import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { BarChart3, Clock3, Languages, ReceiptText, Settings } from "lucide-react";
import { useState } from "react";
import { expect, fn, screen, waitFor } from "storybook/test";

import { Button } from "@/src/components/ui/Button";
import { CommandPalette, type CommandPaletteItem, type CommandPaletteProps } from ".";

const items: CommandPaletteItem[] = [
  {
    id: "new-entry",
    label: "New entry",
    group: "Functions",
    shortcut: "N",
    keywords: ["új bejegyzés log time"],
    icon: Clock3,
  },
  { id: "start-timer", label: "Start timer", group: "Functions", icon: Clock3, disabled: true },
  {
    id: "payslips",
    label: "Payslips",
    group: "Pages",
    keywords: ["bérjegyzékek"],
    icon: ReceiptText,
    href: "/payslips",
  },
  {
    id: "payslips-admin",
    label: "Payslips",
    description: "Admin",
    group: "Pages",
    keywords: ["bérjegyzékek"],
    icon: ReceiptText,
    href: "/admin/payslips",
  },
  { id: "reports", label: "Reports", group: "Pages", icon: BarChart3, href: "/admin/reports" },
  {
    id: "settings-security",
    label: "Settings: Security and sign-in",
    group: "Pages",
    keywords: ["password passkey"],
    icon: Settings,
    searchOnly: true,
    href: "/settings?section=security",
  },
  {
    id: "language-hu",
    label: "Switch to Hungarian",
    group: "Functions",
    icon: Languages,
    searchOnly: true,
  },
];

const labels: CommandPaletteProps["labels"] = {
  title: "Jump anywhere",
  description: "Search pages and functions.",
  search: "Search pages and functions",
  results: "Results",
  resultCount: (count) => `${count} results`,
  empty: "No page or function matches.",
  close: "Close",
  hints: { move: "move", open: "open", newTab: "open in new tab" },
};

function ControlledPalette(args: CommandPaletteProps) {
  const [open, setOpen] = useState(args.open);

  return (
    <>
      <Button type="button" variant="soft" onClick={() => setOpen(true)}>
        Open palette
      </Button>
      <CommandPalette
        {...args}
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          args.onOpenChange(next);
        }}
      />
    </>
  );
}

const meta = {
  title: "Layout/CommandPalette",
  component: CommandPalette,
  tags: ["autodocs"],
  args: {
    items,
    labels,
    open: true,
    onOpenChange: fn(),
    onSelect: fn(),
  },
  render: (args) => <ControlledPalette {...args} />,
} satisfies Meta<typeof CommandPalette>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing typed: everything in its own order, without the items that only a search brings up. */
export const Default: Story = {
  play: async () => {
    await expect(await screen.findByRole("option", { name: "Reports" })).toBeVisible();
    await expect(screen.queryByRole("option", { name: /security/i })).not.toBeInTheDocument();
  },
};

export const Light: Story = { ...Default, globals: { theme: "light" } };

export const Mobile: Story = {
  ...Default,
  parameters: { viewport: { defaultViewport: "mobile1" } },
};

/** Arrow keys skip the disabled row and Enter opens the selected one. */
export const KeyboardSelection: Story = {
  play: async ({ args, userEvent }) => {
    await waitFor(() => expect(screen.getByRole("combobox")).toHaveFocus());
    await userEvent.keyboard("{ArrowDown}{Enter}");

    await expect(args.onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "payslips" }), {
      newTab: false,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  },
};

/** Accents are optional and the other language works too. */
export const SearchInOtherLanguage: Story = {
  play: async ({ args, userEvent }) => {
    await userEvent.type(await screen.findByRole("combobox"), "berjegyzek");
    await expect(screen.getAllByRole("option")).toHaveLength(2);

    await userEvent.type(screen.getByRole("combobox"), " admin");
    await expect(screen.getAllByRole("option")).toHaveLength(1);

    // With the modifier, a place opens in a new tab.
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await expect(args.onSelect).toHaveBeenCalledTimes(1);
    await expect(args.onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: "payslips-admin" }),
      { newTab: true },
    );
  },
};

export const EmptySearch: Story = {
  play: async ({ userEvent }) => {
    await userEvent.type(await screen.findByRole("combobox"), "zzz");
    await expect(screen.getByRole("status")).toHaveTextContent(/no page or function matches/i);
  },
};

/** Closing gives the focus back, and the next opening starts from an empty field. */
export const ReopensEmpty: Story = {
  args: { open: false },
  play: async ({ canvas, userEvent }) => {
    const trigger = canvas.getByRole("button", { name: "Open palette" });

    await userEvent.click(trigger);
    await userEvent.type(await screen.findByRole("combobox"), "reports");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());

    await userEvent.click(trigger);
    await expect(await screen.findByRole("combobox")).toHaveValue("");
  },
};
