import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import { ORDER_FIELD_KEYS, type OrderDetails } from "@/src/lib/contracts";
import { OrderDetailsDialog } from ".";

const known = Object.fromEntries(
  ORDER_FIELD_KEYS.map((key) => [key, "Example text"]),
) as OrderDetails;
const details: OrderDetails = {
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
  title: "Sheet/OrderDetailsDialog",
  component: OrderDetailsDialog,
  args: {
    open: true,
    mode: "missing",
    memberName: "Example Contractor",
    projectName: "Aurora Portal",
    state: {
      status: "ready",
      form: {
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
} satisfies Meta<typeof OrderDetailsDialog>;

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
export const Loading: Story = { args: { state: { status: "loading" } } };
export const LoadFailed: Story = {
  args: { state: { status: "error", message: "That did not work. Try again." } },
};
export const Saving: Story = { args: { pending: true } };
export const SaveFailed: Story = {
  args: { error: "One of the details is wrong or too long. Check the form." },
};
export const Mobile: Story = { parameters: { viewport: { defaultViewport: "mobile1" } } };
