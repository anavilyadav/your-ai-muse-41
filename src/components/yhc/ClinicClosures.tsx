// Clinic band / half day (18 Dec 2026, Dr. Yadav): one place to mark a
// closed day or a half day per branch. Booking stops for that time, and
// every patient already booked into it shows up in a call list until staff
// press "Bata diya".
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarX2, Phone, Check, Trash2, X } from "lucide-react";
import { useAuth, useEffectiveRole } from "@/lib/auth";
import { today } from "@/lib/supabase";
import { cn } from "@/lib/utils";
import {
  fetchClinicClosures,
  saveClinicClosure,
  removeClinicClosure,
  fetchClosureCallList,
  markClosureInformed,
  apptTypeLabel,
  branchLabel,
  type ApptType,
} from "@/lib/db";
import { closureText, type ClosureBranch, type ClosureKind } from "@/lib/clinicClosures";

const BRANCH_OPTIONS: { key: ClosureBranch; label: string }[] = [
  { key: "BAJAJ_NAGAR", label: "Bajaj Nagar" },
  { key: "JAGATPURA", label: "Jagatpura" },
  { key: "BOTH", label: "Dono" },
];

function invalidateClosureQueries(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ["clinic-closures"] });
  qc.invalidateQueries({ queryKey: ["closure-calls"] });
  qc.invalidateQueries({ queryKey: ["slot-availability"] });
}

const fmtDate = (d: string) => {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
};

