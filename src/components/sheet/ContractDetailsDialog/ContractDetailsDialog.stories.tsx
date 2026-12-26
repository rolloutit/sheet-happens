import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import {
  contractFieldKeys,
  type ContractDetails,
  type ContractFieldKey,
} from "@/src/lib/contracts";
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
        quickPartner: null,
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
    const contractor = within(dialog.getByRole("region", { name: "The subcontractor" }));
    await expect(contractor.getAllByRole("textbox")).toHaveLength(2);
    // Known already, so it is folded up.
    const company = within(dialog.getByRole("group", { name: "Our company" }));
    await expect(company.getByText("From Settings")).toBeVisible();
    await expect(company.getByLabelText("Company name")).not.toBeVisible();
    const tax = contractor.getByLabelText("Tax number");
    await waitFor(() => expect(tax).toHaveFocus());
    await userEvent.type(tax, "00000001");

    const email = contractor.getByLabelText("Email of the contact");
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

const firstOrderMissing: ContractFieldKey[] = [
  "company.registrationNumber",
  "contractor.businessName",
  "contractor.seat",
  "contractor.taxNumber",
  "contractor.frameworkContractDate",
  "project.taskHu",
  "project.taskEn",
  "project.durationHu",
  "project.durationEn",
];
/** The first order: everything about the business comes from QUiCK, the usual terms from the app. */
export const Prefilled: Story = {
  args: {
    state: {
      status: "ready",
      form: {
        fields: [...contractFieldKeys("order")],
        details: {
          ...known,
          ...Object.fromEntries(firstOrderMissing.map((key) => [key, null])),
          "company.contactEmail": "office@example.com",
        },
        missing: firstOrderMissing,
        suggestions: {
          "contractor.businessName": "Example Works Ltd.",
          "contractor.seat": "1000 Exampletown, High Street 1",
          "contractor.taxNumber": "00000001-0-00",
          "project.taskHu": "Tanácsadás\nFejlesztés",
          "project.taskEn": "Consulting\nDevelopment",
          "project.durationHu": "Határozatlan",
          "project.durationEn": "Open-ended",
        },
        quickPartner: "Example Works Ltd.",
      },
    },
  },
  play: async ({ args }) => {
    const dialog = within(await screen.findByRole("dialog"));
    await expect(dialog.getByText(/filled in from QUiCK \(Example Works Ltd\.\)/)).toBeVisible();
    const terms = within(dialog.getByRole("group", { name: "Standard terms" }));
    await expect(terms.getByText("Already filled in")).toBeVisible();
    await expect(terms.getByLabelText("Duration in English")).not.toBeVisible();

    const company = within(dialog.getByRole("group", { name: "Our company" }));
    await expect(company.getByText("1 detail missing")).toBeVisible();
    await userEvent.click(company.getByText("Our company"));
    await userEvent.type(company.getByLabelText("Company registration number"), "00-00-000001");
    await expect(company.getByText("From Settings")).toBeVisible();

    // A mistake in a folded part is shown, not only refused.
    const email = company.getByLabelText("Email of the contact");
    await userEvent.clear(email);
    await userEvent.type(email, "not an address");
    await userEvent.click(company.getByText("Our company"));
    await expect(email).not.toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Save details" }));
    await expect(email).toBeVisible();
    await expect(email).toHaveFocus();
    await userEvent.clear(email);
    await userEvent.type(email, "new@example.com");
    await userEvent.click(dialog.getByRole("button", { name: "Save details" }));

    // The parts nobody saw go with it, and of what was known only the change.
    await expect(args.onSubmit).toHaveBeenCalledWith({
      "company.registrationNumber": "00-00-000001",
      "company.contactEmail": "new@example.com",
      "contractor.businessName": "Example Works Ltd.",
      "contractor.seat": "1000 Exampletown, High Street 1",
      "contractor.taxNumber": "00000001-0-00",
      "contractor.frameworkContractDate": "",
      "project.taskHu": "Tanácsadás\nFejlesztés",
      "project.taskEn": "Consulting\nDevelopment",
      "project.durationHu": "Határozatlan",
      "project.durationEn": "Open-ended",
    });
  },
};
/** Nothing else to ask for: a folded form would look empty. */
export const OnlyTheCompany: Story = {
  args: {
    state: {
      status: "ready",
      form: {
        fields: [...contractFieldKeys("order")],
        details: { ...known, "company.registrationNumber": null },
        missing: ["company.registrationNumber"],
        suggestions: {},
        quickPartner: null,
      },
    },
  },
  play: async () => {
    const dialog = within(await screen.findByRole("dialog"));
    await expect(dialog.getByLabelText("Company registration number")).toBeVisible();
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
        quickPartner: null,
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
        quickPartner: null,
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
