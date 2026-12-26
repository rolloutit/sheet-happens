import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import hu from "@/messages/hu.json";
import { contractFieldKeys } from "@/src/lib/contracts";
import type { TerminationForm } from "@/src/server/contracts";
import {
  noticeInput,
  terminationDetails,
  terminationReason,
} from "@/src/server/contracts/test-support";

const actions = vi.hoisted(() => ({
  createTerminationAction: vi.fn(),
  removeSignedCopyAction: vi.fn(),
  uploadSignedCopyAction: vi.fn(),
}));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push }) }));
vi.mock("../../../contracts/actions", () => actions);

const { TerminationClient } = await import("./TerminationClient");

const form: TerminationForm = {
  ...{ memberId: "m1", memberName: "Kis Elek", draft: null, documents: [] },
  details: {
    fields: [...contractFieldKeys("employerNotice")],
    details: terminationDetails,
    missing: [],
    suggestions: {},
    quickPartner: null,
  },
};
const document = {
  ...{ id: "d1", kind: "employerNotice", status: "DOWNLOADED", version: 2 },
  ...{
    effectiveFrom: "2027-02-14",
    issuedOn: "2027-01-15",
    reference: "REF-1",
    hasText: true,
    hasSignedFile: false,
  },
} as TerminationForm["documents"][number];

function show(change: Partial<TerminationForm> = {}, locale: "en" | "hu" = "en") {
  const onError = vi.fn();
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "en" ? en : hu}
      timeZone="Europe/Budapest"
      onError={onError}
    >
      <TerminationClient
        form={{ ...form, ...change }}
        today="2027-01-15"
        remainingLeaveDays={4.5}
      />
    </NextIntlClientProvider>,
  );
  // A missing message would only be logged otherwise.
  expect(onError).not.toHaveBeenCalled();
}

beforeEach(() => vi.clearAllMocks());

describe("the page of a termination", () => {
  it("sends the draft it was opened on, and opens the text", async () => {
    actions.createTerminationAction.mockResolvedValue({ status: "success", data: { id: "d9" } });
    const draft = { id: "d1", revision: 4, kind: "employerNotice", input: noticeInput } as const;
    show({ draft: { ...draft, issuedOn: "2027-01-15", lastDay: "2027-02-14" } });

    expect(screen.getByLabelText("What happened?")).toHaveValue(terminationReason);
    // Said again every time: the day it is about may be another one by now.
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Write the text again" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/admin/contracts/d9"));
    expect(actions.createTerminationAction).toHaveBeenCalledWith(
      expect.objectContaining({
        ...{ memberId: "m1", input: noticeInput, lawConfirmed: true },
        replaces: { id: "d1", revision: 4 },
      }),
    );
  });

  it("stays, with the reason, when it could not be made", async () => {
    actions.createTerminationAction.mockResolvedValue({ status: "error", message: "No way." });
    const draft = { id: "d1", revision: 4, kind: "employerNotice", input: noticeInput } as const;
    show({ draft: { ...draft, issuedOn: "2027-01-15", lastDay: "2027-02-14" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Write the text again" }));

    expect(await screen.findByText("No way.")).toBeVisible();
    expect(screen.getByLabelText("What happened?")).toHaveValue(terminationReason);
    expect(push).not.toHaveBeenCalled();
  });

  it("lists the documents, and takes the signed one", async () => {
    show({ documents: [document, { ...document, id: "d2", version: 1, status: "SIGNED" }] });
    const list = within(screen.getByRole("region", { name: "Documents" }));
    expect(list.getAllByRole("listitem")).toHaveLength(2);
    expect(list.getByRole("link", { name: "Signed PDF: Notice by the employer" })).toHaveAttribute(
      "href",
      "/admin/contracts/d2/signed",
    );

    fireEvent.click(
      list.getByRole("button", { name: "Upload signed: Notice by the employer, Version 2" }),
    );
    expect(
      within(screen.getByRole("dialog")).getByText(
        "Kis Elek: the last day of employment is Feb 14, 2027.",
      ),
    ).toBeVisible();
  });

  it("takes back a wrong signed copy, once that is confirmed", async () => {
    actions.removeSignedCopyAction.mockResolvedValueOnce({ status: "error", message: "No way." });
    actions.removeSignedCopyAction.mockResolvedValueOnce({ status: "success", message: "Gone." });
    show({ documents: [{ ...document, status: "SIGNED", hasSignedFile: true }] });
    fireEvent.click(
      screen.getByRole("button", { name: "Remove signed copy: Notice by the employer, Version 2" }),
    );
    expect(actions.removeSignedCopyAction).not.toHaveBeenCalled();

    const dialog = within(screen.getByRole("dialog", { name: "Remove the signed copy?" }));
    fireEvent.click(dialog.getByRole("button", { name: "Remove copy" }));
    expect(await dialog.findByText("No way.")).toBeVisible();
    const again = dialog.getByRole("button", { name: "Remove copy" });
    await waitFor(() => expect(again).toBeEnabled());
    fireEvent.click(again);
    expect(await screen.findByText("Gone.")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(actions.removeSignedCopyAction).toHaveBeenLastCalledWith("d1");
  });

  it("only shows what is kept of somebody anonymized", () => {
    show({
      details: null,
      documents: [document, { ...document, id: "d2", status: "SIGNED", hasSignedFile: true }],
    });
    expect(screen.getAllByRole("link", { name: /^Open: / })).toHaveLength(2);
    expect(screen.getByRole("link", { name: /^Signed PDF: / })).toBeVisible();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("has every text in Hungarian, too", () => {
    show({ documents: [document, { ...document, id: "d2", status: "SIGNED" }] }, "hu");
    expect(screen.getByRole("button", { name: "Szöveg elkészítése" })).toBeVisible();
  });
});
