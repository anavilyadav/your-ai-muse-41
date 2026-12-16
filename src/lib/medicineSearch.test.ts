import { describe, it, expect } from "vitest";
import { rankMedicineNames } from "./medicineSearch";

describe("rankMedicineNames (RX-019)", () => {
  const stock = [
    "Acidum sulphuricum", "Hepar sulphur", "Aurum sulphuratum", "Baryta sulphuratum",
    "Calcarea sulphurica", "Sulphur iodatum", "SULPHUR", "Sulphur", "Kali sulphuricum",
  ];
  it("puts the exact name first, once, whatever the case", () => {
    const r = rankMedicineNames(stock, "sulphur");
    expect(r[0].toLowerCase()).toBe("sulphur");
    expect(r.filter((n) => n.toLowerCase() === "sulphur")).toHaveLength(1);
  });
  it("then names starting with the term, then word matches", () => {
    const r = rankMedicineNames(stock, "Sulphur");
    expect(r[1]).toBe("Sulphur iodatum");
    expect(r.indexOf("Hepar sulphur")).toBeLessThan(r.indexOf("Acidum sulphuricum") + 1);
  });
  it("exact match survives even among many look-alikes (first 8 shown)", () => {
    const many = Array.from({ length: 60 }, (_, i) => `Remedy sulphuricum ${i}`).concat(["Sulphur"]);
    expect(rankMedicineNames(many, "sulph").slice(0, 8)).toContain("Sulphur");
  });
  it("ignores blanks", () => {
    expect(rankMedicineNames(["", "  ", "Arnica"], "arn")).toEqual(["Arnica"]);
  });
});
