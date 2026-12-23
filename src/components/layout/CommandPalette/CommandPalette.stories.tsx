import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { BarChart3, Clock3, Languages, List, ReceiptText, Settings, User } from "lucide-react";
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
  empty: "Nothing matches.",
  searching: "Searching...",
  failed: "Data search failed just now.",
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
    await expect(screen.getByRole("status")).toHaveTextContent(/nothing matches/i);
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

const people: CommandPaletteItem[] = [
  { id: "data:1", label: "Repa Lena", description: "lena@example.com", group: "People" },
  {
    id: "data:2",
    label: "Report Bela, an unusually long name that has to be cut on a phone",
    description: "bela@example.com",
    badge: "inactive",
    group: "People",
  },
].map((item) => ({ ...item, icon: User, href: `/admin/people?member=${item.id}` }));

const findPeople: CommandPaletteProps["search"] = async (query) => [
  ...people.filter(({ label }) => label.toLowerCase().includes(query)),
  {
    id: "data:more",
    label: "Open all 23 in the list",
    group: "People",
    icon: List,
    href: "/admin/people",
    onward: true,
  },
];

/** What is found elsewhere comes below the pages and functions, which do not move. */
export const FoundData: Story = {
  args: { search: findPeople },
  play: async ({ args, userEvent }) => {
    await userEvent.type(await screen.findByRole("combobox"), "rep");
    await expect(screen.getByRole("option", { name: "Reports" })).toBeVisible();

    await expect(await screen.findByRole("option", { name: /Repa Lena/ })).toBeVisible();
    const options = screen.getAllByRole("option");
    await expect(options[0]).toHaveAccessibleName("Reports");
    await expect(options[0]).toHaveAttribute("aria-selected", "true");
    await expect(options.at(-1)).toHaveAccessibleName("Open all 23 in the list");
    // The way onward is not a result.
    await expect(screen.getByRole("status")).toHaveTextContent("3 results");

    await userEvent.keyboard("{ArrowDown}{Control>}{Enter}{/Control}");
    await expect(args.onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "data:1" }), {
      newTab: true,
    });
  },
};

const showFoundData: Story["play"] = async ({ userEvent }) => {
  await userEvent.type(await screen.findByRole("combobox"), "rep");
  await expect(await screen.findByRole("option", { name: /Repa Lena/ })).toBeVisible();
};

export const FoundDataLight: Story = {
  args: { search: findPeople },
  globals: { theme: "light" },
  play: showFoundData,
};

export const FoundDataMobile: Story = {
  args: { search: findPeople },
  parameters: { viewport: { defaultViewport: "mobile1" } },
  play: showFoundData,
};

/** The first data row is selected by itself when nothing else matched, also for the next text. */
export const FoundDataOnly: Story = {
  args: { search: findPeople },
  play: async ({ args, userEvent }) => {
    const field = await screen.findByRole("combobox");
    await userEvent.type(field, "repa");
    const row = await screen.findByRole("option", { name: /Repa Lena/ });
    await waitFor(() => expect(row).toHaveAttribute("aria-selected", "true"));

    await userEvent.type(field, " l");
    // The old row is still there, but it answers the previous text.
    await expect(screen.getByRole("option", { name: /Repa Lena/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await waitFor(() =>
      expect(screen.getByRole("option", { name: /Repa Lena/ })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );

    await userEvent.keyboard("{Enter}");
    await expect(args.onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "data:1" }), {
      newTab: false,
    });
  },
};

export const Searching: Story = {
  args: { search: () => new Promise<never>(() => {}) },
  play: async ({ userEvent }) => {
    const field = await screen.findByRole("combobox");
    await userEvent.type(field, "zzz");
    await expect(screen.getByRole("status")).toHaveTextContent("Searching...");
  },
};

/** Pages and functions go on working when the data search does not. */
export const SearchFailed: Story = {
  args: { search: () => Promise.reject(new Error("offline")) },
  play: async ({ userEvent }) => {
    await userEvent.type(await screen.findByRole("combobox"), "rep");
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(/1 results.*failed just now/),
    );
    await expect(screen.getByRole("option", { name: "Reports" })).toBeVisible();
  },
};
