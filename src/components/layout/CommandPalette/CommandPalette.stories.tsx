import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import {
  BarChart3,
  Clock3,
  Info,
  Languages,
  List,
  Plus,
  ReceiptText,
  Settings,
  User,
} from "lucide-react";
import { useState } from "react";
import { expect, fireEvent, fn, screen, waitFor } from "storybook/test";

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
  recent: "Recently opened",
  searchInside: "Filter this list",
  back: (name) => `Back from ${name}`,
  insideFailed: "This list could not be loaded just now.",
  hints: {
    move: "move",
    open: "open",
    newTab: "open in new tab",
    inside: "look inside",
    back: "step back",
  },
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

const lena: CommandPaletteItem = { ...people[0]!, id: "data:lena", hasInside: true };
const recent: CommandPaletteProps["recent"] = {
  count: 2,
  load: async () => [
    { ...lena, description: "People · lena@example.com", group: "Recently opened" },
    {
      id: "data:payslip",
      label: "Repa Lena",
      description: "Payslips · March 2025",
      group: "Recently opened",
      icon: ReceiptText,
      href: "/admin/payslips",
    },
  ],
};

/** Two places are held for them while they load; then the first one is selected. */
export const Recent: Story = {
  args: { recent },
  play: async ({ args, userEvent }) => {
    const row = await screen.findByRole("option", { name: /Payslips · March 2025/ });
    const options = screen.getAllByRole("option");
    await expect(options[1]).toBe(row);
    await waitFor(() => expect(options[0]).toHaveAttribute("aria-selected", "true"));

    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect(args.onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: "data:payslip" }),
      { newTab: false },
    );
  },
};

export const RecentLight: Story = {
  args: { recent },
  globals: { theme: "light" },
  play: async () => {
    await expect(await screen.findByRole("option", { name: /Payslips · March/ })).toBeVisible();
  },
};

/** Nothing is missing from the list below while they load, or when they cannot be loaded. */
export const RecentLoading: Story = {
  args: { recent: { count: 2, load: () => new Promise<never>(() => {}) } },
  play: async () => {
    await expect(await screen.findByText("Recently opened")).toBeVisible();
    await expect(screen.getAllByRole("option")[0]).toHaveAccessibleName("New entry N");
  },
};

export const RecentFailed: Story = {
  args: { recent: { count: 2, load: () => Promise.reject(new Error("offline")) } },
  play: async () => {
    await waitFor(() => expect(screen.queryByText("Recently opened")).not.toBeInTheDocument());
    await expect(screen.getAllByRole("option")[0]).toHaveAccessibleName("New entry N");
  },
};

const inside: Record<string, CommandPaletteItem[]> = {
  "data:lena": [
    { id: "inside:rates", label: "Rates", icon: BarChart3, group: "Repa Lena", href: "/rates" },
    { id: "inside:leave", label: "Leave", icon: Clock3, group: "Repa Lena", href: "/leave" },
    {
      id: "data:atlas",
      label: "Atlas",
      icon: List,
      group: "Projects",
      href: "/atlas",
      hasInside: true,
    },
  ],
  "data:atlas": [
    { id: "inside:report", label: "Report", icon: BarChart3, group: "Atlas", href: "/report" },
  ],
};
const openInside: CommandPaletteProps["openInside"] = async ({ id }) => inside[id] ?? [];
const findLena: CommandPaletteProps["search"] = async () => [lena];

