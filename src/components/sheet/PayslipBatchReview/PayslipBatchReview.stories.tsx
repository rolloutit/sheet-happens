import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useState, type ComponentProps } from "react";
import { expect, fn, screen, userEvent, within } from "storybook/test";

import {
  payslipBatchRows,
  type PayslipBatchItem,
  type PayslipBatchReview,
} from "@/src/lib/payslip-batch";
import { PayslipBatchReviewList } from ".";

const item = (page: number, rest: Partial<PayslipBatchItem>): PayslipBatchItem => ({
  pages: [page],
  printedName: null,
  month: "2026-11",
  memberId: null,
  reasons: [],
  selected: false,
  newEmployee: null,
  ...rest,
});
const employee = (id: string, name: string) => ({
  id,
  name,
  email: `${id}@example.com`,
  active: true,
});

const review: PayslipBatchReview = {
  month: "2026-11",
  employees: [
    employee("elek", "Elek Teszt"),
    employee("anna", "Anna Minta"),
    employee("bela", "Béla Próba"),
    employee("dora", "Dóra Példa"),
  ],
  uploaded: [{ memberId: "bela", month: "2026-11" }],
  items: [
    item(1, { printedName: "Teszt Elek", memberId: "elek", selected: true }),
    item(2, {
      printedName: "Minta Anna Mária",
      memberId: "anna",
      reasons: ["partial_name"],
    }),
    item(3, { printedName: "Próba Béla", memberId: "bela", reasons: ["already_uploaded"] }),
    item(4, {
      printedName: "Új Imre",
      reasons: ["no_match"],
      newEmployee: { firstName: "Imre", lastName: "Új", startDate: "2026-11-01" },
    }),
    item(5, { month: null, reasons: ["unreadable", "month_missing"] }),
  ],
};

function Interactive({
  rows: initialRows,
  onRowChange,
  ...props
}: ComponentProps<typeof PayslipBatchReviewList>) {
  const [rows, setRows] = useState([...initialRows]);
  return (
    <PayslipBatchReviewList
      {...props}
      rows={rows}
      onRowChange={(index, row) => {
        onRowChange(index, row);
        setRows(rows.map((old, at) => (at === index ? row : old)));
      }}
    />
  );
}

const meta = {
  title: "Sheet/PayslipBatchReview",
  component: PayslipBatchReviewList,
  render: (args) => <Interactive {...args} />,
  args: {
    review,
    rows: payslipBatchRows(review),
    openIndex: 1,
    onOpen: fn(),
    onRowChange: fn(),
    className: "max-w-xl",
  },
} satisfies Meta<typeof PayslipBatchReviewList>;

export default meta;
type Story = StoryObj<typeof meta>;

const row = (canvasElement: HTMLElement, name: RegExp) =>
  within(within(canvasElement).getByRole("listitem", { name }));

export const Mixed: Story = {
  play: async ({ canvasElement, args }) => {
    const sure = row(canvasElement, /^Teszt Elek/);
    await expect(sure.getByRole("img", { name: "Found" })).toBeVisible();
    await expect(sure.getByRole("checkbox")).toBeChecked();
    // Nothing to choose where the app is sure.
    await expect(sure.queryByRole("combobox")).toBeNull();

    const unsure = row(canvasElement, /^Minta Anna Mária/);
    await expect(unsure.getByRole("img", { name: "Check this" })).toBeVisible();
    await expect(unsure.getByRole("checkbox")).not.toBeChecked();
    await expect(unsure.getByText(/matches only in part/)).toBeVisible();

    const unknown = row(canvasElement, /^Új Imre/);
    await expect(unknown.getByRole("img", { name: "Not found" })).toBeVisible();
    await expect(unknown.getByRole("checkbox")).toBeDisabled();
    await userEvent.click(unknown.getByRole("button", { name: /^View/ }));
    await expect(args.onOpen).toHaveBeenCalledWith(3);
  },
};

export const NewEmployee: Story = {
  play: async ({ canvasElement }) => {
    const unknown = row(canvasElement, /^Új Imre/);
    await userEvent.click(unknown.getByRole("button", { name: "Add as a new employee" }));
    await expect(unknown.getByLabelText("Last name", { exact: false })).toHaveValue("Új");
    await expect(unknown.getByLabelText("First name", { exact: false })).toHaveValue("Imre");
    await userEvent.type(unknown.getByLabelText("Email", { exact: false }), "imre@example.com");
    await expect(unknown.getByRole("checkbox")).toBeChecked();
  },
};

export const ChosenByHand: Story = {
  play: async ({ canvasElement }) => {
    const unknown = row(canvasElement, /^Új Imre/);
    await userEvent.click(unknown.getByRole("combobox"));
    await userEvent.click(await screen.findByRole("option", { name: /Dóra Példa/ }));
    await expect(unknown.getByRole("checkbox")).toBeChecked();
    await expect(unknown.getByText("Chosen by you.")).toBeVisible();
    await expect(unknown.getByRole("img", { name: "Found" })).toBeVisible();
  },
};

export const Disabled: Story = { args: { disabled: true } };
