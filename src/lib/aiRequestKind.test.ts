import { describe, it, expect } from "vitest";
import { aiRequestKind } from "./aiRequestKind";

describe("aiRequestKind", () => {
  it("reads the markers Kanha is told to use", () => {
    expect(aiRequestKind("Staff chahiye: doctor se baat")).toBe("STAFF");
    expect(aiRequestKind("Follow-up B-84-7")).toBe("FOLLOWUP");
    expect(aiRequestKind("follow up b-12-34")).toBe("FOLLOWUP");
    expect(aiRequestKind("Payment done - verify")).toBe("PAYMENT");
  });
  it("treats everything else as a new patient", () => {
    expect(aiRequestKind("2 saal se khujli")).toBe("NEW_PATIENT");
    expect(aiRequestKind(null)).toBe("NEW_PATIENT");
  });
});
