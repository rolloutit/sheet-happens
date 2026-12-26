import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import {
  contractFieldKeys,
  type ContractDetails,
  type EmployerNoticeInput,
} from "@/src/lib/contracts";
import { TerminationForm } from ".";

const details: ContractDetails = {
  "company.legalName": "Example Company Ltd.",
  "company.seat": "1 Example Street",
  "company.registrationNumber": "00-00-000001",
  "company.taxNumber": "00000001-0-00",
  "company.representativeName": "Example Director",
  "company.representativeTitleHu": "ügyvezető",
  "company.signingPlace": "Example Town",
  "company.handoverPlace": "",
  "employee.legalName": "Example Employee",
  "employee.address": "2 Example Street",
  "employee.taxIdentifier": "8123456786",
  "employee.jobTitle": "tesztelő",
  "employee.employmentStart": "2017-01-15",
};
const fields = [...contractFieldKeys("employerNotice")];
const reason =
  "2027. január 4-én a cég úgy döntött, hogy megszünteti a kézi tesztelést, ezért a munkakör megszűnik.";
const notice: EmployerNoticeInput = {
  ...{ kind: "employerNotice", issuedOn: "2027-01-15", leaveDays: "4,5" },
  ...{ noticeFrom: "2027-01-16", noticeDays: 55, release: "half" },
  ...{ situation: "none", reasonCategory: "operation", reason, otherJob: "none" },
};

const meta = {
  title: "Sheet/TerminationForm",
  component: TerminationForm,
  args: {
    details: { fields, details, missing: [], suggestions: {}, quickPartner: null },
    today: "2027-01-15",
    remainingLeaveDays: 12.5,
    onSubmit: fn(),
  },
} satisfies Meta<typeof TerminationForm>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Agreement: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Write the text" }));
    await expect(canvas.getByText("This is required.")).toBeVisible();
    await waitFor(() => expect(canvas.getByLabelText("Last day of employment")).toHaveFocus());
    await expect(args.onSubmit).not.toHaveBeenCalled();
    await expect(canvas.queryByText("Reasons")).not.toBeInTheDocument();
  },
};

/** The whole way: nothing goes out without a reason, its kind and the bans on dismissal. */
export const Notice: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("radio", { name: "By the employer's notice" }));
    const result = within(canvas.getByRole("region", { name: "What this comes to" }));
    // Ten years: thirty days and twenty-five more.
    await expect(result.getByText("Mar 11, 2027")).toBeVisible();

    await userEvent.click(canvas.getByRole("button", { name: "Write the text" }));
    await expect(args.onSubmit).not.toHaveBeenCalled();
    await expect(canvas.getByText("A notice cannot be made without this.")).toBeVisible();

    await userEvent.click(canvas.getByRole("combobox", { name: "What is the reason about?" }));
    await userEvent.click(await screen.findByRole("option", { name: "The company's operation" }));
    await expect(result.getByText("3 months of absence pay")).toBeVisible();

    const text = canvas.getByLabelText("What happened?");
    await userEvent.type(text, "Átszervezés miatt.");
    await expect(canvas.getByText(/There is no date in it/)).toBeVisible();
    await userEvent.clear(text);
    await userEvent.type(text, reason);
    await userEvent.click(canvas.getByRole("checkbox"));
    await userEvent.click(canvas.getByRole("button", { name: "Write the text" }));
    await expect(args.onSubmit).toHaveBeenCalledWith({
      input: { ...notice, leaveDays: "" },
      fields: details,
      lawConfirmed: true,
    });
  },
};

export const SpecialSituation: Story = {
  args: { initial: { ...notice, situation: "nearRetirement" } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("combobox", { name: "Is there another suitable job?" }),
    ).toBeVisible();
    await expect(canvas.getByText("5 months of absence pay")).toBeVisible();
  },
};

/** What the latest payslip says is only offered: it is saved with the form. */
export const FromPayslip: Story = {
  args: {
    details: {
      fields,
      details: { ...details, "employee.address": null, "employee.taxIdentifier": null },
      missing: ["employee.address", "employee.taxIdentifier"],
      suggestions: {
        "employee.address": "2 Example Street",
        "employee.taxIdentifier": "8123456786",
      },
      payslipMonth: "2026-12-01",
      quickPartner: null,
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/payslip of December 2026/)).toBeVisible();
    await expect(canvas.getByLabelText("Home address")).toHaveValue("2 Example Street");
  },
};

/** The first document of a company: its details are asked for in the open. */
export const NothingKnown: Story = {
  args: {
    details: { fields, details: {}, missing: fields, suggestions: {}, quickPartner: null },
    remainingLeaveDays: null,
  },
};
export const Pending: Story = { args: { initial: notice, pending: true } };
export const Failed: Story = {
  args: { initial: notice, error: "The dates contradict each other or the law. Check them." },
};
export const Mobile: Story = {
  args: { initial: notice },
  parameters: { viewport: { defaultViewport: "mobile1" } },
};
