import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { StrictMode } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import type { QuickMemberRow, QuickPairing } from "@/src/server/quick";
import { fetchQuickCostTypesAction, saveQuickPairingAction } from "../actions";
import { QuickPairingForm } from "./QuickPairingForm";

vi.mock("../actions", () => ({
  fetchQuickCostTypesAction: vi.fn(),
  saveQuickPairingAction: vi.fn(),
}));

const pairing: QuickPairing = {
  ...{ isConfigured: true, costTypesSyncedAt: null, costTypes: [] },
  ...{ salaryCostTypeId: null, internalCostTypeId: null },
  ...{ projects: [], members: [], partners: [], partnersError: null },
};

const show = (changes: Partial<QuickPairing> = {}) =>
  render(
    <StrictMode>
      <NextIntlClientProvider locale="en" messages={en}>
        <QuickPairingForm pairing={{ ...pairing, ...changes }} timezone="Europe/Budapest" />
      </NextIntlClientProvider>
    </StrictMode>,
  );
const again = () => screen.getByRole("button", { name: "Fetch again" });

beforeEach(() => {
  vi.mocked(saveQuickPairingAction).mockReset();
  Element.prototype.scrollIntoView = vi.fn();
  vi.mocked(fetchQuickCostTypesAction)
    .mockReset()
    .mockResolvedValue({ status: "success", message: "Fetched." });
});

it("fetches the cost types once when the page opens, without a message", async () => {
  const { rerender } = show();
  await waitFor(() => expect(again()).toBeEnabled());
  rerender(
    <StrictMode>
      <NextIntlClientProvider locale="en" messages={en}>
        <QuickPairingForm
          pairing={{ ...pairing, costTypesSyncedAt: "2026-12-25T10:00:00.000Z" }}
          timezone="Europe/Budapest"
        />
      </NextIntlClientProvider>
    </StrictMode>,
  );
  expect(fetchQuickCostTypesAction).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Fetched.")).not.toBeInTheDocument();
});

it("says what went wrong, and can be asked again", async () => {
  vi.mocked(fetchQuickCostTypesAction).mockResolvedValueOnce({
    ...{ status: "error", message: "QUiCK does not answer." },
  });
  show();
  expect(await screen.findByText("QUiCK does not answer.")).toBeVisible();
  await userEvent.click(again());
  expect(await screen.findByText("Fetched.")).toBeVisible();
});

it("says only once that QUiCK is down", async () => {
  const message = en.QuickSplit.quickErrors.unavailable;
  vi.mocked(fetchQuickCostTypesAction).mockResolvedValue({ status: "error", message });
  show({ partners: null, partnersError: "unavailable" });
  await waitFor(() => expect(again()).toBeEnabled());
  expect(screen.getAllByText(message, { exact: false })).toHaveLength(1);
});

it("keeps the page when the connection is lost", async () => {
  vi.mocked(fetchQuickCostTypesAction).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  show();
  expect(await screen.findByText(en.QuickSplit.pairing.errors.failed)).toBeVisible();
});

it("asks nothing of QUiCK without a connection", () => {
  show({ isConfigured: false, partners: null, partnersError: "not_configured" });
  expect(fetchQuickCostTypesAction).not.toHaveBeenCalled();
});

const person = (id: string, memberName: string, changes: Partial<QuickMemberRow> = {}) => ({
  ...{ memberId: id, memberName, isEmployee: false, partner: null, isPartnerClient: false },
  ...{ suggestion: null, restCostTypeId: null, ...changes },
});
const anna = { id: 1, name: "Példa Anna ev." };
const works = { id: 2, name: "Example Works Kft." };
const client = { id: 3, name: "Client Zrt." };
const partners = [anna, works];
const partnerOf = (name: string) =>
  screen.getByRole("combobox", { name: new RegExp(`^${name}: whose name it is under`) });
const save = () =>
  within(screen.getByRole("region", { name: "People" })).getByRole("button", { name: "Save" });

it("explains who the partner is, with an example for each kind of person", () => {
  show();
  const people = screen.getByRole("region", { name: "People" });
  const help = within(people)
    .getAllByRole("listitem")
    .map(({ textContent }) => textContent);
  expect(help).toEqual([
    expect.stringMatching(/^Contractor: .*“Kovács Anna ev\.”/),
    expect.stringMatching(/^Employee: .*“Szabó Péter”/),
    expect.stringMatching(/^Field on the right .*leave, sick days, time not logged/),
  ]);
});

it("fills in what is suggested, says why, and saves all of it at once", async () => {
  vi.mocked(saveQuickPairingAction).mockResolvedValue({ status: "success", message: "Saved." });
  const members = [
    person("a", "Anna Példa", { suggestion: { partner: anna, invoiceNumber: null } }),
    person("b", "Béla Minta", {
      ...{ partner: client, isPartnerClient: true },
      suggestion: { partner: works, invoiceNumber: "2026/7" },
    }),
    person("c", "Cili Próba"),
  ];
  show({ members, partners });
  expect(partnerOf("Anna Példa")).toHaveAccessibleDescription("Suggested by the name.");
  expect(partnerOf("Béla Minta")).toHaveTextContent(works.name);
  expect(partnerOf("Béla Minta")).toHaveAccessibleDescription(/only a client.*invoice 2026\/7/);
  const missing = screen.getByRole("region", { name: "No partner yet (1)" });
  expect(within(missing).getByRole("combobox")).toBe(partnerOf("Cili Próba"));

  await userEvent.click(save());
  expect(saveQuickPairingAction).toHaveBeenCalledWith({
    members: [
      { memberId: "a", partnerId: 1, suggestedOver: null },
      { memberId: "b", partnerId: 2, suggestedOver: 3 },
    ],
  });
});

it("saves that a suggestion was wrong", async () => {
  vi.mocked(saveQuickPairingAction).mockResolvedValue({ status: "success", message: "Saved." });
  const suggestion = { partner: anna, invoiceNumber: null };
  show({ members: [person("a", "Anna Példa", { suggestion })], partners });
  await userEvent.click(partnerOf("Anna Példa"));
  await userEvent.click(await screen.findByRole("option", { name: "No partner" }));
  await userEvent.click(save());
  expect(saveQuickPairingAction).toHaveBeenCalledWith({
    members: [{ memberId: "a", partnerId: null }],
  });
});

it("does not save a suggestion whose partner was chosen for somebody else", async () => {
  vi.mocked(saveQuickPairingAction).mockResolvedValue({ status: "success", message: "Saved." });
  const suggestion = { partner: anna, invoiceNumber: null };
  const members = [person("a", "Anna Példa", { suggestion }), person("b", "Béla Minta")];
  show({ members, partners });
  await userEvent.click(partnerOf("Béla Minta"));
  await userEvent.click(await screen.findByRole("option", { name: anna.name }));
  expect(partnerOf("Anna Példa")).toHaveTextContent("No partner");
  await userEvent.click(save());
  expect(saveQuickPairingAction).toHaveBeenCalledWith({
    members: [{ memberId: "b", partnerId: 1 }],
  });
});

it("folds away who is set already, and then there is nothing to save", () => {
  show({ members: [person("a", "Anna Példa", { partner: anna })], partners });
  expect(screen.getByText("Set (1)")).toBeVisible();
  expect(screen.getByText("Anna Példa")).not.toBeVisible();
  expect(save()).toBeDisabled();
});