/** `Tab` steps in, as deep as it goes; `Backspace` in the empty field steps out the same way. */
export const StepInside: Story = {
  args: { search: findLena, openInside },
  play: async ({ args, userEvent }) => {
    const field = await screen.findByRole("combobox");
    await userEvent.type(field, "lena");
    const row = await screen.findByRole("option", { name: /Repa Lena/ });
    await waitFor(() => expect(row).toHaveAttribute("aria-selected", "true"));

    await userEvent.keyboard("{Tab}");
    await waitFor(() =>
      expect(screen.getByRole("option", { name: "Rates" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    await expect(field).toHaveFocus();
    await expect(field).toHaveValue("");
    await expect(screen.getByRole("status")).toHaveTextContent("Repa Lena: 3 results");

    // Typing filters this list only.
    await userEvent.type(field, "atl");
    await expect(screen.getAllByRole("option")).toHaveLength(1);
    await userEvent.keyboard("{Tab}");
    await expect(await screen.findByRole("option", { name: "Report" })).toBeVisible();

    await userEvent.keyboard("{Backspace}");
    await expect(screen.getByRole("button", { name: "Back from Repa Lena" })).toBeVisible();
    await expect(field).toHaveValue("atl");
    await userEvent.clear(field);
    await userEvent.keyboard("{Backspace}");
    await expect(field).toHaveValue("lena");
    await expect(await screen.findByRole("option", { name: /Repa Lena/ })).toBeVisible();
    await expect(args.onSelect).not.toHaveBeenCalled();
  },
};

const toLog: CommandPaletteItem[] = ["Atlas Platform", "Atlas Support"].map((project) => ({
  id: `quick-entry:${project}`,
  label: "Code review",
  description: `2.5 h · ${project} · today`,
  group: "Log time",
  icon: Plus,
  shortcut: "↵ save",
  wraps: true,
}));

/** A line that logs time: each project it can mean is a row, and `Enter` takes the selected one. */
export const QuickEntry: Story = {
  args: { search: async () => toLog },
  play: async ({ args, userEvent }) => {
    await userEvent.type(await screen.findByRole("combobox"), "2h30 atlas code review");
    await waitFor(() =>
      expect(screen.getByRole("option", { name: /Atlas Platform/ })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect(args.onSelect).toHaveBeenCalledOnce();
    await expect(args.onSelect).toHaveBeenCalledWith(toLog[1], { newTab: false });
  },
};

/** What is missing or in the way stands in the row's place, and `Enter` does nothing. */
export const QuickEntryBlocked: Story = {
  args: {
    search: async () => [
      {
        id: "quick-entry:0",
        label: "After the project, type what you did.",
        group: "Log time",
        icon: Info,
        disabled: true,
        wraps: true,
      },
    ],
  },
  play: async ({ args, userEvent }) => {
    await userEvent.type(await screen.findByRole("combobox"), "2h30 atlas");
    await expect(await screen.findByRole("option", { name: /what you did/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.keyboard("{Enter}");
    await expect(args.onSelect).not.toHaveBeenCalled();
    await expect(screen.getByRole("dialog")).toBeVisible();
  },
};

const neighbours: CommandPaletteItem[] = ["Lena Kiss", "Lena Nagy", "Lena Varga"].map((label) => ({
  ...lena,
  id: `data:${label}`,
  label,
}));

/** Back on the row it was opened from, in a list of results as well as among the recent items. */
export const StepBackToTheSameRow: Story = {
  args: {
    recent: { count: 3, load: async () => neighbours },
    search: async () => neighbours,
    openInside: async () => inside["data:lena"]!,
  },
  play: async ({ userEvent }) => {
    const field = await screen.findByRole("combobox");
    const isSelected = (name: RegExp) =>
      waitFor(() =>
        expect(screen.getByRole("option", { name })).toHaveAttribute("aria-selected", "true"),
      );

    for (const text of ["", "lena"]) {
      if (text) await userEvent.type(field, text);
      await isSelected(/Lena Kiss/);
      await userEvent.keyboard("{ArrowDown}{ArrowDown}{Tab}");
      await isSelected(/Rates/);
      await userEvent.keyboard("{Backspace}");
      await expect(field).toHaveValue(text);
      await isSelected(/Lena Varga/);
      // Still there once the search has run again, and the arrows go on from it.
      await new Promise((resolve) => setTimeout(resolve, 300));
      await isSelected(/Lena Varga/);
      await userEvent.keyboard("{ArrowUp}");
      await isSelected(/Lena Nagy/);
    }
  },
};

const showInside: Story["play"] = async ({ userEvent }) => {
  await userEvent.type(await screen.findByRole("combobox"), "lena");
  const row = await screen.findByRole("option", { name: /Repa Lena/ });
  await waitFor(() => expect(row).toHaveAttribute("aria-selected", "true"));
  await userEvent.click(row.querySelector("[data-command-inside]")!);
  await expect(await screen.findByRole("option", { name: "Rates" })).toBeVisible();
  await expect(screen.getByRole("combobox")).toHaveFocus();
};

/** The arrow at the end of the row does it for a finger, and the name leads back. */
export const StepInsideMobile: Story = {
  args: { search: findLena, openInside },
  parameters: { viewport: { defaultViewport: "mobile1" } },
  play: showInside,
};

export const StepInsideLight: Story = {
  args: { search: findLena, openInside },
  globals: { theme: "light" },
  play: showInside,
};

/** The button back takes `Enter` itself instead of opening the selected row. */
export const StepBackByButton: Story = {
  args: { search: findLena, openInside },
  play: async (context) => {
    await showInside(context);
    screen.getByRole("button", { name: "Back from Repa Lena" }).focus();
    await context.userEvent.keyboard("{Enter}");

    await expect(screen.getByRole("combobox")).toHaveValue("lena");
    await expect(screen.getByRole("combobox")).toHaveFocus();
    await expect(context.args.onSelect).not.toHaveBeenCalled();
  },
};

/** A key held down to clear the text must not run on into stepping out. */
export const HeldBackspaceStaysInside: Story = {
  args: { search: findLena, openInside },
  play: async (context) => {
    await showInside(context);
    const field = screen.getByRole("combobox");
    await fireEvent.keyDown(field, { key: "Backspace", repeat: true });
    await expect(screen.getByRole("option", { name: "Rates" })).toBeVisible();
    await fireEvent.keyDown(field, { key: "Backspace" });
    await expect(field).toHaveValue("lena");
  },
};

export const StepInsideFailed: Story = {
  args: { search: findLena, openInside: () => Promise.reject(new Error("offline")) },
  play: async ({ userEvent }) => {
    await userEvent.type(await screen.findByRole("combobox"), "lena");
    const row = await screen.findByRole("option", { name: /Repa Lena/ });
    await waitFor(() => expect(row).toHaveAttribute("aria-selected", "true"));
    await userEvent.keyboard("{Tab}");
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("This list could not be loaded"),
    );
  },
};
