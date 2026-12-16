/**
 * Rank medicine names for the doctor's Rx search (QA bug RX-019, 16 Dec 2026).
 * The search used to take the first 20 stock rows in no order, so typing
 * "Sulphur" showed Acidum sulphuricum, Hepar sulphur… but never Sulphur.
 * Order: exact name, then names starting with the term, then names with a
 * word starting with it, then any other match; shorter names first within
 * each group. Each name appears once.
 */
export function rankMedicineNames(names: string[], term: string): string[] {
  const t = term.trim().toLowerCase();
  const seen = new Map<string, string>();
  for (const n of names) {
    const name = (n ?? "").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (!seen.has(key)) seen.set(key, name);
  }
  const score = (key: string) => {
    if (!t) return 3;
    if (key === t) return 0;
    if (key.startsWith(t)) return 1;
    if (key.split(/[\s\-.(/]+/).some((w) => w.startsWith(t))) return 2;
    return 3;
  };
  return Array.from(seen.entries())
    .sort(([a], [b]) => score(a) - score(b) || a.length - b.length || a.localeCompare(b))
    .map(([, name]) => name);
}
