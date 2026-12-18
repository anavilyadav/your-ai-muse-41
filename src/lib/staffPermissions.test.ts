import { describe, expect, it } from "vitest";
import { resolveScreenPermission, rolePermKey, userPermKey } from "./staffPermissions";

describe("per-staff screen permissions", () => {
  const base = { userId: "u1", role: "RECP2", screenKey: "payment", applyUserOverride: true };

  it("defaults to ON when nothing is set", () => {
    expect(resolveScreenPermission({}, base)).toBe(true);
  });

  it("uses the role switch when the person has none", () => {
    expect(resolveScreenPermission({ [rolePermKey("RECP2", "payment")]: false }, base)).toBe(false);
  });

  it("the person's own switch beats the role switch, both ways", () => {
    expect(resolveScreenPermission({ [rolePermKey("RECP2", "payment")]: true, [userPermKey("u1", "payment")]: false }, base)).toBe(false);
    expect(resolveScreenPermission({ [rolePermKey("RECP2", "payment")]: false, [userPermKey("u1", "payment")]: true }, base)).toBe(true);
  });

  it("another person's switch does not apply", () => {
    expect(resolveScreenPermission({ [userPermKey("u2", "payment")]: false }, base)).toBe(true);
  });

  it("owner previewing a role sees the role, not any person's switch", () => {
    expect(resolveScreenPermission({ [userPermKey("u1", "payment")]: false }, { ...base, applyUserOverride: false })).toBe(true);
  });
});
