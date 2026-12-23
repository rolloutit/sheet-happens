import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";

import type { PayChangeContext } from "@/src/server/client-billing";
import { PayChangeDialog } from ".";

const context: PayChangeContext = {
  memberId: "member-1",
  memberName: "Example Contractor",
  memberProfile: "CONTRACTOR",
  defaultCurrencyCode: "EUR",
  today: "2026-07-15",
  memberArchived: false,
  defaultPeriods: [
    { id: "d1", validFrom: "2026-01-01", validTo: null, hourlyRate: "30", currencyCode: "EUR" },
  ],
  salary: null,
  projects: [
    {
      assignmentId: "assignment-1",
      projectId: "project-1",
      projectName: "Aurora Portal",
      isInternal: false,
      billingType: "HOURLY",
      archived: false,
      assignedFrom: "2026-01-01",
      overridePeriods: [
        { id: "o1", validFrom: "2026-01-01", validTo: null, hourlyRate: "35", currencyCode: "EUR" },
      ],
      clientPeriods: [
        {
          id: "c1",
          validFrom: "2026-01-01",
          validTo: "2026-10-01",
          hourlyRate: "50",
          currencyCode: "EUR",
        },
        { id: "c2", validFrom: "2026-10-01", validTo: null, hourlyRate: "55", currencyCode: "EUR" },
      ],
      previousClientRate: null,
    },
    {
      assignmentId: "assignment-2",
      projectId: "project-2",
      projectName: "Vega Integration",
      isInternal: false,
      billingType: "HOURLY",
      archived: false,
      assignedFrom: "2026-05-04",
      overridePeriods: [],
      clientPeriods: [],
      previousClientRate: { hourlyRate: "48", currencyCode: "EUR" },
    },
    {
      assignmentId: "assignment-3",
      projectId: "project-3",
      projectName: "Team Operations",
      isInternal: true,
      billingType: "HOURLY",
      archived: false,
      assignedFrom: "2026-01-01",
      overridePeriods: [],
      clientPeriods: [],
      previousClientRate: null,
    },
  ],
};

const employee: PayChangeContext = {
  ...context,
  memberProfile: "EMPLOYEE",
  salary: { periods: [], employedSince: "2024-03-01" },
};

const meta = {
  title: "Sheet/PayChangeDialog",
  component: PayChangeDialog,
  args: {
    open: true,
    memberName: context.memberName,
    state: { status: "ready", context },
    initialAssignmentId: "assignment-1",
    currencyOptions: [
      { value: "EUR", label: "EUR" },
      { value: "HUF", label: "HUF" },
    ],
    onOpenChange: fn(),
    onSubmit: fn(),
  },
} satisfies Meta<typeof PayChangeDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

const section = (name: string) => within(screen.getByRole("region", { name }));

/** Both rates go out together, and a decimal comma is understood. */
export const Project: Story = {
  play: async ({ args }) => {
    const internal = section("Internal rate");
    const client = section("Client rate");
    await expect(internal.getByText("Current rate on this day: 35 EUR/h")).toBeVisible();
    await expect(client.getByText(/Another change is already planned: 55 EUR\/h/)).toBeVisible();

    await userEvent.type(internal.getByLabelText("New rate per hour"), "37,5");
    await userEvent.type(client.getByLabelText("New rate per hour"), "52");
    await userEvent.click(screen.getByRole("button", { name: "Save change" }));
    await expect(args.onSubmit).toHaveBeenCalledWith({
      memberId: "member-1",
      projectAssignmentId: "assignment-1",
      internal: { hourlyRate: "37.5", validFrom: "2026-08-01", currencyCode: "EUR" },
      client: { hourlyRate: "52", validFrom: "2026-08-01", currencyCode: "EUR" },
      note: null,
    });
  },
};
export const ProjectLight: Story = { globals: { theme: "light" } };
export const ProjectPhone: Story = {
  parameters: { viewport: { defaultViewport: "mobile1" } },
};
export const Hungarian: Story = { globals: { locale: "hu" } };

/** The default rate reaches several projects, so the dialog names them. */
export const DefaultRate: Story = {
  args: { initialAssignmentId: undefined },
  play: async () => {
    await expect(
      screen.getByText("This also changes: Vega Integration and Team Operations"),
    ).toBeVisible();
    await expect(screen.getByText("Keeps its own rate: Aurora Portal")).toBeVisible();
    await expect(section("Client rate").queryByLabelText("New rate per hour")).toBeNull();
  },
};

/** A client rate nobody entered starts on the first day of the assignment. */
export const MissingClientRate: Story = {
  args: { initialAssignmentId: "assignment-2" },
  play: async ({ args }) => {
    await userEvent.click(screen.getByRole("button", { name: "Use this rate" }));
    await userEvent.click(screen.getByRole("button", { name: "Save change" }));
    await expect(args.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        internal: null,
        client: { hourlyRate: "48", validFrom: "2026-05-04", currencyCode: "EUR" },
      }),
    );
  },
};

export const InternalProject: Story = { args: { initialAssignmentId: "assignment-3" } };

