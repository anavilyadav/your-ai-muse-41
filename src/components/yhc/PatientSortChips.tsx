import { useEffect, useMemo, useState } from "react";
import { ArrowDownUp } from "lucide-react";
import { cn } from "@/lib/utils";
import { PATIENT_SORTS, sortPatients, type PatientSort } from "@/lib/patientSearch";

const STORAGE_KEY = "yhc-patient-sort";
const DIR_KEY = "yhc-patient-sort-dir";

function readSaved(): PatientSort {
  try {
    const v = localStorage.getItem(STORAGE_KEY) as PatientSort | null;
    if (v && PATIENT_SORTS.some((s) => s.key === v)) return v;
  } catch {}
  return "best";
}

/** One sort choice shared by every patient search box, remembered on this device. */
export function usePatientSort() {
  const [sort, setSortState] = useState<PatientSort>(readSaved);
  const setSort = (s: PatientSort) => {
    setSortState(s);
    try { localStorage.setItem(STORAGE_KEY, s); } catch {}
  };
  return [sort, setSort] as const;
}

// Ulta kram (19 Dec 2026, Dr. Yadav: "ascending descending order bhi nahi
// mil rahe searches me"): one device-wide switch that flips the chosen
// order (Z→A, bada card number pehle, purani visit pehle …). Shared by the
// chips and every list through a tiny store, so callers need no changes.
export type SortDir = "normal" | "ulta";
let currentDir: SortDir = (() => {
  try { return localStorage.getItem(DIR_KEY) === "ulta" ? "ulta" : "normal"; } catch { return "normal"; }
})();
const dirListeners = new Set<(d: SortDir) => void>();

export function usePatientSortDir() {
  const [dir, setLocal] = useState<SortDir>(currentDir);
  useEffect(() => {
    dirListeners.add(setLocal);
    return () => { dirListeners.delete(setLocal); };
  }, []);
  const setDir = (d: SortDir) => {
    currentDir = d;
    try { localStorage.setItem(DIR_KEY, d); } catch {}
    dirListeners.forEach((fn) => fn(d));
  };
  return [dir, setDir] as const;
}

const DIR_LABEL: Record<Exclude<PatientSort, "best">, [string, string]> = {
  name: ["A → Z", "Z → A"],
  card: ["Chhota → Bada", "Bada → Chhota"],
  recent: ["Naya pehle", "Purana pehle"],
  visits: ["Zyada pehle", "Kam pehle"],
};

/** Patient search results in the chosen order (and direction). */
export function useSortedPatients<T extends Record<string, any>>(rows: T[] | undefined, sort: PatientSort, term: string): T[] {
  const [dir] = usePatientSortDir();
  return useMemo(() => {
    const out = sortPatients(rows ?? [], sort, term);
    return dir === "ulta" && sort !== "best" ? out.reverse() : out;
  }, [rows, sort, term, dir]);
}

export function PatientSortChips({ value, onChange, className, onDirChange }: { value: PatientSort; onChange: (s: PatientSort) => void; className?: string; onDirChange?: (d: SortDir) => void }) {
  const [dir, setDir] = usePatientSortDir();
  return (
    <div className={cn("flex flex-wrap items-center gap-1", className)}>
      <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-muted-foreground mr-0.5">Sort</span>
      {PATIENT_SORTS.map((s) => (
        <button
          key={s.key}
          type="button"
          // Keeps focus in the search box, so a dropdown list stays open.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onChange(s.key)}
          className={cn(
            "shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-semibold",
            value === s.key ? "bg-primary text-primary-foreground border-primary" : "bg-surface border-border text-muted-foreground",
          )}
        >
          {s.label}
        </button>
      ))}
      {value !== "best" && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { const next: SortDir = dir === "ulta" ? "normal" : "ulta"; setDir(next); onDirChange?.(next); }}
          className={cn(
            "shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-bold inline-flex items-center gap-1",
            dir === "ulta" ? "bg-accent text-accent-foreground border-accent" : "bg-surface border-border text-primary",
          )}
          aria-label="Kram ulta karo"
        >
          <ArrowDownUp className="h-3 w-3" /> {DIR_LABEL[value][dir === "ulta" ? 1 : 0]}
        </button>
      )}
    </div>
  );
}
