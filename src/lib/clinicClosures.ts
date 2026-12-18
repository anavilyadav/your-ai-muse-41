// Clinic band / half day (18 Dec 2026, Dr. Yadav): "jis din half day ya
// chutti dale ... us din ke slot nahi ho ... appointment de chuke ... staff
// call krke inform kre sabko". Pure helpers, shared by the slot picker, the
// booking guard and the call list (table: public.clinic_closures, 0125).

export type ClosureBranch = "BAJAJ_NAGAR" | "JAGATPURA" | "BOTH";
export type ClosureKind = "FULL" | "HALF";

export interface ClinicClosure {
  id: string;
  closure_date: string; // YYYY-MM-DD
  branch: ClosureBranch;
  kind: ClosureKind;
  /** HALF: the clinic is OPEN only from open_from to open_to ("HH:MM"). */
  open_from: string | null;
  open_to: string | null;
  reason: string | null;
  created_by_name?: string | null;
  created_at?: string;
}

/** The closure that applies to this branch on this date; a full-day closure wins over a half day. */
export function closureFor(closures: ClinicClosure[], branch: string, date: string): ClinicClosure | null {
  const hits = closures.filter((c) => c.closure_date === date && (c.branch === "BOTH" || c.branch === branch));
  return hits.find((c) => c.kind === "FULL") ?? hits[0] ?? null;
}

/** True when an appointment at `time` ("HH:MM") cannot happen because of this closure. */
export function closureBlocksTime(c: ClinicClosure, time: string | null | undefined): boolean {
  if (c.kind === "FULL") return true;
  const t = (time ?? "").slice(0, 5);
  if (!/^\d\d:\d\d$/.test(t)) return true; // no time on the booking: staff should still call
  return !(c.open_from && c.open_to && t >= c.open_from && t < c.open_to);
}

/** Keep only the slot times the clinic is open for on a half day. */
export function filterTimesForClosure(times: string[], c: ClinicClosure | null): string[] {
  if (!c) return times;
  if (c.kind === "FULL") return [];
  return times.filter((t) => !closureBlocksTime(c, t));
}

const BRANCH_TEXT: Record<ClosureBranch, string> = { BAJAJ_NAGAR: "Bajaj Nagar", JAGATPURA: "Jagatpura", BOTH: "Dono branch" };

/** "Bajaj Nagar poora din band" / "Dono branch half day: 11:00–14:00 khula". */
export function closureText(c: ClinicClosure): string {
  const where = BRANCH_TEXT[c.branch] ?? c.branch;
  const what = c.kind === "FULL" ? "poora din band" : `half day: sirf ${c.open_from}–${c.open_to} khula`;
  return `${where} ${what}${c.reason ? ` (${c.reason})` : ""}`;
}
