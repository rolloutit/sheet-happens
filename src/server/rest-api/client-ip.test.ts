import { describe, expect, it } from "vitest";

import { clientIpFromHeaders } from "./client-ip";

describe("clientIpFromHeaders", () => {
  it.each([
    ["the only hop", { "x-forwarded-for": "203.0.113.7" }, "203.0.113.7"],
    [
      "the hop the edge proxy appended, not one the client forged",
      { "x-forwarded-for": "10.0.0.1, 203.0.113.7" },
      "203.0.113.7",
    ],
    ["a trimmed, non-empty entry", { "x-forwarded-for": "203.0.113.7 , " }, "203.0.113.7"],
    ["x-real-ip without a forwarded list", { "x-real-ip": " 203.0.113.9 " }, "203.0.113.9"],
    ["null with neither header", {}, null],
  ])("returns %s", (_label, headers, expected) => {
    expect(clientIpFromHeaders(new Headers(headers))).toBe(expected);
  });
});
