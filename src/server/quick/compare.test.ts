import { describe, expect, it } from "vitest";

import type { QuickExpense } from "./client";
import { buildLines, findInvoice, findPayslip, type CalculatedPart } from "./compare";
import { nameKey, suggestByName, suggestPerson } from "./names";

const expense = (invoiceNumber: string, netCents = 100, partnerId = 5): QuickExpense => ({
  ...{ id: 1, partnerId, invoiceNumber, currencyCode: "HUF" },
  assignments: [{ costTypeId: 1, netCents }],
});

describe("findPayslip", () => {
  it("finds the initials and the month, of the same person only", () => {
    const expenses = [
      ...[expense("AE2610", 1), expense("ae 2611", 2), expense("AE2611", 4, 6)],
      ...[expense("SZÉP2611", 8), expense("INV-2611", 16), expense("2611", 32)],
    ];
    expect(findPayslip(expenses, 5, "2026-11")?.assignments).toEqual([
      { costTypeId: 1, netCents: 2 },
    ]);
    expect(findPayslip(expenses, 5, "2026-12")).toBeNull();
  });

  it("passes over one that is only uploaded, without an amount", () => {
    expect(findPayslip([expense("AE2611", 0)], 5, "2026-11")).toBeNull();
  });

  it("adds up two items of the same month", () => {
    const expenses = [expense("AE2611", 2), expense("ÁÉ2611", 3)];
    expect(findPayslip(expenses, 5, "2026-11")?.assignments).toHaveLength(2);
  });
});

it("finds an invoice whatever its spacing and dashes", () => {
  const expenses = [expense("E-2026–7"), expense("E-2026-70")];
  expect(findInvoice(expenses, 5, "e-2026 -7")?.assignments).toHaveLength(1);
  expect(findInvoice(expenses, 6, "E-2026-7")).toBeNull();
});

describe("buildLines", () => {
  const atlas = { id: "t1", name: "Atlas", quickId: 1, missing: false };
  const vega = { id: "t2", name: "Vega", quickId: null, missing: false };
  const part = (
    costType: CalculatedPart["costType"],
    cents: number | null,
    projectId: string | null = "p1",
  ): CalculatedPart => ({
    ...{ costType, cents },
    project: projectId ? { projectId, projectName: projectId, minutes: 60 } : null,
  });
  const build = (parts: CalculatedPart[], booked: [number | null, number][] | null) =>
    buildLines({
      ...{ parts, costTypes: [atlas, vega], costTypeNames: new Map([[9, "Old one"]]) },
      booked: booked && {
        currencyCode: "HUF",
        assignments: booked.map(([costTypeId, netCents]) => ({ costTypeId, netCents })),
      },
    });

  it("adds up projects that share a cost type, and the rest that goes there too", () => {
    const { lines, agrees } = build(
      [part(atlas, 1000), part(atlas, 2000, "p2"), part(atlas, 500, null)],
      [[1, 3500]],
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ calculated: "35.00", booked: "35.00", isRest: true });
    expect(lines[0]!.projects).toHaveLength(2);
    expect(agrees).toBe(true);
  });

  it("allows for rounding by hand, and for nothing more", () => {
    const parts = [part(atlas, 50_000_00)];
    expect(build(parts, [[1, 50_001_00]]).agrees).toBe(true);
    expect(build(parts, [[1, 50_100_00]]).agrees).toBe(false);
  });

  it("shows what is booked on a type that was not calculated", () => {
    const { lines, agrees } = build(
      [part(atlas, 100_000)],
      [
        [1, 40_000],
        [9, 50_000],
        [null, 10_000],
      ],
    );
    expect(agrees).toBe(false);
    expect(lines.map(({ costType, calculated }) => [costType?.name, calculated])).toEqual([
      ["Atlas", "1000.00"],
      ["Old one", "0.00"],
      [undefined, "0.00"],
    ]);
  });

  it("marks a new type, and what has none", () => {
    const { lines, isComplete } = build([part(vega, 2), part(null, 1), part(null, 1, "p2")], null);
    expect(isComplete).toBe(false);
    expect(lines.map(({ costType, booked }) => [costType?.state, booked])).toEqual([
      ["pending", null],
      [undefined, null],
      [undefined, null],
    ]);
  });

  it("never agrees while the amount is not known", () => {
    const { lines, agrees } = build([part(atlas, null)], [[1, 0]]);
    expect(lines[0]!.calculated).toBeNull();
    expect(agrees).toBe(false);
  });
});

describe("names", () => {
  it("ignores case, accents and spacing", () => {
    expect(nameKey("  Árvíz   APP ")).toBe(nameKey("arviz app"));
  });

  it("suggests the same name, and nothing when there are two", () => {
    const options = [{ name: "Atlas" }, { name: "Vega" }, { name: "vega" }];
    expect(suggestByName("ATLAS", options)).toBe(options[0]);
    expect(suggestByName("Vega", options)).toBeNull();
    expect(suggestByName("Atlas App", options)).toBeNull();
    expect(suggestByName("", options)).toBeNull();
  });

  const found = (name: string, partners: string[], isEmployee = false) =>
    suggestPerson(
      name,
      partners.map((partner) => ({ name: partner })),
      { isEmployee },
    )?.name ?? null;

  it("knows a person by either order of the names", () => {
    expect(found("Anna Példa", ["Példa Anna", "Példa Anna Mária"])).toBe("Példa Anna");
    expect(found("", ["Példa Anna"])).toBeNull();
    expect(found("Anna", ["Példa Anna"])).toBeNull();
  });

  it.each(["Példa Anna ev.", "PÉLDA ANNA E.V., 12345678", "Példa Anna, 12345678", "Példa Anna EV"])(
    "knows a sole trader listed as %s",
    (partner) => {
      expect(found("Anna Példa", [partner, "Példa Béla ev."])).toBe(partner);
      expect(found("Anna Példa", [partner], true)).toBeNull();
    },
  );

  it("tells the payslips of a person from their business", () => {
    const both = ["Példa Anna", "Példa Anna egyéni vállalkozó"];
    expect(found("Anna Példa", both, true)).toBe(both[0]);
    expect(found("Anna Példa", both)).toBe(both[1]);
  });

  it("allows one more given name, and nothing when two are as good", () => {
    expect(found("Anna Példa", ["Példa Anna Éva", "Példa Béla"], true)).toBe("Példa Anna Éva");
    expect(found("Anna Példa", ["Példa Anna Éva", "Példa Anna Mária"], true)).toBeNull();
    expect(found("Anna Példa", ["Példa Anna és Társa Tanácsadó"], true)).toBeNull();
    expect(found("Éva Példa", ["Évai Példa"], true)).toBeNull();
  });
});
