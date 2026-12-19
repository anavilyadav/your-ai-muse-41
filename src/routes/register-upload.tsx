import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Camera, CheckCircle2, BookOpen, ShieldOff, UserPlus, X } from "lucide-react";
import { AuthGate, ErrorBlock } from "@/components/yhc/AuthGate";
import { RoleShell } from "@/components/yhc/RoleShell";
import { UploadDocumentModal } from "@/components/yhc/UploadDocumentModal";
import { useAuth, useEffectiveRole } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { fetchRegisterForUpload, createPatientFromRegister, fetchStaff, fetchSettings, upsertSetting, deleteSetting, type RegisterUploadRow } from "@/lib/db";
import { userPermKey, rolePermKey } from "@/lib/staffPermissions";

// Register Upload (19 Dec 2026, Dr. Yadav): staff pick up one physical card
// register (e.g. B-82) and photograph every patient's papers in card order,
// straight from the in-app camera — nothing is saved in the phone's
// gallery. Several people can work at once (each on their own register);
// the Owner gives or takes access per person (permKey "registerUpload",
// OFF for every role by default) and can close it for everyone.

export const REGISTER_UPLOAD_ROLES = ["RECP1", "RECP2", "CASE_DR", "OWNER"] as const;

export const Route = createFileRoute("/register-upload")({
  head: () => ({ meta: [{ title: "Register Upload — YHC" }, { name: "robots", content: "noindex" }] }),
  component: () => (
    <AuthGate allow={[...REGISTER_UPLOAD_ROLES]} permKey="registerUpload">
      <RegisterUploadPage />
    </AuthGate>
  ),
});

const SERIES = ["A", "B", "K", "AA", "AB"];