export const Employee: Story = {
  args: { state: { status: "ready", context: employee } },
};

/** The first change also takes the salary it replaces, because the amendment states both. */
export const FirstSalary: Story = {
  args: { initialAssignmentId: undefined, state: { status: "ready", context: employee } },
  play: async ({ args }) => {
    const salary = section("Base salary");
    await userEvent.type(salary.getByLabelText("Earlier gross monthly salary"), "310 000");
    await userEvent.click(screen.getByRole("button", { name: "Save change" }));
    await expect(
      salary.getByText("Enter an amount above zero with up to 2 decimals."),
    ).toBeVisible();
    await expect(args.onSubmit).not.toHaveBeenCalled();

    await userEvent.type(salary.getByLabelText("New gross monthly salary"), "345 000");
    await userEvent.click(screen.getByRole("button", { name: "Save change" }));
    await expect(args.onSubmit).toHaveBeenCalledWith({
      ...{ memberId: "member-1", projectAssignmentId: null, internal: null, client: null },
      salary: {
        ...{ amount: "345000", validFrom: "2026-08-01", currencyCode: "HUF" },
        previous: { amount: "310000", validFrom: "2024-03-01" },
      },
      note: null,
    });
  },
};

/** Opened to give the earlier salary, although the first known schedule starts with the known one. */
export const EarlierSalary: Story = {
  args: {
    ...{ initialAssignmentId: undefined, initialSalaryFrom: "2024-03-01" },
    state: {
      status: "ready",
      context: {
        ...employee,
        salary: {
          employedSince: "2024-03-01",
          periods: [
            {
              ...{ id: "s1", validFrom: "2024-03-01", validTo: null },
              ...{ amount: "310000", currencyCode: "HUF" },
            },
          ],
        },
      },
    },
  },
  play: async ({ args }) => {
    const salary = section("Base salary");
    await expect(salary.getByLabelText("New gross monthly salary")).toHaveValue("310000");
    await userEvent.type(salary.getByLabelText("Earlier gross monthly salary"), "290 000");
    await userEvent.click(screen.getByRole("button", { name: "Save change" }));
    // A start before the known salary has to be picked: the employment date is no help here.
    await expect(salary.getByLabelText("Since when")).toHaveAttribute("data-invalid", "true");
    await expect(args.onSubmit).not.toHaveBeenCalled();
  },
};

/** Once it is known, the earlier salary is shown and no longer asked for. */
export const KnownSalary: Story = {
  args: {
    initialAssignmentId: undefined,
    state: {
      status: "ready",
      context: {
        ...employee,
        salary: {
          employedSince: "2024-03-01",
          periods: [
            {
              ...{ id: "s1", validFrom: "2024-03-01", validTo: null },
              ...{ amount: "310000", currencyCode: "HUF" },
            },
          ],
        },
      },
    },
  },
  play: async () => {
    const salary = section("Base salary");
    await expect(salary.getByText(/Current salary on this day: 310,000.HUF\/month/)).toBeVisible();
    await expect(salary.queryByLabelText("Earlier gross monthly salary")).toBeNull();
  },
};

/** Someone who has left: their last hours still need a client rate, their own pay is closed. */
export const Archived: Story = {
  args: {
    initialAssignmentId: "assignment-2",
    state: {
      status: "ready",
      context: {
        ...context,
        memberArchived: true,
        projects: context.projects.slice(1, 2).map((project) => ({ ...project, archived: true })),
      },
    },
  },
  play: async ({ args }) => {
    await expect(section("Internal rate").queryByLabelText("New rate per hour")).toBeNull();
    await userEvent.type(section("Client rate").getByLabelText("New rate per hour"), "50");
    await userEvent.click(screen.getByRole("button", { name: "Save change" }));
    await expect(args.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        projectAssignmentId: "assignment-2",
        internal: null,
        client: { hourlyRate: "50", validFrom: "2026-05-04", currencyCode: "EUR" },
      }),
    );
  },
};

export const Invalid: Story = {
  play: async ({ args }) => {
    await userEvent.click(screen.getByRole("button", { name: "Save change" }));
    await expect(screen.getByText("Enter at least one new amount.")).toBeVisible();
    await userEvent.type(section("Client rate").getByLabelText("New rate per hour"), "0");
    await userEvent.click(screen.getByRole("button", { name: "Save change" }));
    await waitFor(() =>
      expect(screen.getByText("Enter an amount above zero with up to 2 decimals.")).toBeVisible(),
    );
    await expect(args.onSubmit).not.toHaveBeenCalled();
  },
};

export const Refused: Story = {
  args: {
    result: {
      status: "error",
      section: "internal",
      message:
        "A submitted timesheet already uses the old internal rate from that day. Choose a later date.",
    },
  },
};
export const Saving: Story = { args: { pending: true } };
export const Loading: Story = { args: { state: { status: "loading" } } };
export const LoadFailed: Story = {
  args: {
    state: { status: "error", message: "It could not be loaded." },
    onRetry: fn(),
  },
};
