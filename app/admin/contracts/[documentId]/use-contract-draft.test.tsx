import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ContractForEditing } from "@/src/server/contracts";
import { saveContractAction } from "../actions";
import { useContractDraft } from "./use-contract-draft";

vi.mock("../actions", () => ({ saveContractAction: vi.fn() }));

const order = {
  id: "order-1",
  revision: 4,
  content: { hu: { version: 1, blocks: [] }, en: { version: 1, blocks: [] } },
  values: { issuedOn: "2027-01-01" },
  checkLanguage: null,
} as unknown as ContractForEditing;
const save = vi.mocked(saveContractAction);
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const sent = () => save.mock.calls.map(([edit]) => [edit.revision, edit.issuedOn]);

beforeEach(() => {
  vi.useFakeTimers();
  save.mockReset().mockImplementation(async (edit) => ({
    status: "success",
    data: { revision: edit.revision + 1 },
  }));
});
afterEach(() => vi.useRealTimers());

describe("useContractDraft", () => {
  it("saves once, a second after the last change", async () => {
    const { result } = renderHook(() => useContractDraft(order));
    act(() => result.current.change({ issuedOn: "2027-01-02" }));
    await wait(600);
    act(() => result.current.change({ issuedOn: "2027-01-03" }));
    await wait(600);
    expect(save).not.toHaveBeenCalled();
    expect(result.current.save.status).toBe("unsaved");
    await wait(400);
    expect(sent()).toEqual([[4, "2027-01-03"]]);
    expect(result.current.save.status).toBe("saved");
    expect(result.current.getRevision()).toBe(5);
  });

  it("sends a change made during a slow save after it, from the revision it made", async () => {
    let finishFirst = () => {};
    save.mockImplementationOnce(
      (edit) =>
        new Promise((resolve) => {
          finishFirst = () => resolve({ status: "success", data: { revision: edit.revision + 1 } });
        }),
    );
    const { result } = renderHook(() => useContractDraft(order));
    act(() => result.current.change({ issuedOn: "2027-01-02" }));
    await wait(1000);
    act(() => result.current.change({ issuedOn: "2027-01-03" }));
    await wait(5000);
    expect(save).toHaveBeenCalledTimes(1);
    finishFirst();
    await wait(0);
    expect(sent()).toEqual([
      [4, "2027-01-02"],
      [5, "2027-01-03"],
    ]);
  });

  it("never saves over somebody else's copy, until theirs is loaded", async () => {
    save.mockResolvedValueOnce({ status: "error", message: "changed", code: "conflict" });
    const { result } = renderHook(() => useContractDraft(order));
    act(() => result.current.change({ issuedOn: "2027-01-02" }));
    await wait(1000);
    act(() => result.current.change({ issuedOn: "2027-01-03" }));
    await wait(5000);
    expect(await act(() => result.current.flush())).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
    expect(result.current.save).toEqual({ status: "conflict", message: "changed" });

    act(() => result.current.reset({ ...order, revision: 9 }));
    act(() => result.current.change({ issuedOn: "2027-01-04" }));
    await wait(1000);
    expect(sent().at(-1)).toEqual([9, "2027-01-04"]);
  });

  it("keeps the text after a failed save and sends it on a retry", async () => {
    save.mockRejectedValueOnce(new Error("offline"));
    const { result } = renderHook(() => useContractDraft(order));
    act(() => result.current.change({ issuedOn: "2027-01-02" }));
    await wait(1000);
    expect(result.current.save.status).toBe("failed");
    expect(result.current.draft.issuedOn).toBe("2027-01-02");
    expect(await act(() => result.current.flush())).toBe(true);
    expect(result.current.save.status).toBe("saved");
  });

  it("sends the last second of typing when the page is left, but not for a deleted draft", async () => {
    const left = renderHook(() => useContractDraft(order));
    act(() => left.result.current.change({ issuedOn: "2027-01-02" }));
    left.unmount();
    await wait(0);
    expect(save).toHaveBeenCalledTimes(1);

    const deleted = renderHook(() => useContractDraft(order));
    act(() => deleted.result.current.change({ issuedOn: "2027-01-02" }));
    act(() => deleted.result.current.stop());
    deleted.unmount();
    await wait(2000);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
