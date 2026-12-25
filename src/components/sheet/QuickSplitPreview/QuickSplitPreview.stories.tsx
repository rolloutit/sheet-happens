import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, userEvent, within } from "storybook/test";

import type { QuickPreview, QuickPreviewLine, QuickPreviewPerson } from "@/src/server/quick";
import { QuickSplitPreview } from ".";

const line = (
  name: string | null,
  calculated: string | null,
  booked: string | null,
  rest: Partial<QuickPreviewLine> = {},
): QuickPreviewLine => ({
  ...{ costType: name === null ? null : { name, state: "known" }, projects: [], isRest: false },
  ...{ calculated, booked, ...rest },
});
const project = (projectName: string, hours: number) => ({
  ...{ projectId: projectName, projectName, minutes: hours * 60 },
});

const anna: QuickPreviewPerson = {
  ...{ key: "anna:employee", memberId: "anna", memberName: "Anna Example", kind: "EMPLOYEE" },
  ...{ amount: "800000.00", currencyCode: "HUF", amountSource: "payslip", invoiceNumber: null },
  ...{ minutes: 100 * 60, normMinutes: 160 * 60, comparison: "matches" },
  lines: [
    line("Atlas", "400000.00", "400000.00", { projects: [project("Atlas Platform", 80)] }),
    line("Salaries", "400000.00", "400000.00", {
      ...{ projects: [project("Internal Tools", 20)], isRest: true },
    }),
  ],
};
const bela: QuickPreviewPerson = {
  ...{ key: "bela:contractor", memberId: "bela", memberName: "Béla Example" },
  ...{ kind: "CONTRACTOR", amount: "3000.00", currencyCode: "EUR", amountSource: "timesheet" },
  ...{ minutes: 60 * 60, normMinutes: null, invoiceNumber: "E-2026-7", comparison: "differs" },
  lines: [
    line("Atlas", "2000.00", "3000.00", { projects: [project("Atlas Platform", 40)] }),
    line("Vega", "1000.00", "0.00", {
      ...{ costType: { name: "Vega", state: "pending" }, projects: [project("Vega App", 20)] },
    }),
  ],
};
const preview: QuickPreview = {
  ...{ month: "2026-10", people: [anna, bela], withoutTimesheet: [], unpairedProjects: [] },
  ...{ salaryCostTypeMissing: false, holidaysMissing: false, quickError: null },
};

const meta = {
  title: "Sheet/QuickSplitPreview",
  component: QuickSplitPreview,
  args: {
    preview,
    durationDisplayFormat: "DECIMAL_HOURS",
    pairingHref: "/admin/reports/quick/pairing",
  },
} satisfies Meta<typeof QuickSplitPreview>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const person = within(canvas.getByRole("region", { name: "Béla Example" }));
    await expect(person.getByText("Differs")).toBeVisible();
    const table = within(person.getByRole("table", { name: "Costs of Béla Example by cost type" }));
    await expect(table.getByText("To be created")).toBeVisible();
    await expect(table.getByText(/-.*1,000\.00/)).toBeVisible();

    await userEvent.click(canvas.getByRole("radio", { name: "Not matching (1)" }));
    await expect(canvas.queryByRole("region", { name: "Anna Example" })).toBeNull();
    await expect(canvas.getByRole("region", { name: "Béla Example" })).toBeVisible();
  },
};
export const Light: Story = { globals: { theme: "light" } };
export const Phone: Story = { parameters: { viewport: { defaultViewport: "mobile1" } } };
export const Hungarian: Story = { globals: { locale: "hu" } };

/** Before anything is set up: no token, no pairing, and one salary that nobody entered. */
export const NothingPaired: Story = {
  args: {
    preview: {
      ...preview,
      ...{ quickError: "not_configured", salaryCostTypeMissing: true, holidaysMissing: true },
      unpairedProjects: ["Atlas Platform", "Vega App"],
      withoutTimesheet: [{ memberId: "cili", memberName: "Cili Example", minutes: 750 }],
      people: [
        {
          ...anna,
          ...{ amount: null, amountSource: "base_salary", comparison: "not_checked" },
          lines: [
            line(null, null, null, { projects: [project("Atlas Platform", 80)] }),
            line(null, null, null, { isRest: true }),
          ],
        },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/the access token is missing/)).toBeVisible();
    await expect(canvas.getByText(/Atlas Platform and Vega App/)).toBeVisible();
    await expect(canvas.getByText(/Cili Example \(12\.5/)).toBeVisible();
    await expect(canvas.getByText(/gross salary is not known/)).toBeVisible();
    await expect(canvas.queryByRole("columnheader", { name: "In QUiCK" })).toBeNull();
    await expect(canvas.queryByRole("radio")).toBeNull();
  },
};
export const AllMatch: Story = {
  args: { preview: { ...preview, people: [anna] } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("radio", { name: "Not matching (0)" }));
    await expect(canvas.getByText(/Everybody's split matches/)).toBeVisible();
  },
};
export const Empty: Story = { args: { preview: { ...preview, people: [] } } };
