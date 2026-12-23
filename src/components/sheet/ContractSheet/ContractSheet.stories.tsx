import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { text, type ContractContent } from "@/src/lib/contracts";
import { ContractSheet, type ContractSheetProps } from ".";

const content: ContractContent = {
  version: 1,
  blocks: [
    { type: "title", id: "title", content: [text("Subcontractor order (EXAMPLE-20270201)")] },
    {
      type: "parties",
      id: "parties",
      parties: [
        {
          role: [text("Main contractor")],
          name: [text("Example Company Ltd.")],
          lines: [
            { id: "seat", label: [text("Registered office")], content: [text("1 Example Street")] },
          ],
        },
        {
          role: [text("Subcontractor")],
          name: [text("Example Contractor")],
          lines: [
            {
              id: "tax",
              label: [text("Tax number")],
              content: [{ type: "gap", field: "contractor.taxNumber" }],
            },
          ],
        },
      ],
    },
    {
      type: "fieldTable",
      id: "terms",
      rows: [
        {
          id: "task",
          key: "task",
          label: [text("Task")],
          lines: [{ id: "task-1", content: [text("Development of a web interface")] }],
        },
        {
          id: "services",
          key: "services",
          label: [text("Services")],
          lines: [
            { id: "services-1", bullet: true, content: [text("Design")] },
            { id: "services-2", bullet: true, content: [text("Development and testing")] },
          ],
        },
        {
          id: "fee",
          key: "fee",
          label: [text("Fee")],
          lines: [
            {
              id: "fee-1",
              content: [
                { type: "value", key: "fee" },
                text("/hour + VAT, from "),
                { type: "value", key: "effectiveFrom" },
                text("."),
              ],
            },
          ],
        },
      ],
    },
    {
      type: "signatures",
      id: "signatures",
      signatures: [
        [{ id: "s1", content: [text("Example Director")] }],
        [{ id: "s2", content: [text("Example Contractor")] }],
      ],
    },
  ],
};

/**
 * What a key press writes into the focused text. The simulated keyboard of the tests only knows
 * `contenteditable="true"`, so it presses keys here but types nothing.
 */
function typeText(value: string) {
  document.execCommand("insertText", false, value);
}

function EditableSheet(args: ContractSheetProps) {
  const [value, setValue] = useState(args.content);
  return (
    <ContractSheet
      {...args}
      content={value}
      onChange={(next) => {
        setValue(next);
        args.onChange?.(next);
      }}
    />
  );
}

const meta = {
  title: "Sheet/ContractSheet",
  component: ContractSheet,
  parameters: { layout: "padded" },
  args: {
    kind: "order",
    content,
    values: {
      fee: { amount: "40", currencyCode: "EUR" },
      previousFee: null,
      effectiveFrom: "2027-02-01",
      issuedOn: "2027-01-15",
    },
    language: "en",
    onChange: fn(),
    onGapClick: fn(),
  },
  render: (args) => <EditableSheet {...args} />,
} satisfies Meta<typeof ContractSheet>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Editing: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const task = canvas.getByRole("textbox", { name: "Task" });
    task.focus();
    window.getSelection()?.selectAllChildren(task);
    window.getSelection()?.collapseToEnd();
    typeText(", rewritten");
    await expect(task).toHaveTextContent("Development of a web interface, rewritten");

    // Enter starts a new paragraph, Backspace in an empty one takes it away.
    await userEvent.keyboard("{Enter}");
    const second = await canvas.findByRole("textbox", { name: "Task, text 2" });
    await waitFor(() => expect(second).toHaveFocus());
    typeText("Second");
    await expect(second).toHaveTextContent("Second");
    window.getSelection()?.selectAllChildren(second);
    document.execCommand("delete");
    await expect(second).toHaveTextContent("");
    await userEvent.keyboard("{Backspace}");
    await waitFor(() => expect(canvas.queryByRole("textbox", { name: "Task, text 2" })).toBeNull());

    // The amount is no part of any text one can type in, and its row cannot be removed.
    await expect(
      canvas.getByText("40 EUR", { exact: false }).closest("[contenteditable]"),
    ).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Remove Fee" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Remove Services" }));
    await expect(canvas.queryByText("Design")).toBeNull();

    await userEvent.click(canvas.getByRole("button", { name: "Missing: Tax number" }));
    await expect(args.onGapClick).toHaveBeenCalledWith("contractor.taxNumber");
  },
};