export function ClinicClosuresModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const [date, setDate] = useState(today());
  const [branch, setBranch] = useState<ClosureBranch>("BAJAJ_NAGAR");
  const [kind, setKind] = useState<ClosureKind>("FULL");
  const [openFrom, setOpenFrom] = useState("11:00");
  const [openTo, setOpenTo] = useState("14:00");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const list = useQuery({ queryKey: ["clinic-closures"], queryFn: () => fetchClinicClosures(today()) });

  const save = async () => {
    if (!date) return toast.error("Tareekh chuno");
    if (date < today()) return toast.error("Beeti tareekh nahi chun sakte");
    if (kind === "HALF" && !(openFrom && openTo && openFrom < openTo)) return toast.error("Half day me khulne ka samay sahi daalo (shuru < band)");
    setSaving(true);
    const res = await saveClinicClosure({ closure_date: date, branch, kind, open_from: openFrom, open_to: openTo, reason, created_by_name: user?.name ?? null });
    setSaving(false);
    if (!res.success) return toast.error("Save nahi hua: " + res.error);
    toast.success("Save ho gaya. Is din ke booked patients call list me aa jayenge.");
    setReason("");
    invalidateClosureQueries(qc);
  };

  const remove = async (id: string) => {
    if (!window.confirm("Ye band / half day hata dein? Us din phir se slot khul jayenge.")) return;
    const res = await removeClinicClosure(id);
    if (!res.success) return toast.error("Hata nahi paye: " + res.error);
    toast.success("Hata diya");
    invalidateClosureQueries(qc);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="w-full sm:max-w-md max-h-[92vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-background p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg font-bold text-primary inline-flex items-center gap-2"><CalendarX2 className="h-5 w-5" /> Clinic band / Half day</h2>
          <button onClick={onClose} className="h-8 w-8 grid place-items-center rounded-full bg-muted" aria-label="Band karo"><X className="h-4 w-4" /></button>
        </div>

        <div className="rounded-2xl border border-border bg-surface p-3.5 space-y-3">
          <label className="block text-[12px] font-bold text-muted-foreground">Tareekh
            <input type="date" value={date} min={today()} onChange={(e) => setDate(e.target.value)} className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground" />
          </label>
          <div>
            <div className="text-[12px] font-bold text-muted-foreground mb-1">Branch</div>
            <div className="flex gap-1.5">
              {BRANCH_OPTIONS.map((b) => (
                <button key={b.key} type="button" onClick={() => setBranch(b.key)} className={cn("flex-1 rounded-full border px-2 py-1.5 text-[12px] font-bold", branch === b.key ? "bg-primary text-primary-foreground border-primary" : "bg-background text-foreground border-border")}>{b.label}</button>
              ))}
            </div>
          </div>
          <div>
            <div className="text-[12px] font-bold text-muted-foreground mb-1">Kya hai?</div>
            <div className="flex gap-1.5">
              <button type="button" onClick={() => setKind("FULL")} className={cn("flex-1 rounded-full border px-2 py-1.5 text-[12px] font-bold", kind === "FULL" ? "bg-destructive text-destructive-foreground border-destructive" : "bg-background text-foreground border-border")}>Poora din band</button>
              <button type="button" onClick={() => setKind("HALF")} className={cn("flex-1 rounded-full border px-2 py-1.5 text-[12px] font-bold", kind === "HALF" ? "bg-accent text-accent-foreground border-accent" : "bg-background text-foreground border-border")}>Half day</button>
            </div>
          </div>
          {kind === "HALF" && (
            <div>
              <div className="text-[12px] font-bold text-muted-foreground mb-1">Us din clinic sirf itne baje khula rahega</div>
              <div className="flex items-center gap-2">
                <input type="time" value={openFrom} onChange={(e) => setOpenFrom(e.target.value)} className="flex-1 rounded-xl border border-border bg-background px-3 py-2 text-sm" />
                <span className="text-xs text-muted-foreground">se</span>
                <input type="time" value={openTo} onChange={(e) => setOpenTo(e.target.value)} className="flex-1 rounded-xl border border-border bg-background px-3 py-2 text-sm" />
                <span className="text-xs text-muted-foreground">tak</span>
              </div>
            </div>
          )}
          <label className="block text-[12px] font-bold text-muted-foreground">Wajah (optional)
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="jaise: Holi, doctor bahar, bijli" className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground" />
          </label>
          <button onClick={save} disabled={saving} className="w-full rounded-full bg-primary text-primary-foreground font-bold py-2.5 text-sm disabled:opacity-60">
            {saving ? "Save ho raha hai…" : "Save karo"}
          </button>
          <p className="text-[11px] text-muted-foreground">Save karte hi is samay ke naye slot band ho jayenge. Jinka appointment pehle se hai, wo neeche call list me aayenge — call karke batao aur "Bata diya" dabao.</p>
        </div>

        <h3 className="mt-4 mb-2 text-[12px] font-bold uppercase tracking-wide text-muted-foreground">Aane wale band / half day</h3>
        {list.isLoading ? (
          <div className="text-xs text-muted-foreground">Load ho raha hai…</div>
        ) : (list.data ?? []).length === 0 ? (
          <div className="text-xs text-muted-foreground">Koi nahi.</div>
        ) : (
          <ul className="space-y-1.5">
            {(list.data ?? []).map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface px-3 py-2">
                <div className="text-[12.5px]">
                  <div className="font-bold text-primary">{fmtDate(c.closure_date)}</div>
                  <div className="text-muted-foreground">{closureText(c)}</div>
                </div>
                <button onClick={() => remove(c.id)} className="h-8 w-8 grid place-items-center rounded-full bg-destructive/15 text-destructive" aria-label="Hatao"><Trash2 className="h-3.5 w-3.5" /></button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4"><ClosureCallList /></div>
      </div>
    </div>
  );
}

/** Patients booked into a closed / half day who still need a call. Hidden when there are none (or the role cannot read appointments). */
export function ClosureCallList({ compact = false }: { compact?: boolean }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const role = useEffectiveRole();
  // Calling patients is reception's job; doctors and pharmacy share the
  // Queue page but should not see this list.
  const canCall = role === "OWNER" || role === "RECP1" || role === "RECP2" || (role as string) === "CALLING";
  const { data } = useQuery({ queryKey: ["closure-calls"], queryFn: fetchClosureCallList, refetchInterval: 120_000, retry: false, enabled: canCall });
  const [busy, setBusy] = useState<string | null>(null);
  if (!canCall || !data || data.length === 0) return null;

  const informed = async (id: string, name: string | null) => {
    setBusy(id);
    const res = await markClosureInformed(id, user?.name);
    setBusy(null);
    if (!res.success) return toast.error("Save nahi hua: " + res.error);
    toast.success(`${name ?? "Patient"} ko bata diya — list se hata diya`);
    qc.invalidateQueries({ queryKey: ["closure-calls"] });
  };

  return (
    <div className={cn("rounded-2xl border border-destructive/40 bg-destructive/10 p-3", compact ? "mt-2" : "")}>
      <div className="text-[12.5px] font-bold text-destructive inline-flex items-center gap-1.5">
        <CalendarX2 className="h-4 w-4" /> Clinic band / half day: {data.length} patient{data.length === 1 ? "" : "s"} ko call karke batana hai
      </div>
      <ul className="mt-2 space-y-1.5">
        {data.map(({ closure, appointment: a }) => (
          <li key={a.id} className="rounded-xl bg-background border border-border px-3 py-2">
            <div className="flex items-start justify-between gap-2">
              <div className="text-[12.5px] min-w-0">
                <div className="font-bold text-primary truncate">{a.patient_name ?? "Patient"}</div>
                <div className="text-muted-foreground">
                  {fmtDate(a.appointment_date)} · {(a.appointment_time ?? "").slice(0, 5) || "samay nahi"} · {branchLabel(a.branch)}{a.appointment_type ? ` · ${apptTypeLabel(a.appointment_type as ApptType)}` : ""}
                </div>
                <div className="text-destructive text-[11.5px]">{closureText(closure)}</div>
              </div>
              <div className="flex shrink-0 gap-1.5">
                {a.mobile && (
                  <a href={`tel:${a.mobile}`} className="rounded-full border border-border bg-surface px-2.5 py-1.5 text-[11.5px] font-bold text-primary inline-flex items-center gap-1"><Phone className="h-3.5 w-3.5" /> Call</a>
                )}
                <button disabled={busy === a.id} onClick={() => informed(a.id, a.patient_name)} className="rounded-full bg-success text-success-foreground px-2.5 py-1.5 text-[11.5px] font-bold inline-flex items-center gap-1 disabled:opacity-60"><Check className="h-3.5 w-3.5" /> Bata diya</button>
              </div>
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-muted-foreground">Naya samay dena ho to Appointments me "Reschedule" karo; phir yahan "Bata diya" dabao.</p>
    </div>
  );
}
