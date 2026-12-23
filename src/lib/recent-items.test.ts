import { afterEach, describe, expect, it, vi } from "vitest";

import { clearRecent, readRecent, rememberRecent } from "./recent-items";

describe("recent items", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("keeps ten, the newest first, each once", () => {
    for (let id = 0; id < 12; id += 1) rememberRecent("me", { type: "person", id: String(id) });
    rememberRecent("me", { type: "person", id: "5" });

    const ids = readRecent("me").map(({ id }) => id);
    expect(ids).toHaveLength(10);
    expect(ids.slice(0, 3)).toEqual(["5", "11", "10"]);
    expect(ids.filter((id) => id === "5")).toHaveLength(1);
  });

  it("stores a type and an id, whatever else it is given", () => {
    const row = { type: "person" as const, id: "1", title: "Lena Varga" };
    rememberRecent("me", row);
    expect(JSON.stringify({ ...localStorage })).not.toContain("Lena");
  });

  it("keeps members apart, and remembers nothing for nobody", () => {
    rememberRecent("me", { type: "person", id: "1" });
    rememberRecent(undefined, { type: "person", id: "2" });

    expect(readRecent("somebody-else")).toEqual([]);
    expect(readRecent(undefined)).toEqual([]);
    expect(localStorage).toHaveLength(1);
  });

  it("clears everyone's, and nothing else", () => {
    localStorage.setItem("theme", "dark");
    rememberRecent("me", { type: "person", id: "1" });
    rememberRecent("you", { type: "person", id: "2" });
    clearRecent();

    expect({ ...localStorage }).toEqual({ theme: "dark" });
  });

  it("survives damaged or blocked storage", () => {
    localStorage.setItem("sheet-happens:recent:me", "{not json");
    expect(readRecent("me")).toEqual([]);
    localStorage.setItem(
      "sheet-happens:recent:me",
      '[{"type":"person"},{"type":"person","id":"1"}]',
    );
    expect(readRecent("me")).toEqual([{ type: "person", id: "1" }]);

    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => rememberRecent("me", { type: "person", id: "2" })).not.toThrow();
  });
});
