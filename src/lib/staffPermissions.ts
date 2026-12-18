// Per-staff screen permissions (18 Dec 2026, Dr. Yadav: "har staff alag
// screen permission"). Until now a switch could only be set per ROLE
// (settings key recp_perm:<role>:<screen>), so two people on RECP2 always
// had the same screens. A per-person switch now sits on top:
//   user_perm:<userId>:<screen>  ("true" / "false")
// Order: the person's own switch, else the role switch, else ON.
// A person's switch can only narrow or restore screens their role's page
// allows at all (each route's AuthGate `allow` list still decides that).

export const userPermKey = (userId: string, screenKey: string) => `user_perm:${userId}:${screenKey}`;
export const rolePermKey = (role: string, screenKey: string) => `recp_perm:${role}:${screenKey}`;

export function resolveScreenPermission(
  perms: Record<string, boolean>,
  opts: { userId: string | null | undefined; role: string; screenKey: string; applyUserOverride: boolean },
): boolean {
  if (opts.applyUserOverride && opts.userId) {
    const own = perms[userPermKey(opts.userId, opts.screenKey)];
    if (own !== undefined) return own;
  }
  return perms[rolePermKey(opts.role, opts.screenKey)] !== false;
}
