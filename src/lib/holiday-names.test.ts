import { describe, expect, it } from "vitest";

import { holidayNameFor } from "./holiday-names";

const christmas = { localName: "Karácsony", name: "Christmas Day" };

describe("holidayNameFor", () => {
  it("uses the Hungarian name in Hungarian and the English one otherwise", () => {
    expect(holidayNameFor(christmas, "hu")).toBe("Karácsony");
    expect(holidayNameFor(christmas, "en")).toBe("Christmas Day");
  });
});
