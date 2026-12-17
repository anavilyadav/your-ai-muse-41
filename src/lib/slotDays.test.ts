import { describe, it, expect } from "vitest";
import { weekdayOf, branchOpenOn, DEFAULT_SLOT_CONFIG } from "./db";

describe("branch open days (APPT-016)", () => {
  it("weekdayOf reads the calendar date, not the device timezone", () => {
    expect(weekdayOf("2026-12-20")).toBe(0); // Sunday
    expect(weekdayOf("2026-12-21")).toBe(1); // Monday
    expect(weekdayOf("2026-12-19")).toBe(6); // Saturday
  });
  it("Jagatpura takes appointments only on Sunday by default", () => {
    expect(branchOpenOn(DEFAULT_SLOT_CONFIG, "JAGATPURA", "2026-12-20")).toBe(true);
    expect(branchOpenOn(DEFAULT_SLOT_CONFIG, "JAGATPURA", "2026-12-21")).toBe(false);
  });
  it("Bajaj Nagar stays open every day, Sunday included (owner decision)", () => {
    for (const d of ["2026-12-20", "2026-12-21", "2026-12-26"]) {
      expect(branchOpenOn(DEFAULT_SLOT_CONFIG, "BAJAJ_NAGAR", d)).toBe(true);
    }
  });
  it("defaults start at 11:00", () => {
    expect(DEFAULT_SLOT_CONFIG.hours.BAJAJ_NAGAR).toEqual({ start: "11:00", end: "20:00" });
    expect(DEFAULT_SLOT_CONFIG.hours.JAGATPURA).toEqual({ start: "11:00", end: "14:00" });
  });
});