function RegisterUploadPage() {
  const qc = useQueryClient();
  const role = useEffectiveRole();
  const { user } = useAuth();
  const [series, setSeries] = useState("B");
  const [registerInput, setRegisterInput] = useState("");
  const [register, setRegister] = useState("");
  const [uploadFor, setUploadFor] = useState<RegisterUploadRow | null>(null);
  const [addFor, setAddFor] = useState<string | null>(null); // card number with no patient
  const [onlyPending, setOnlyPending] = useState(false);

  const q = useQuery({
    queryKey: ["register-upload", series, register],
    queryFn: () => fetchRegisterForUpload(series, register),
    enabled: !!register,
  });
  const rows = q.data ?? [];
  const withPatient = rows.filter((r) => r.patient);
  const done = withPatient.filter((r) => r.docs > 0).length;
  const missing = rows.filter((r) => !r.patient).length;
  const shown = useMemo(() => (onlyPending ? rows.filter((r) => r.patient && r.docs === 0) : rows), [rows, onlyPending]);

  const open = () => {
    const r = registerInput.trim();
    if (!/^\d{1,3}$/.test(r)) return toast.error("Register number likho, jaise 82");
    setRegister(String(Number(r)).padStart(2, "0"));
  };

  return (
    <RoleShell title="Register Upload" subtitle="Register uthao, har patient ke paper ki photo" showBack>
      {role === "OWNER" && user?.role === "OWNER" && <OwnerAccessPanel />}

      <div className="rounded-2xl bg-surface border border-border p-3.5">
        <div className="text-[11px] font-bold uppercase text-muted-foreground mb-1.5">Series</div>
        <div className="flex flex-wrap gap-1.5">
          {SERIES.map((s) => (
            <button key={s} onClick={() => { setSeries(s); setRegister(""); }} className={cn("rounded-full border px-3.5 py-1.5 text-[12.5px] font-bold", series === s ? "bg-primary text-primary-foreground border-primary" : "bg-background border-border text-foreground")}>{s}</button>
          ))}
        </div>
        <div className="mt-3 flex gap-2">
          <input
            inputMode="numeric"
            value={registerInput}
            onChange={(e) => setRegisterInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") open(); }}
            placeholder="Register number, jaise 82"
            className="flex-1 rounded-xl border border-border bg-background px-3 py-2.5 text-sm"
          />
          <button onClick={open} className="rounded-full bg-primary text-primary-foreground px-4 text-sm font-bold">Kholo</button>
        </div>
      </div>

      {register && (
        <div className="mt-3">
          {q.isLoading ? (
            <div className="text-center text-xs text-muted-foreground py-6">Register {series}-{register} load ho raha hai…</div>
          ) : q.isError ? (
            <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
          ) : rows.length === 0 ? (
            <div className="rounded-2xl border border-border bg-surface p-4 text-center text-sm text-muted-foreground">
              {series}-{register} me app me koi patient nahi mila. Register number dobara dekho.
            </div>
          ) : (
            <>
              <div className="rounded-2xl bg-primary text-primary-foreground p-3.5">
                <div className="flex items-center gap-2 text-[15px] font-extrabold"><BookOpen className="h-4 w-4" /> Register {series}-{register}</div>
                <div className="mt-1 text-[12.5px]">{done} / {withPatient.length} patients ke paper ho gaye{missing ? ` · ${missing} number app me nahi` : ""}</div>
                <div className="mt-2 h-2 rounded-full bg-white/25 overflow-hidden">
                  <div className="h-full bg-accent" style={{ width: `${withPatient.length ? Math.round((done / withPatient.length) * 100) : 0}%` }} />
                </div>
              </div>
              <label className="mt-2 flex items-center gap-2 text-[12px] font-semibold text-primary">
                <input type="checkbox" checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} className="h-4 w-4" />
                Sirf baaki wale dikhao
              </label>
              <ul className="mt-2 space-y-1.5">
                {shown.map((r, i) => (
                  <li key={`${r.number}-${r.patient?.id ?? i}`} className={cn("rounded-xl border px-3 py-2.5 flex items-center justify-between gap-2", r.patient ? (r.docs > 0 ? "bg-success/10 border-success/40" : "bg-surface border-border") : "bg-destructive/10 border-destructive/40")}>
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-bold text-primary">{series}-{register}-{r.number}</div>
                      {r.patient ? (
                        <>
                          <div className="text-[12.5px] text-foreground truncate">{r.patient.name}{r.patient.mobile && <span className="text-muted-foreground"> · {r.patient.mobile}</span>}</div>
                          {r.patient.nowCard && <div className="text-[11px] font-bold text-accent-foreground">Ab naya card: {r.patient.nowCard} — photo usi patient me judegi</div>}
                        </>
                      ) : (
                        <div className="text-[12px] font-bold text-destructive">App me patient nahi — "Patient jodo" se banao</div>
                      )}
                      {r.patient && r.docs > 0 && (
                        <div className="text-[11px] font-bold text-success inline-flex items-center gap-1"><CheckCircle2 className="h-3 w-3" /> {r.docs} photo{r.docs === 1 ? "" : "s"} chadh chuki</div>
                      )}
                    </div>
                    {!r.patient && (
                      <button onClick={() => setAddFor(r.number)} className="shrink-0 rounded-full border border-primary bg-background text-primary px-3 py-2 text-[12px] font-bold inline-flex items-center gap-1">
                        <UserPlus className="h-3.5 w-3.5" /> Patient jodo
                      </button>
                    )}
                    {r.patient && (
                      <button onClick={() => setUploadFor(r)} className="shrink-0 rounded-full bg-accent text-accent-foreground px-3.5 py-2 text-[12px] font-bold inline-flex items-center gap-1">
                        <Camera className="h-3.5 w-3.5" /> {r.docs > 0 ? "Aur photo" : "Photo lo"}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {!register && (
        <p className="mt-3 text-[12px] text-muted-foreground">
          Register uthao, upar series aur register number daalo, phir har patient ke aage "Photo lo" dabao. Camera seedha khulega: ek-ek paper ki photo lete jao, aakhir me tareekh aur type chun ke Upload. Photos phone ki gallery me save nahi hoti.
        </p>
      )}

      {addFor && (
        <AddPatientModal
          card={{ series, register, number: addFor }}
          onClose={() => setAddFor(null)}
          onCreated={(id, name) => {
            const num = addFor;
            setAddFor(null);
            qc.invalidateQueries({ queryKey: ["register-upload", series, register] });
            // straight to the camera for the new patient's papers
            setUploadFor({ number: num, patient: { id, name }, docs: 0, lastDocAt: null });
          }}
        />
      )}

      {uploadFor?.patient && (
        <UploadDocumentModal
          patientId={uploadFor.patient.id}
          heading={`${series}-${register}-${uploadFor.number} · ${uploadFor.patient.name}`}
          initialType="New Case Notes"
          cameraOnly
          onClose={() => setUploadFor(null)}
          onUploaded={() => qc.invalidateQueries({ queryKey: ["register-upload", series, register] })}
        />
      )}
    </RoleShell>
  );
}

// Owner only: who can open this screen, switch people on/off, close it for everyone.
function OwnerAccessPanel() {
  const qc = useQueryClient();
  const settingsQ = useQuery({ queryKey: ["settings"], queryFn: fetchSettings });
  const staffQ = useQuery({ queryKey: ["staff"], queryFn: fetchStaff });
  const [busy, setBusy] = useState<string | null>(null);
  const settings = (settingsQ.data ?? []) as any[];
  const staff = ((staffQ.data ?? []) as any[]).filter((u) => ["RECP1", "RECP2", "CASE_DR"].includes(u.role) && u.is_active !== false);
  const val = (k: string) => {
    const row = settings.find((r) => r.key === k);
    return row ? row.value === "true" || row.value === true : undefined;
  };
  const hasAccess = (u: any) => val(userPermKey(u.id, "registerUpload")) ?? val(rolePermKey(u.role, "registerUpload")) !== false;
  const withAccess = staff.filter(hasAccess);

  const toggle = async (u: any) => {
    const k = userPermKey(u.id, "registerUpload");
    setBusy(u.id);
    try {
      await upsertSetting(k, String(!hasAccess(u)));
      qc.invalidateQueries({ queryKey: ["settings"] });
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    }
    setBusy(null);
  };

  const closeAll = async () => {
    if (!window.confirm("Register Upload sabke liye band kar dein? Kisi staff ko ye screen nahi dikhegi.")) return;
    setBusy("ALL");
    try {
      for (const r of ["RECP1", "RECP2", "CASE_DR"]) await upsertSetting(rolePermKey(r, "registerUpload"), "false");
      for (const u of staff) if (val(userPermKey(u.id, "registerUpload")) !== undefined) await deleteSetting(userPermKey(u.id, "registerUpload"));
      qc.invalidateQueries({ queryKey: ["settings"] });
      toast.success("Sabke liye band ho gaya");
    } catch (e: any) {
      toast.error(e?.message ?? "Band nahi hua");
    }
    setBusy(null);
  };

  return (
    <div className="mb-3 rounded-2xl border border-accent/50 bg-accent/10 p-3.5">
      <div className="text-[12.5px] font-bold text-primary">Kisko access hai (sirf aapko dikhta hai)</div>
      <div className="mt-0.5 text-[11.5px] text-muted-foreground">{withAccess.length ? `${withAccess.length} log abhi upload kar sakte hain.` : "Abhi kisi staff ko access nahi hai."} Naya helper jodna ho to Staff page pe Reception (RECP2) ya Case-DR role me banao, phir yahan ON karo.</div>
      <ul className="mt-2 space-y-1">
        {staff.map((u) => {
          const on = hasAccess(u);
          return (
            <li key={u.id} className="flex items-center justify-between gap-2 rounded-xl bg-background border border-border px-3 py-1.5">
              <span className="text-[12.5px] text-foreground truncate">{u.name} <span className="text-muted-foreground">({u.role})</span></span>
              <button disabled={busy !== null} onClick={() => toggle(u)} className={cn("rounded-full px-3 py-1 text-[11.5px] font-bold disabled:opacity-50", on ? "bg-success text-success-foreground" : "bg-muted text-muted-foreground")}>{on ? "ON" : "OFF"}</button>
            </li>
          );
        })}
      </ul>
      <button disabled={busy !== null || withAccess.length === 0} onClick={closeAll} className="mt-2 w-full rounded-full bg-destructive text-destructive-foreground py-2 text-[12.5px] font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-50">
        <ShieldOff className="h-4 w-4" /> Sabke liye band karo
      </button>
    </div>
  );
}

// "Patient jodo" for a register number that has no patient in the app.
function AddPatientModal({ card, onClose, onCreated }: { card: { series: string; register: string; number: string }; onClose: () => void; onCreated: (id: string, name: string) => void }) {
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [gender, setGender] = useState<"Male" | "Female" | null>(null);
  const [saving, setSaving] = useState(false);
  const label = `${card.series}-${card.register}-${card.number}`;
  const save = async () => {
    setSaving(true);
    const res = await createPatientFromRegister({ series: card.series, register: card.register, number: card.number, name, mobile, gender });
    setSaving(false);
    if (!res.success || !res.patientId) return toast.error(res.error ?? "Save nahi hua");
    toast.success(`${label} pe ${name.trim()} jud gaye — ab paper ki photo lo`);
    onCreated(res.patientId, name.trim());
  };
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end justify-center" onClick={onClose}>
      <div className="w-full max-w-[430px] bg-background rounded-t-3xl p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-extrabold text-primary text-lg">Patient jodo · {label}</h2>
          <button onClick={onClose} aria-label="Band karo" className="h-8 w-8 grid place-items-center rounded-full bg-muted"><X className="h-4 w-4" /></button>
        </div>
        <p className="text-[12px] text-muted-foreground mb-3">Paper pe jo naam aur mobile likha hai wahi daalo. Visit nahi banegi — sirf purani file ke liye patient banega.</p>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Poora naam (zaroori)" className="w-full rounded-xl border border-border bg-surface px-3 py-2.5 text-sm" />
        <input value={mobile} onChange={(e) => setMobile(e.target.value)} inputMode="numeric" placeholder="Mobile (10 ank)" className="mt-2 w-full rounded-xl border border-border bg-surface px-3 py-2.5 text-sm" />
        <div className="mt-2 flex gap-1.5">
          {(["Male", "Female"] as const).map((g) => (
            <button key={g} type="button" onClick={() => setGender(g)} className={cn("flex-1 rounded-full border px-3 py-2 text-[12.5px] font-bold", gender === g ? "bg-primary text-primary-foreground border-primary" : "bg-surface border-border text-foreground")}>{g === "Male" ? "Purush" : "Mahila"}</button>
          ))}
        </div>
        <button onClick={save} disabled={saving || !name.trim()} className="mt-3 w-full rounded-full bg-accent text-accent-foreground font-bold py-3 text-sm disabled:opacity-50">
          {saving ? "Save ho raha hai…" : "Patient banao aur photo lo"}
        </button>
      </div>
    </div>
  );
}
