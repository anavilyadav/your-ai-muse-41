import { describe, expect, it } from "vitest";
import { closureBlocksTime, closureFor, closureText, filterTimesForClosure, type ClinicClosure } from "./clinicClosures";

const full: ClinicClosure = { id: "1", closure_date: "2026-12-25", branch: "BAJAJ_NAGAR", kind: "FULL", open_from: null, open_to: null, reason: "Christmas" };
const half: ClinicClosure = { id: "2", closure_date: "2026-12-26", branch: "BOTH", kind: "HALF", open_from: "11:00", open_to: "14:00", reason: null };

describe("clinic closures", () => {
  it("finds the closure for a branch and date, BOTH covers every branch", () => {
    expect(closureFor([full, half], "BAJAJ_NAGAR", "2026-12-25")?.id).toBe("1");
    expect(closureFor([full, half], "JAGATPURA", "2026-12-25")).toBeNull();
    expect(closureFor([full, half], "JAGATPURA", "2026-12-26")?.id).toBe("2");
  });

  it("a full-day closure wins over a half day on the same date", () => {
    const halfSameDay = { ...half, closure_date: "2026-12-25" };
    expect(closureFor([halfSameDay, full], "BAJAJ_NAGAR", "2026-12-25")?.kind).toBe("FULL");
  });

  it("half day blocks times outside the open window only", () => {
    expect(closureBlocksTime(half, "11:00")).toBe(false);
    expect(closureBlocksTime(half, "13:45")).toBe(false);
    expect(closureBlocksTime(half, "14:00")).toBe(true);
    expect(closureBlocksTime(half, "10:30")).toBe(true);
    expect(closureBlocksTime(half, null)).toBe(true);
    expect(closureBlocksTime(full, "12:00")).toBe(true);
  });

  it("filters slot times", () => {
    expect(filterTimesForClosure(["11:00", "13:30", "15:00"], half)).toEqual(["11:00", "13:30"]);
    expect(filterTimesForClosure(["11:00"], full)).toEqual([]);
    expect(filterTimesForClosure(["11:00"], null)).toEqual(["11:00"]);
  });

  it("describes a closure in Hinglish", () => {
    expect(closureText(full)).toBe("Bajaj Nagar poora din band (Christmas)");
    expect(closureText(half)).toBe("Dono branch half day: sirf 11:00–14:00 khula");
  });
});