export const BoldSelection: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const task = canvas.getByRole("textbox", { name: "Task" });
    task.focus();
    // Typed after the toolbar got to know the text: it has to work with what is there now.
    window.getSelection()?.selectAllChildren(task);
    window.getSelection()?.collapseToEnd();
    typeText(", rewritten");
    await waitFor(() => expect(task).toHaveTextContent(/, rewritten$/));
    window.getSelection()?.setBaseAndExtent(task.firstChild!, 0, task.firstChild!, 11);
    await userEvent.click(canvas.getByRole("button", { name: "Bold" }));
    await expect(canvas.getByRole("textbox", { name: "Task, text 1" })).toHaveTextContent(
      "Development",
    );
    await expect(canvas.getByRole("textbox", { name: "Task, text 1" })).toHaveClass(
      "font-semibold",
    );
    const rest = canvas.getByRole("textbox", { name: "Task, text 2" });
    await expect(rest).not.toHaveClass("font-semibold");
    await expect(rest).toHaveTextContent(/, rewritten$/);
  },
};

export const RowsMoveAndGrow: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Move Services up" }));
    await expect(canvas.getAllByRole("term")[0]).toHaveTextContent("Services");
    await userEvent.click(canvas.getByRole("button", { name: "Add row" }));
    await expect(canvas.getByRole("textbox", { name: "Name of row 4" })).toHaveFocus();
  },
};

const clauses: ContractContent = {
  version: 1,
  blocks: [
    { type: "title", id: "title", content: [text("Munkaszerződés-módosítás")] },
    { type: "paragraph", id: "intro", content: [text("A felek megállapodnak:")] },
    {
      type: "numberedList",
      id: "clauses",
      items: [
        {
          id: "salary",
          content: [
            text("Az alapbér havi bruttó "),
            { type: "value", key: "fee" },
            text(", azaz "),
            { type: "value", key: "feeInWords" },
            text(" összegre változik."),
          ],
        },
        { id: "rest", content: [text("A többi rész nem változik.")] },
      ],
    },
    { type: "paragraph", id: "dated", content: [text("Kelt: Mintaváros")] },
  ],
};

/** The numbered clauses of an amendment: one with an amount in it cannot be taken out. */
export const Clauses: Story = {
  args: {
    ...{ kind: "amendment", language: "hu", content: clauses },
    values: {
      fee: { amount: "345000", currencyCode: "HUF" },
      previousFee: { amount: "310000", currencyCode: "HUF" },
      ...{ effectiveFrom: "2027-02-01", issuedOn: "2027-01-15" },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("textbox", { name: "Opening text" })).toBeVisible();
    await expect(canvas.getByRole("textbox", { name: "Closing text" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Remove clause 1" })).toBeNull();

    await userEvent.click(canvas.getByRole("button", { name: "Add clause" }));
    const added = canvas.getByRole("textbox", { name: "Clause 3" });
    await waitFor(() => expect(added).toHaveFocus());
    typeText("Új pont");
    await expect(added).toHaveTextContent("Új pont");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(canvas.getByRole("textbox", { name: "Clause 4" })).toHaveFocus());
    await userEvent.keyboard("{Backspace}");
    await waitFor(() => expect(canvas.queryByRole("textbox", { name: "Clause 4" })).toBeNull());

    await userEvent.click(canvas.getByRole("button", { name: "Remove clause 2" }));
    await expect(canvas.queryByText("A többi rész nem változik.")).toBeNull();
    await expect(canvas.getAllByRole("listitem")).toHaveLength(2);
  },
};

export const ReadOnly: Story = {
  args: { readOnly: true, onGapClick: undefined },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole("textbox")).toBeNull();
    await expect(canvas.queryByRole("button", { name: /Remove|Move|Add/ })).toBeNull();
  },
};

export const Mobile: Story = { parameters: { viewport: { defaultViewport: "mobile1" } } };
