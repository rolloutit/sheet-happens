import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import { contractFieldKeys, type ContractDetails } from "@/src/lib/contracts";
import { ContractDetailsDialog } from ".";

const known = Object.fromEntries(
  contractFieldKeys("order").map((key) => [key, "Example text"]),
) as ContractDetails;
const details: ContractDetails = {
  ...known,
  "company.contactEmail": "office@example.com",
  "contractor.contactEmail": null,
  "contractor.taxNumber": null,
  "contractor.frameworkContractDate": "2026-01-15",
  "contractor.vatAdded": "yes",
  "contractor.preferredLanguage": "en",
  "project.servicesHu": null,
  "project.servicesEn": null,
};

const meta = {
  title: "Sheet/ContractDetailsDialog",
  component: ContractDetailsDialog,
  args: {
    open: true,
    mode: "missing",
    kind: "order",
    subject: "Example Contractor, Aurora Portal",
    state: {
      status: "ready",
      form: {
        fields: [...contractFieldKeys("order")],
        details,
        missing: [
          "contractor.taxNumber",
          "contractor.contactEmail",
          "project.servicesHu",
          "project.servicesEn",
        ],
        suggestions: { "contractor.contactEmail": "contractor@example.com" },
      },
    },
    onOpenChange: fn(),
    onSubmit: fn(),
  },
} satisfies Meta<typeof ContractDetailsDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const MissingOnly: Story = {
  args: { focusField: "contractor.taxNumber" },
  play: async ({ args }) => {
    const dialog = within(await screen.findByRole("dialog"));
    await expect(dialog.getAllByRole("textbox")).toHaveLength(4);
    const tax = dialog.getByLabelText("Tax number");
    await waitFor(() => expect(tax).toHaveFocus());
    await userEvent.type(tax, "00000001");

    const email = dialog.getByLabelText("Email of the contact");
    await userEvent.clear(email);
    await userEvent.type(email, "not an address");
    await userEvent.click(dialog.getByRole("button", { name: "Save details" }));
    await expect(dialog.getByText("This is not a valid email address.")).toBeVisible();
    await expect(args.onSubmit).not.toHaveBeenCalled();

    // What is not known yet can stay blank.
    await userEvent.clear(email);
    await userEvent.click(dialog.getByRole("button", { name: "Save details" }));
    await expect(args.onSubmit).toHaveBeenCalledWith({
      "contractor.taxNumber": "00000001",
      "contractor.contactEmail": "",
      "project.servicesHu": "",
      "project.servicesEn": "",
    });
  },
};

export const Everything: Story = { args: { mode: "all" } };
/** An employee's identifiers: masked once known, and checked when typed. Both numbers are made up. */
export const Amendment: Story = {
  args: {
    ...{ kind: "amendment", mode: "all", subject: "Example Employee" },
    state: {
      status: "ready",
      form: {
        fields: [...contractFieldKeys("amendment")],
        details: {
          ...Object.fromEntries(contractFieldKeys("amendment").map((key) => [key, "Example text"])),
          "employee.birthDate": "1991-02-03",
          "employee.contractDate": "2024-05-06",
          "employee.socialSecurityNumber": "123456788",
          "employee.taxIdentifier": null,
        },
        missing: ["employee.taxIdentifier"],
        suggestions: {},
      },
    },
  },
  play: async ({ args }) => {
    const dialog = within(await screen.findByRole("dialog"));
    const known = () => dialog.getByLabelText("Social security number (TAJ)");
    await expect(known()).toHaveValue("••••••788");
    await userEvent.click(
      dialog.getByRole("button", { name: "Show: Social security number (TAJ)" }),
    );
    await expect(known()).toHaveValue("123456788");

    const tax = dialog.getByLabelText("Tax identifier");
    await userEvent.type(tax, "8123456787");
    await userEvent.click(dialog.getByRole("button", { name: "Save details" }));
    await expect(
      dialog.getByText("This is not a valid tax identifier. Check its 10 digits."),
    ).toBeVisible();
    await expect(args.onSubmit).not.toHaveBeenCalled();

    await userEvent.clear(tax);
    await userEvent.type(tax, "8123456786");
    await userEvent.click(dialog.getByRole("button", { name: "Save details" }));
    await expect(args.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        "employee.taxIdentifier": "8123456786",
        "employee.socialSecurityNumber": "123456788",
      }),
    );
  },
};
/** A birth date is decades away: the year is typed, not paged to. */
export const BirthDate: Story = {
  args: {
    ...{ kind: "amendment", subject: "Example Employee" },
    state: {
      status: "ready",
      form: {
        fields: [...contractFieldKeys("amendment")],
        details: Object.fromEntries(contractFieldKeys("amendment").map((key) => [key, null])),
        missing: ["employee.birthDate"],
        suggestions: {},
      },
    },
  },
  play: async ({ args }) => {
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.click(dialog.getByRole("button", { name: /^Date of birth/ }));
    await userEvent.click(await screen.findByRole("combobox", { name: /^Year/ }));
    await userEvent.type(await screen.findByRole("combobox", { name: "Search" }), "1990{Enter}");
    await userEvent.click(await screen.findByRole("combobox", { name: /^Month/ }));
    await userEvent.click(await screen.findByRole("option", { name: "May" }));
    await userEvent.click(await screen.findByRole("button", { name: /Saturday, May 12, 1990/ }));
    await userEvent.click(dialog.getByRole("button", { name: "Save details" }));
    await expect(args.onSubmit).toHaveBeenCalledWith({ "employee.birthDate": "1990-05-12" });
  },
};
export const Loading: Story = { args: { state: { status: "loading" } } };
export const LoadFailed: Story = {
  args: { state: { status: "error", message: "That did not work. Try again." } },
};
export const Saving: Story = { args: { pending: true } };
export const SaveFailed: Story = {
  args: { error: "One of the details is wrong or too long. Check the form." },
};
export const Mobile: Story = { parameters: { viewport: { defaultViewport: "mobile1" } } };
