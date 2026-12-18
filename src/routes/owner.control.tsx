import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Activity, X, ChevronDown, ChevronUp } from "lucide-react";
import { RoleShell } from "@/components/yhc/RoleShell";
import { AuthGate, LoadingBlock, ErrorBlock } from "@/components/yhc/AuthGate";
import { fetchSettings, upsertSetting, deleteSetting, fetchStaff, fetchFeeMaster, saveFeeMaster, FEE_LABELS, DEFAULT_FEE_MASTER, type FeeMaster, fetchFeeRules, saveFeeRules, DEFAULT_FEE_RULES, type FeeRule, type FeeRuleAppliesTo, fetchNextVisitOptions, saveNextVisitOptions, DEFAULT_NEXT_VISIT_OPTIONS, type NextVisitOption, fetchSlxInstructions, saveSlxInstructions, DEFAULT_SLX_INSTRUCTIONS, fetchReferenceRubrics, saveReferenceRubrics, DEFAULT_REFERENCE_RUBRICS, type ReferenceRubric, fetchLeadSources, addLeadSource, setLeadSourceActive, fetchOnlineFollowupPricing, saveOnlineFollowupPricing, DEFAULT_ONLINE_FOLLOWUP_PRICING, type OnlineFollowupPricing, fetchQuickFillAmounts, saveQuickFillAmounts, DEFAULT_QUICK_FILL_AMOUNTS, type QuickFillAmount, fetchLeadWhatsAppTemplates, saveLeadWhatsAppTemplates, DISEASE_CATEGORIES, DISEASE_CATEGORY_LABELS, DEFAULT_LEAD_WHATSAPP_DISCLOSURE, type LeadWhatsAppTemplates, type DiseaseCategory, fetchFollowupWhatsAppTemplates, saveFollowupWhatsAppTemplates, fetchLeadFlowConfig, saveLeadFlowAssets, uploadPublicMedia, type LeadFlowAssets } from "@/lib/db";
import type { BackupDoctorConfig } from "@/lib/auth";
import { RECEPTION_SCREENS, RECEPTION_FEATURES, CASE_DR_SCREENS, DOCTOR_SCREENS, PHARMACY_SCREENS } from "@/lib/auth";
import { OWNER_NAV } from "./owner.index";
import { userPermKey, rolePermKey } from "@/lib/staffPermissions";
import { cn } from "@/lib/utils";


export const Route = createFileRoute("/owner/control")({
  head: () => ({ meta: [{ title: "Control Centre — Owner" }, { name: "robots", content: "noindex" }] }),
  component: () => (
    <AuthGate allow={["OWNER"]}>
      <ControlPage />
    </AuthGate>
  ),
});

function BackupDoctorModal({ onClose }: { onClose: () => void }) {
  const { data: staff } = useQuery({ queryKey: ["owner-staff"], queryFn: fetchStaff });
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: fetchSettings });
  const existing: BackupDoctorConfig | null = (() => {
    const row = (settings ?? []).find((r: any) => r.key === "backup_doctor_config");
    try {
      return row?.value ? JSON.parse(row.value) : null;
    } catch {
      return null;
    }
  })();

  const eligibleStaff = ((staff ?? []) as any[]).filter((s) => s.role !== "OWNER" && s.role !== "DOCTOR");
  const [userId, setUserId] = useState(existing?.userId ?? "");
  const [start, setStart] = useState(existing?.start?.slice(0, 16) ?? "");
  const [end, setEnd] = useState(existing?.end?.slice(0, 16) ?? "");
  const [saving, setSaving] = useState(false);
  const qc = useQueryClient();

  const save = async (enabled: boolean) => {
    if (enabled && (!userId || !start || !end)) {
      toast.error("Staff, start aur end time zaroori hai");
      return;
    }
    setSaving(true);
    const cfg: BackupDoctorConfig = {
      userId,
      start: start ? new Date(start).toISOString() : "",
      end: end ? new Date(end).toISOString() : "",
      enabled,
    };
    try {
      await upsertSetting("backup_doctor_config", JSON.stringify(cfg));
      qc.invalidateQueries({ queryKey: ["settings"] });
      toast.success(enabled ? "Backup doctor access ON kar diya" : "Backup doctor access OFF kar diya");
      if (!enabled) onClose();
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end justify-center">
      <div className="w-full max-w-[430px] bg-background rounded-t-3xl p-5 max-h-[85vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-1">
          <h2 className="font-extrabold text-primary text-lg">Backup Doctor Access</h2>
          <button onClick={onClose} aria-label="Band karo" className="h-8 w-8 grid place-items-center rounded-full bg-muted"><X className="h-4 w-4" /></button>
        </div>
        <p className="text-[12px] text-muted-foreground mb-3">
          Chuni hui staff ko sirf is time-window ke andar hi temporary Doctor-app access milega, uske baad khud-ba-khud hat jaayega.
        </p>
        <div className="flex flex-col gap-3">
          <div>
            <label className="text-[11px] font-bold text-muted-foreground uppercase">Staff member</label>
            <select
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              className="w-full mt-1 rounded-xl border border-border bg-surface px-3 py-2.5 text-sm"
            >
              <option value="">— Select —</option>
              {eligibleStaff.map((s: any) => (
                <option key={s.id} value={s.id}>{s.name} ({s.role})</option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[11px] font-bold text-muted-foreground uppercase">Start</label>
            <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} className="w-full mt-1 rounded-xl border border-border bg-surface px-3 py-2.5 text-sm" />
          </div>
          <div>
            <label className="text-[11px] font-bold text-muted-foreground uppercase">End</label>
            <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} className="w-full mt-1 rounded-xl border border-border bg-surface px-3 py-2.5 text-sm" />
          </div>
          {existing?.enabled && (
            <button onClick={() => save(false)} disabled={saving} className="w-full rounded-full bg-destructive text-destructive-foreground font-bold py-3 text-sm disabled:opacity-50">
              Turn OFF now
            </button>
          )}
          <button onClick={() => save(true)} disabled={saving} className="w-full rounded-full bg-accent text-accent-foreground font-bold py-3 text-sm disabled:opacity-50">
            {saving ? "Saving…" : existing?.enabled ? "Update window" : "Activate for this window"}
          </button>
        </div>
      </div>
    </div>
  );
}


// Per-staff screen permissions (18 Dec 2026, Dr. Yadav: "har staff alag
// screen permission"). Pick one person; each screen their role can open
// has three choices: follow the role switch, force ON, or force OFF for
// just this person. Stored as user_perm:<userId>:<screen>.
const SCREENS_BY_ROLE: Record<string, { key: string; label: string }[]> = {
  RECP1: [...RECEPTION_SCREENS, ...RECEPTION_FEATURES],
  RECP2: [...RECEPTION_SCREENS, ...RECEPTION_FEATURES],
  CALLING: RECEPTION_SCREENS.filter((s) => ["register", "leads", "followup"].includes(s.key)),
  CASE_DR: CASE_DR_SCREENS,
  DOCTOR: DOCTOR_SCREENS,
  PHARMA: PHARMACY_SCREENS,
};

function StaffPermissionsPanel({ settings }: { settings: any[] }) {
  const qc = useQueryClient();
  const staffQ = useQuery({ queryKey: ["staff"], queryFn: fetchStaff });
  const staff = ((staffQ.data ?? []) as any[]).filter((u) => u.role !== "OWNER" && u.is_active !== false && SCREENS_BY_ROLE[u.role]);
  const [userId, setUserId] = useState<string>("");
  const [pending, setPending] = useState<string | null>(null);
  const person = staff.find((u) => u.id === userId);
  const screens = person ? SCREENS_BY_ROLE[person.role] : [];

  const valueOf = (key: string): boolean | undefined => {
    const row = settings.find((r: any) => r.key === key);
    return row ? row.value === "true" || row.value === true : undefined;
  };

  const setChoice = async (screenKey: string, choice: "ROLE" | "ON" | "OFF") => {
    if (!person) return;
    const k = userPermKey(person.id, screenKey);
    setPending(k);
    try {
      if (choice === "ROLE") await deleteSetting(k);
      else await upsertSetting(k, String(choice === "ON"));
      qc.invalidateQueries({ queryKey: ["settings"] });
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    }
    setPending(null);
  };

  const overrides = person ? screens.filter((s) => valueOf(userPermKey(person.id, s.key)) !== undefined).length : 0;

  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
        Har staff ki alag permission — ek insaan ke liye ON/OFF
      </div>
      <div className="rounded-2xl bg-surface border border-border p-3">
        <select
          value={userId}
          onChange={(e) => setUserId(e.target.value)}
          className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
        >
          <option value="">— staff chuno —</option>
          {staff.map((u) => (
            <option key={u.id} value={u.id}>{u.name} ({u.role})</option>
          ))}
        </select>
        {person && (
          <div className="mt-3">
            <div className="text-[11.5px] text-muted-foreground mb-2">
              {person.name} ke liye {overrides ? `${overrides} screen alag set hai` : "sab kuch role (" + person.role + ") jaisa hai"}.
            </div>
            <ul className="divide-y divide-border">
              {screens.map((s) => {
                const own = valueOf(userPermKey(person.id, s.key));
                const roleOn = valueOf(rolePermKey(person.role, s.key)) !== false;
                const effective = own ?? roleOn;
                const k = userPermKey(person.id, s.key);
                const choice = own === undefined ? "ROLE" : own ? "ON" : "OFF";
                return (
                  <li key={s.key} className="py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[13px] text-primary truncate">{s.label}</div>
                      <div className={cn("text-[11px] font-bold", effective ? "text-success" : "text-destructive")}>
                        Abhi: {effective ? "ON" : "OFF"}{own === undefined ? ` (role jaisa)` : " (sirf inke liye)"}
                      </div>
                    </div>
                    <div className={cn("flex shrink-0 rounded-full border border-border overflow-hidden text-[11px] font-bold", pending === k && "opacity-50")}>
                      {(["ROLE", "ON", "OFF"] as const).map((c) => (
                        <button
                          key={c}
                          disabled={pending === k}
                          onClick={() => setChoice(s.key, c)}
                          className={cn(
                            "px-2.5 py-1.5",
                            choice === c
                              ? c === "OFF" ? "bg-destructive text-destructive-foreground" : c === "ON" ? "bg-success text-success-foreground" : "bg-primary text-primary-foreground"
                              : "bg-background text-foreground",
                          )}
                        >
                          {c === "ROLE" ? `Role (${roleOn ? "ON" : "OFF"})` : c}
                        </button>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground mt-2">
        "Role" = us role ki setting (neeche wali table) maani jayegi. ON/OFF = sirf is insaan ke liye, role ki setting se upar. Badlav staff ke phone pe 5 minute ke andar (ya app refresh karte hi) lag jata hai. Jo screen role ko milti hi nahi (jaise Pharmacy ko Payment), wo yahan se nahi di ja sakti.
      </p>
    </div>
  );
}

function ReceptionPermissionsGrid({
  settings,
  items,
  roles,
  title,
  helpText,
}: {
  settings: any[];
  items: { key: string; label: string }[];
  // 04 Aug 2026: was hardcoded to exactly RECP1/RECP2 (both the type and
  // the render below) — generalized so this one grid component can serve
  // Reception, Case-DR, Doctor, and Pharmacy without duplicating it four
  // times. The underlying recp_perm:<role>:<key> storage was already
  // role-agnostic; only this component's UI wasn't.
  roles: readonly string[];
  title: string;
  helpText: string;
}) {
  const qc = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);

  const isOn = (role: string, key: string) => {
    const row = settings.find((r: any) => r.key === `recp_perm:${role}:${key}`);
    return row ? (row.value === "true" || row.value === true) : true; // default ON
  };

  const toggle = async (role: string, key: string) => {
    const k = `recp_perm:${role}:${key}`;
    const next = !isOn(role, key);
    setPending(k);
    try {
      await upsertSetting(k, String(next));
      qc.invalidateQueries({ queryKey: ["settings"] });
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    }
    setPending(null);
  };

  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
        {title}
      </div>
      <div className="rounded-2xl bg-surface border border-border overflow-hidden">
        <div
          className="grid bg-primary text-primary-foreground text-[11px] font-bold px-3 py-2"
          style={{ gridTemplateColumns: `1fr repeat(${roles.length}, auto)` }}
        >
          <span>Screen</span>
          {roles.map((role) => (
            <span key={role} className="w-12 text-center">{role}</span>
          ))}
        </div>
        {items.map((s, i) => (
          <div
            key={s.key}
            className={cn(
              "grid items-center px-3 py-2.5",
              i < items.length - 1 && "border-b border-border",
            )}
            style={{ gridTemplateColumns: `1fr repeat(${roles.length}, auto)` }}
          >
            <span className="text-[13px] text-primary truncate pr-2">{s.label}</span>
            {roles.map((role) => {
              const on = isOn(role, s.key);
              const k = `recp_perm:${role}:${s.key}`;
              return (
                <button
                  key={role}
                  onClick={() => toggle(role, s.key)}
                  disabled={pending === k}
                  className={cn(
                    "w-12 flex justify-center",
                  )}
                >
                  <span
                    className={cn(
                      "relative h-5 w-9 rounded-full transition inline-block",
                      on ? "bg-success" : "bg-border",
                      pending === k && "opacity-50",
                    )}
                  >
                    <span
                      className={cn(
                        "absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all",
                        on ? "left-[18px]" : "left-0.5",
                      )}
                    />
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground mt-2">
        {helpText}
      </p>
    </div>
  );
}

function JustDialToggle({ settings }: { settings: any[] }) {
  const qc = useQueryClient();
  const [pending, setPending] = useState(false);
  const row = settings.find((r: any) => r.key === "justdial_webhook_enabled");
  const on = row ? row.value === "true" : true; // default ON once deployed

  const toggle = async () => {
    setPending(true);
    try {
      await upsertSetting("justdial_webhook_enabled", String(!on));
      qc.invalidateQueries({ queryKey: ["settings"] });
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    }
    setPending(false);
  };

  return (
    <div className="rounded-2xl bg-surface border border-border p-3.5 flex items-center justify-between">
      <div>
        <div className="text-sm font-semibold text-primary">JustDial Auto-Lead + Welcome Message</div>
        <div className="text-[11px] text-muted-foreground">Naya JustDial lead aate hi automatic WhatsApp jaye</div>
      </div>
      <button onClick={toggle} disabled={pending} className={cn(pending && "opacity-50")}>
        <span className={cn("relative h-5 w-9 rounded-full transition inline-block", on ? "bg-success" : "bg-border")}>
          <span className={cn("absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all", on ? "left-[18px]" : "left-0.5")} />
        </span>
      </button>
    </div>
  );
}

// Fixed Supabase project ref — same one every Edge Function URL in this
// project uses (see src/lib/supabase.ts). Webhook URLs never change, so
// they can be shown as plain text here instead of fetched from anywhere.
const SUPABASE_FN_BASE = "https://swekxnhvecrcpiuteqmj.supabase.co/functions/v1";

// 06 Aug 2026 — "backend pe kuch na touch karna pade" (Dr. Yadav). These
// two webhooks are generic/reusable: once each is connected ONE TIME
// (website form tool ↔ external-lead-webhook, Meta App ↔
// meta-leadgen-webhook), every future new form/campaign flows through
// automatically — nothing here needs to change again. This panel exists
// so Owner can see the URL to paste, and flip a source off without asking
// for a code change.
function LeadSourceToggle({ settings, settingKey, title, help }: { settings: any[]; settingKey: string; title: string; help: string }) {
  const qc = useQueryClient();
  const [pending, setPending] = useState(false);
  const row = settings.find((r: any) => r.key === settingKey);
  const on = row ? row.value === "true" : true;

  const toggle = async () => {
    setPending(true);
    try {
      await upsertSetting(settingKey, String(!on));
      qc.invalidateQueries({ queryKey: ["settings"] });
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    }
    setPending(false);
  };

  return (
    <div className="flex items-center justify-between">
      <div>
        <div className="text-sm font-semibold text-primary">{title}</div>
        <div className="text-[11px] text-muted-foreground">{help}</div>
      </div>
      <button onClick={toggle} disabled={pending} className={cn(pending && "opacity-50")}>
        <span className={cn("relative h-5 w-9 rounded-full transition inline-block", on ? "bg-success" : "bg-border")}>
          <span className={cn("absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all", on ? "left-[18px]" : "left-0.5")} />
        </span>
      </button>
    </div>
  );
}

function CopyableUrl({ label, url }: { label: string; url: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Copy ho gaya");
    } catch {
      toast.error("Copy nahi hua — manually select karke copy karo");
    }
  };
  return (
    <div className="mt-2">
      <div className="text-[10px] font-bold text-muted-foreground uppercase">{label}</div>
      <button onClick={copy} className="mt-1 w-full text-left rounded-lg bg-muted/50 border border-border px-2.5 py-2 text-[11px] font-mono break-all">
        {url}
      </button>
    </div>
  );
}

function ManageLeadSources() {
  const qc = useQueryClient();
  const { data: sources, isLoading } = useQuery({ queryKey: ["lead-sources"], queryFn: fetchLeadSources });
  const [newLabel, setNewLabel] = useState("");
  const [adding, setAdding] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const add = async () => {
    if (!newLabel.trim()) return;
    setAdding(true);
    const res = await addLeadSource(newLabel);
    setAdding(false);
    if (!res.success) { toast.error(res.error ?? "Add nahi hua"); return; }
    toast.success(`"${newLabel}" add ho gaya — abhi se Lead CRM mein use ho sakta hai`);
    setNewLabel("");
    qc.invalidateQueries({ queryKey: ["lead-sources"] });
  };

  const toggle = async (code: string, active: boolean) => {
    const res = await setLeadSourceActive(code, !active);
    if (!res.success) { toast.error(res.error ?? "Update nahi hua"); return; }
    qc.invalidateQueries({ queryKey: ["lead-sources"] });
  };

  return (
    <div className="mt-3.5 pt-3.5 border-t border-border">
      <div className="text-sm font-bold text-primary mb-1">Lead Sources — Add More</div>
      <div className="text-[11px] text-muted-foreground mb-2">
        Naya source (IndiaMART, Sulekha, koi naya ad platform, wagera) yahan se add karo —
        turant Add Lead form mein aur website-webhook dono jagah use ho sakega, koi code change nahi chahiye.
      </div>
      <div className="flex gap-2">
        <input
          value={newLabel}
          onChange={(e) => setNewLabel(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          placeholder="e.g. IndiaMART"
          className="flex-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm"
        />
        <button
          onClick={add}
          disabled={adding || !newLabel.trim()}
          className="rounded-lg bg-primary text-primary-foreground px-4 py-2 text-xs font-bold disabled:opacity-50"
        >
          {adding ? "…" : "Add"}
        </button>
      </div>

      {!isLoading && sources && sources.length > 0 && (
        <>
          <button onClick={() => setShowAll((v) => !v)} className="mt-2 text-[11px] font-semibold text-primary underline">
            {showAll ? "Sources chhupao" : `Sab ${sources.length} sources dekho`}
          </button>
          {showAll && (
            <div className="mt-2 space-y-1">
              {sources.map((s) => (
                <div key={s.code} className="flex items-center justify-between rounded-lg bg-muted/40 px-2.5 py-1.5">
                  <span className={cn("text-xs", !s.active && "text-muted-foreground line-through")}>{s.label}</span>
                  <button onClick={() => toggle(s.code, s.active)}>
                    <span className={cn("relative h-4 w-7 rounded-full transition inline-block", s.active ? "bg-success" : "bg-border")}>
                      <span className={cn("absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all", s.active ? "left-[14px]" : "left-0.5")} />
                    </span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function LeadSourcesPanel({ settings }: { settings: any[] }) {
  const [showMetaDetail, setShowMetaDetail] = useState(false);
  return (
    <div className="rounded-2xl bg-surface border border-border p-3.5">
      <div className="text-sm font-bold text-primary mb-1">Lead Sources — Website / FB / Instagram</div>
      <div className="text-[11px] text-muted-foreground mb-3">
        Ek baar connect karne ke baad, naye form/campaign ke liye kabhi bhi code change nahi chahiye.
      </div>

      <LeadSourceToggle
        settings={settings}
        settingKey="external_lead_webhook_enabled"
        title="Website / Google Form Auto-Lead"
        help="Kisi bhi website form ya Google Form ko is ek URL se jodo"
      />
      <CopyableUrl label="Webhook URL" url={`${SUPABASE_FN_BASE}/external-lead-webhook`} />
      <p className="text-[10px] text-muted-foreground mt-1.5">
        Website ka form (ya Google Form → Apps Script trigger) is URL pe POST kare:
        {" "}<code className="text-[10px]">{"{ source, name, mobile }"}</code> + header{" "}
        <code className="text-[10px]">x-lead-secret</code>. Secret ek baar Supabase Dashboard mein set hota hai
        (jaise AiSensy key) — uske baad koi bhi naya form isi URL+secret se turant kaam karega.
      </p>

      <div className="h-px bg-border my-3.5" />

      <LeadSourceToggle
        settings={settings}
        settingKey="meta_leadgen_enabled"
        title="Facebook / Instagram Lead Ads Auto-Capture"
        help="Meta ke native 'Instant Form' ads se seedha lead aaye"
      />
      <CopyableUrl label="Webhook URL" url={`${SUPABASE_FN_BASE}/meta-leadgen-webhook`} />
      <button
        onClick={() => setShowMetaDetail((v) => !v)}
        className="mt-1.5 text-[11px] font-semibold text-primary underline"
      >
        {showMetaDetail ? "Setup steps chhupao" : "One-time setup kaise karein?"}
      </button>
      {showMetaDetail && (
        <ol className="mt-2 text-[11px] text-foreground/80 space-y-1.5 list-decimal list-inside">
          <li>Meta for Developers pe apna Facebook Page se linked App banao (ek baar).</li>
          <li>App → Webhooks → "leadgen" field subscribe karo, upar wala URL paste karo.</li>
          <li>Verify token — koi bhi string choose karo, App mein bhi wahi daalo (Supabase secret <code className="text-[10px]">META_VERIFY_TOKEN</code>).</li>
          <li>App Secret (App → Settings → Basic) ko Supabase secret <code className="text-[10px]">META_APP_SECRET</code> mein daalo.</li>
          <li>Page Access Token (Graph API Explorer se, leads_retrieval permission ke saath) ko <code className="text-[10px]">META_PAGE_ACCESS_TOKEN</code> mein daalo.</li>
          <li>Ye 4 secrets Supabase Dashboard → Edge Functions → Secrets mein ek baar set karne hain — uske baad koi bhi naya ad campaign is Page pe automatically capture hoga, kabhi dobara touch nahi karna.</li>
        </ol>
      )}

      <ManageLeadSources />
    </div>
  );
}


// The 14 clinic-ops / feature-module / privacy / payment toggles that used
// to live here were removed: they wrote to `settings` but no code path
// anywhere in the app ever read those keys, so flipping them did nothing.
// On checking, most of them actually correspond to real features that DO
// exist and work — they just live on their own dedicated screen rather
// than being gated by a Control Centre switch (Lead CRM, Follow-up CRM,
// WhatsApp, Delivery/Courier, Hidden Identity, Case-DR Junior/Senior
// access, Partial payment, Advance payment). "Other Modules" below links
// to those directly. Only 3 of the original 14 are genuinely not built
// yet (Online Booking, Home Visits, Marketing/GIOS) — those are listed
// under "Planned", clearly separate from working links, no toggle switch.

const ONLINE_FOLLOWUP_TIER_LABELS: Record<keyof OnlineFollowupPricing, string> = {
  selfPickup: "Khud/Kisi Ko Bhej Ke Collect",
  jaipurCourier: "Jaipur Courier",
  courier: "Rest of India Courier",
};

// TASK 4 — Fee Master. Reception's Payment screen prefills from these, so
// a fee change is one edit here instead of retraining staff.
//
// Online Follow-up tiers added (25 Sep 2026, Part E of Dr. Yadav's
// Reception-flow rebuild) directly into this same card rather than a
// separate settings screen — "agle saal fees badhana ghatana" should
// always mean one coherent place to look, not pricing scattered across
// multiple cards. These 3 feed the Call Desk's Online Follow-up Request
// amount prefill (upto 2 months' medicine, flat per tier — not per-day).
function FeeMasterCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["fee-master"], queryFn: fetchFeeMaster });
  const fees = data ?? DEFAULT_FEE_MASTER;
  const [draft, setDraft] = useState<FeeMaster | null>(null);
  const [saving, setSaving] = useState(false);
  const current = draft ?? fees;

  const { data: ofPricingData } = useQuery({ queryKey: ["online-followup-pricing"], queryFn: fetchOnlineFollowupPricing });
  const ofPricing = ofPricingData ?? DEFAULT_ONLINE_FOLLOWUP_PRICING;
  const [ofDraft, setOfDraft] = useState<OnlineFollowupPricing | null>(null);
  const [ofSaving, setOfSaving] = useState(false);
  const ofCurrent = ofDraft ?? ofPricing;

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await saveFeeMaster(draft);
      qc.invalidateQueries({ queryKey: ["fee-master"] });
      setDraft(null);
      toast.success("Fees update ho gayi");
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    }
    setSaving(false);
  };

  const saveOf = async () => {
    if (!ofDraft) return;
    setOfSaving(true);
    try {
      await saveOnlineFollowupPricing(ofDraft);
      qc.invalidateQueries({ queryKey: ["online-followup-pricing"] });
      setOfDraft(null);
      toast.success("Online Follow-up pricing update ho gayi");
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    }
    setOfSaving(false);
  };

  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
        Fee Master — Payment screen ka default amount
      </div>
      <div className="rounded-2xl bg-surface border border-border p-3.5 space-y-2.5">
        {(Object.keys(FEE_LABELS) as (keyof FeeMaster)[]).map((k) => (
          <div key={k} className="flex items-center justify-between gap-3">
            <span className="text-[13px] font-semibold text-primary">{FEE_LABELS[k]}</span>
            <div className="flex items-center gap-1">
              <span className="text-sm text-muted-foreground">₹</span>
              <input
                inputMode="numeric"
                value={current[k] || ""}
                onChange={(e) =>
                  setDraft({ ...current, [k]: Number(e.target.value.replace(/\D/g, "")) || 0 })
                }
                className="w-24 rounded-lg border border-border bg-background px-2 py-1.5 text-sm text-right"
              />
            </div>
          </div>
        ))}
        {draft && (
          <button
            onClick={save}
            disabled={saving || Object.values(draft).some((v) => !v || v <= 0)}
            className="w-full rounded-full bg-accent text-accent-foreground font-bold py-2.5 text-sm disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save Fees"}
          </button>
        )}
        <p className="text-[11px] text-muted-foreground">
          Reception yahi amount prefill dekhegi — concession dena ho to wahi edit kar sakti hai.
        </p>

        <div className="pt-2.5 mt-1 border-t border-border space-y-2.5">
          <p className="text-[11px] font-bold text-primary">Online Follow-up (upto 2 mahine ki dawa)</p>
          {(Object.keys(ONLINE_FOLLOWUP_TIER_LABELS) as (keyof OnlineFollowupPricing)[]).map((k) => (
            <div key={k} className="flex items-center justify-between gap-3">
              <span className="text-[13px] font-semibold text-primary">{ONLINE_FOLLOWUP_TIER_LABELS[k]}</span>
              <div className="flex items-center gap-1">
                <span className="text-sm text-muted-foreground">₹</span>
                <input
                  inputMode="numeric"
                  value={ofCurrent[k] || ""}
                  onChange={(e) =>
                    setOfDraft({ ...ofCurrent, [k]: Number(e.target.value.replace(/\D/g, "")) || 0 })
                  }
                  className="w-24 rounded-lg border border-border bg-background px-2 py-1.5 text-sm text-right"
                />
              </div>
            </div>
          ))}
          {ofDraft && (
            <button
              onClick={saveOf}
              disabled={ofSaving || Object.values(ofDraft).some((v) => !v || v <= 0)}
              className="w-full rounded-full bg-accent text-accent-foreground font-bold py-2.5 text-sm disabled:opacity-50"
            >
              {ofSaving ? "Saving…" : "Save Online Follow-up Pricing"}
            </button>
          )}
          <p className="text-[11px] text-muted-foreground">
            Call Desk ki Online Follow-up Request yahi amount prefill karegi. Family courier combine hone par
            2nd request "Khud/Kisi Ko Bhej Ke Collect" wala rate leti hai (surcharge sirf ek baar lagta hai).
          </p>
        </div>
      </div>
    </div>
  );
}

// Request (03 Aug 2026): the 3 fixed amounts above weren't enough — the
// re-case surcharge was a hidden hard-coded ₹1000 with no screen to see
// or change it, and there was no way to add a genuinely new rule at all.
// This is a real list now: Owner can add a rule, pick who it applies to
// from a dropdown (so the Payment screen can still apply it
// automatically), and remove any rule including the seeded re-case one.
const APPLIES_TO_OPTIONS: { value: FeeRuleAppliesTo; label: string }[] = [
  { value: "NEW", label: "Sirf New Case" },
  { value: "FOLLOWUP", label: "Sirf Follow-up" },
  { value: "ONLINE", label: "Sirf Online" },
  { value: "ALL", label: "Sabhi visit types" },
];

function FeeRulesCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["fee-rules"], queryFn: fetchFeeRules });
  const saved = data ?? DEFAULT_FEE_RULES;
  const [draft, setDraft] = useState<FeeRule[] | null>(null);
  const [saving, setSaving] = useState(false);
  const rules = draft ?? saved;

  const update = (id: string, patch: Partial<FeeRule>) => {
    setDraft(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const addRule = () => {
    setDraft([
      ...rules,
      { id: crypto.randomUUID(), key: "CUSTOM", label: "", amount: 0, appliesTo: "ALL" },
    ]);
  };

  const removeRule = (id: string) => {
    setDraft(rules.filter((r) => r.id !== id));
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await saveFeeRules(draft);
      qc.invalidateQueries({ queryKey: ["fee-rules"] });
      setDraft(null);
      toast.success("Fee rules update ho gaye");
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    }
    setSaving(false);
  };

  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
        Extra Fee Rules — surcharge ya discount, koi bhi visit type pe
      </div>
      <div className="rounded-2xl bg-surface border border-border p-3.5 space-y-3">
        {rules.length === 0 && (
          <p className="text-[12px] text-muted-foreground">Koi extra rule nahi hai. Neeche se add karo.</p>
        )}
        {rules.map((r) => (
          <div key={r.id} className="rounded-xl bg-background border border-border p-2.5 space-y-2">
            <div className="flex items-center gap-2">
              <input
                placeholder="Rule ka naam (jaise: Re-case Surcharge)"
                value={r.label}
                onChange={(e) => update(r.id, { label: e.target.value })}
                className="flex-1 min-w-0 rounded-lg border border-border bg-surface px-2.5 py-2 text-[13px]"
              />
              <button
                type="button"
                onClick={() => removeRule(r.id)}
                className="shrink-0 h-8 w-8 grid place-items-center rounded-full bg-destructive/10 text-destructive"
                aria-label="Rule hatao"
                title="Rule hatao"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-2">
                <span className="text-sm text-muted-foreground">₹</span>
                <input
                  inputMode="numeric"
                  placeholder="1000 ya -500 (discount)"
                  value={r.amount || ""}
                  onChange={(e) => {
                    const raw = e.target.value.replace(/[^\d-]/g, "");
                    update(r.id, { amount: Number(raw) || 0 });
                  }}
                  className="w-full bg-transparent text-[13px] text-right outline-none"
                />
              </div>
              <select
                value={r.appliesTo}
                onChange={(e) => update(r.id, { appliesTo: e.target.value as FeeRuleAppliesTo })}
                className="rounded-lg border border-border bg-surface px-2.5 py-2 text-[13px]"
              >
                {APPLIES_TO_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
            {r.key === "RECASE" && (
              <p className="text-[10px] text-muted-foreground">
                Ye rule sirf tabhi lagega jab patient 1 saal se follow-up ke liye nahi aaya (automatic check, extra setting nahi chahiye).
              </p>
            )}
          </div>
        ))}
        <button
          type="button"
          onClick={addRule}
          className="w-full rounded-full border-2 border-dashed border-accent text-accent-foreground font-semibold py-2 text-[13px]"
        >
          + Naya rule add karo
        </button>
        {draft && (
          <button
            onClick={save}
            disabled={saving || rules.some((r) => !r.label.trim())}
            className="w-full rounded-full bg-accent text-accent-foreground font-bold py-2.5 text-sm disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save Fee Rules"}
          </button>
        )}
        <p className="text-[11px] text-muted-foreground">
          Amount negative bhi ho sakta hai (discount). "Applies to" dropdown decide karta hai kaunse visit type pe Payment screen mein ye khud-ba-khud jud jaayega.
        </p>
      </div>
    </div>
  );
}

// ---------- Next Visit Options (Rx improvements item F, 03 Aug 2026) ----------
// Was 3 hardcoded quick-buttons (30/60/90 days) baked into the Rx screen —
// same add/remove pattern as Extra Fee Rules above.
function NextVisitOptionsCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["next-visit-options"], queryFn: fetchNextVisitOptions });
  const saved = data ?? DEFAULT_NEXT_VISIT_OPTIONS;
  const [draft, setDraft] = useState<NextVisitOption[] | null>(null);
  const [saving, setSaving] = useState(false);
  const options = draft ?? saved;

  const update = (id: string, patch: Partial<NextVisitOption>) => {
    setDraft(options.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  };

  const addOption = () => {
    setDraft([...options, { id: crypto.randomUUID(), label: "", days: 30 }]);
  };

  const removeOption = (id: string) => {
    setDraft(options.filter((o) => o.id !== id));
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await saveNextVisitOptions(draft);
      qc.invalidateQueries({ queryKey: ["next-visit-options"] });
      setDraft(null);
      toast.success("Next visit options update ho gaye");
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    }
    setSaving(false);
  };

  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
        Next Visit Options — Rx screen ke quick-buttons
      </div>
      <div className="rounded-2xl bg-surface border border-border p-3.5 space-y-3">
        {options.length === 0 && (
          <p className="text-[12px] text-muted-foreground">Koi option nahi hai. Neeche se add karo.</p>
        )}
        {options.map((o) => (
          <div key={o.id} className="flex items-center gap-2">
            <input
              placeholder="Label (jaise: 1 Month)"
              value={o.label}
              onChange={(e) => update(o.id, { label: e.target.value })}
              className="flex-1 min-w-0 rounded-lg border border-border bg-background px-2.5 py-2 text-[13px]"
            />
            <input
              inputMode="numeric"
              placeholder="Din"
              value={o.days || ""}
              onChange={(e) => update(o.id, { days: Number(e.target.value.replace(/\D/g, "")) || 0 })}
              className="w-16 rounded-lg border border-border bg-background px-2 py-2 text-[13px] text-right"
            />
            <span className="text-[11px] text-muted-foreground shrink-0">din</span>
            <button
              type="button"
              onClick={() => removeOption(o.id)}
              className="shrink-0 h-8 w-8 grid place-items-center rounded-full bg-destructive/10 text-destructive"
              aria-label="Option hatao"
              title="Option hatao"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={addOption}
          className="w-full rounded-full border-2 border-dashed border-accent text-accent-foreground font-semibold py-2 text-[13px]"
        >
          + Naya option add karo
        </button>
        {draft && (
          <button
            onClick={save}
            disabled={saving || options.some((o) => !o.label.trim() || o.days <= 0)}
            className="w-full rounded-full bg-accent text-accent-foreground font-bold py-2.5 text-sm disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save Options"}
          </button>
        )}
        <p className="text-[11px] text-muted-foreground">
          Ye buttons Rx screen pe "Next visit" ke neeche dikhte hain — doctor tap karke seedha date set kar sakta hai.
        </p>
      </div>
    </div>
  );
}

// Quick Fill amounts (25 Sep 2026) — was hardcoded [200,300,500,700] on
// the Payment screen; Dr. Yadav wanted these add/edit-able like every
// other owner-configurable list.
function QuickFillAmountsCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["quick-fill-amounts"], queryFn: fetchQuickFillAmounts });
  const saved = data ?? DEFAULT_QUICK_FILL_AMOUNTS;
  const [draft, setDraft] = useState<QuickFillAmount[] | null>(null);
  const [saving, setSaving] = useState(false);
  const amounts = draft ?? saved;

  const update = (id: string, amount: number) => {
    setDraft(amounts.map((a) => (a.id === id ? { ...a, amount } : a)));
  };
  const addAmount = () => setDraft([...amounts, { id: crypto.randomUUID(), amount: 0 }]);
  const removeAmount = (id: string) => setDraft(amounts.filter((a) => a.id !== id));

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await saveQuickFillAmounts(draft);
      qc.invalidateQueries({ queryKey: ["quick-fill-amounts"] });
      setDraft(null);
      toast.success("Quick Fill amounts update ho gaye");
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    }
    setSaving(false);
  };

  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
        Quick Fill Amounts — Payment screen ke shortcut buttons
      </div>
      <div className="rounded-2xl bg-surface border border-border p-3.5 space-y-3">
        {amounts.length === 0 && (
          <p className="text-[12px] text-muted-foreground">Koi amount nahi hai. Neeche se add karo.</p>
        )}
        {amounts.map((a) => (
          <div key={a.id} className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">₹</span>
            <input
              inputMode="numeric"
              value={a.amount || ""}
              onChange={(e) => update(a.id, Number(e.target.value.replace(/\D/g, "")) || 0)}
              className="flex-1 min-w-0 rounded-lg border border-border bg-background px-2.5 py-2 text-[13px]"
            />
            <button
              type="button"
              onClick={() => removeAmount(a.id)}
              className="shrink-0 h-8 w-8 grid place-items-center rounded-full bg-destructive/10 text-destructive"
              aria-label="Amount hatao"
              title="Amount hatao"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={addAmount}
          className="w-full rounded-full border-2 border-dashed border-accent text-accent-foreground font-semibold py-2 text-[13px]"
        >
          + Naya amount add karo
        </button>
        {draft && (
          <button
            onClick={save}
            disabled={saving || amounts.some((a) => a.amount <= 0)}
            className="w-full rounded-full bg-accent text-accent-foreground font-bold py-2.5 text-sm disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save Amounts"}
          </button>
        )}
        <p className="text-[11px] text-muted-foreground">
          Reception Payment collect karte waqt in par tap karke Charged/Received turant bhar sakti hai.
        </p>
      </div>
    </div>
  );
}

// ---------- SLX Instructions (Rx improvements item E, 03 Aug 2026) ----------
function SlxInstructionsCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["slx-instructions"], queryFn: fetchSlxInstructions });
  const saved = data ?? DEFAULT_SLX_INSTRUCTIONS;
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const value = draft ?? saved;

  const save = async () => {
    if (draft === null) return;
    setSaving(true);
    try {
      await saveSlxInstructions(draft);
      qc.invalidateQueries({ queryKey: ["slx-instructions"] });
      setDraft(null);
      toast.success("SLX instructions update ho gayi");
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    }
    setSaving(false);
  };

  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
        SLX Instructions — "lene ka tarika"
      </div>
      <div className="rounded-2xl bg-surface border border-border p-3.5 space-y-2.5">
        <textarea
          rows={3}
          value={value}
          onChange={(e) => setDraft(e.target.value)}
          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
          placeholder="SLX kaise leni hai — Rx PDF aur consult screen dono par yahi text dikhega"
        />
        {draft !== null && draft !== saved && (
          <button
            onClick={save}
            disabled={saving || !draft.trim()}
            className="w-full rounded-full bg-accent text-accent-foreground font-bold py-2.5 text-sm disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save Instructions"}
          </button>
        )}
        <p className="text-[11px] text-muted-foreground">
          Jab SLX toggle Rx screen pe ON ho, ye text doctor ko dikhega aur Rx PDF par bhi print hoga.
        </p>
      </div>
    </div>
  );
}

// ---------- Case-Taking Reference Performa (04 Aug 2026, Manual Part 4B) ----------
function ReferenceRubricsCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["reference-rubrics"], queryFn: fetchReferenceRubrics });
  const saved = data ?? DEFAULT_REFERENCE_RUBRICS;
  const [draft, setDraft] = useState<ReferenceRubric[] | null>(null);
  const [saving, setSaving] = useState(false);
  const rubrics = draft ?? saved;

  const update = (id: string, patch: Partial<ReferenceRubric>) => {
    setDraft(rubrics.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const addRubric = () => {
    setDraft([...rubrics, { id: crypto.randomUUID(), rubric: "", remedies: "" }]);
  };

  const removeRubric = (id: string) => {
    setDraft(rubrics.filter((r) => r.id !== id));
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await saveReferenceRubrics(draft);
      qc.invalidateQueries({ queryKey: ["reference-rubrics"] });
      setDraft(null);
      toast.success("Reference rubrics update ho gaye");
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    }
    setSaving(false);
  };

  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
        Case-Taking Reference Performa — Case-DR ka cheat sheet
      </div>
      <div className="rounded-2xl bg-surface border border-border p-3.5 space-y-3">
        {rubrics.length === 0 && (
          <p className="text-[12px] text-muted-foreground">Koi rubric nahi hai. Neeche se add karo.</p>
        )}
        {rubrics.map((r) => (
          <div key={r.id} className="flex items-center gap-2">
            <div className="flex-1 min-w-0 space-y-1.5">
              <input
                placeholder="Rubric (jaise: Fear, dark)"
                value={r.rubric}
                onChange={(e) => update(r.id, { rubric: e.target.value })}
                className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-[13px]"
              />
              <input
                placeholder="Remedies (jaise: Stram, Phos, Puls, Calc)"
                value={r.remedies}
                onChange={(e) => update(r.id, { remedies: e.target.value })}
                className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-[13px]"
              />
            </div>
            <button
              type="button"
              onClick={() => removeRubric(r.id)}
              className="shrink-0 h-8 w-8 grid place-items-center rounded-full bg-destructive/10 text-destructive"
              aria-label="Rubric hatao"
              title="Rubric hatao"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={addRubric}
          className="w-full rounded-full border-2 border-dashed border-accent text-accent-foreground font-semibold py-2 text-[13px]"
        >
          + Naya rubric add karo
        </button>
        {draft && (
          <button
            onClick={save}
            disabled={saving || rubrics.some((r) => !r.rubric.trim() || !r.remedies.trim())}
            className="w-full rounded-full bg-accent text-accent-foreground font-bold py-2.5 text-sm disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save Rubrics"}
          </button>
        )}
        <p className="text-[11px] text-muted-foreground">
          Ye list Case-DR/Doctor ke "Reference" screen pe cheat-sheet ke roop mein dikhti hai.
        </p>
      </div>
    </div>
  );
}

// Lead CRM's "WhatsApp" button drafts one of these (picked by the lead's
// disease_interest) into an editable, staff-reviewed message — nothing
// sends automatically. Keep wording factual/informational: NCH's 29 Jan
// 2026 circular already bans misleading ads/false-affiliation claims over
// social/electronic media for homoeopathy practitioners, and NMC's 6 Oct
// 2026 guidelines (not directly binding here, but a clear signal of where
// NCH is likely headed) additionally flag guaranteed-outcome claims and
// testimonials, and require qualification + registration-number disclosure
// on promotional communication — hence the separate Disclosure line below,
// applied to every template rather than retyped into each one.
function LeadWhatsAppTemplatesCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["lead-wa-templates"], queryFn: fetchLeadWhatsAppTemplates });
  const [draftTemplates, setDraftTemplates] = useState<LeadWhatsAppTemplates | null>(null);
  const [draftDisclosure, setDraftDisclosure] = useState<string | null>(null);
  const [openCat, setOpenCat] = useState<DiseaseCategory | null>(null);
  const [saving, setSaving] = useState(false);

  const templates = draftTemplates ?? data?.templates;
  const disclosure = draftDisclosure ?? data?.disclosure ?? DEFAULT_LEAD_WHATSAPP_DISCLOSURE;
  const dirty = draftTemplates !== null || draftDisclosure !== null;

  const save = async () => {
    if (!templates) return;
    setSaving(true);
    try {
      await saveLeadWhatsAppTemplates(templates, disclosure);
      qc.invalidateQueries({ queryKey: ["lead-wa-templates"] });
      setDraftTemplates(null);
      setDraftDisclosure(null);
      toast.success("Lead WhatsApp templates update ho gaye");
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    }
    setSaving(false);
  };

  if (!templates) return null;

  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
        Lead Messages — disease-wise WhatsApp drafts (Lead CRM)
      </div>
      <div className="rounded-2xl bg-surface border border-border p-3.5 space-y-2.5">
        <p className="text-[11px] text-muted-foreground">
          Lead CRM mein "WhatsApp" button dabane par lead ki disease-interest se match hone wala draft yahan se aata hai — staff review/edit karke khud WhatsApp mein bhejta hai, kuch automatically nahi jaata.
        </p>
        <div>
          <label className="text-[10px] font-bold text-muted-foreground uppercase">Disclosure line (har draft ke neeche judti hai)</label>
          <textarea
            value={disclosure}
            onChange={(e) => setDraftDisclosure(e.target.value)}
            rows={2}
            className="w-full mt-1 rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
          />
        </div>
        <div className="space-y-1.5">
          {DISEASE_CATEGORIES.map((cat) => {
            const isOpen = openCat === cat;
            return (
              <div key={cat} className="rounded-xl border border-border overflow-hidden">
                <button
                  onClick={() => setOpenCat(isOpen ? null : cat)}
                  className="w-full flex items-center justify-between px-3 py-2 text-[12px] font-semibold text-primary"
                >
                  {DISEASE_CATEGORY_LABELS[cat]}
                  {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
                {isOpen && (
                  <div className="px-3 pb-3">
                    <textarea
                      value={templates[cat]}
                      onChange={(e) => setDraftTemplates({ ...templates, [cat]: e.target.value })}
                      rows={4}
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
                    />
                    <p className="text-[10px] text-muted-foreground mt-1">{"{disclosure} = upar wali line. Patient ka naam mat daalo — lead ne kisi aur doctor ko dhoondha tha."}</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {dirty && (
          <button
            onClick={save}
            disabled={saving}
            className="w-full rounded-full bg-accent text-accent-foreground font-bold py-2.5 text-sm disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save Templates"}
          </button>
        )}
      </div>
    </div>
  );
}

// Photo (and, for a later version, PDFs) the automatic lead WhatsApp flow
// attaches. Saved to settings.lead_flow_config, read by lead-flow-send.
const FLOW_PDF_CATEGORIES: DiseaseCategory[] = [
  "NERVOUS", "SKIN", "CHILDREN", "DIGESTIVE", "RESPIRATORY", "HOMEOPATHY_DIRECT", "MEN", "RENAL", "JOINT_BONE", "CANCER",
];

function LeadFlowMediaCard() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["lead-flow-config"], queryFn: fetchLeadFlowConfig });
  const [busy, setBusy] = useState<string | null>(null);
  const assets: LeadFlowAssets = data?.assets ?? {};

  const upload = async (slot: string, file: File | undefined, apply: (url: string) => LeadFlowAssets) => {
    if (!file) return;
    setBusy(slot);
    try {
      const url = await uploadPublicMedia(file, slot.toLowerCase());
      await saveLeadFlowAssets(apply(url));
      qc.invalidateQueries({ queryKey: ["lead-flow-config"] });
      toast.success("Upload ho gaya");
    } catch (e: any) {
      toast.error("Upload nahi hua: " + (e?.message ?? "unknown error"));
    }
    setBusy(null);
  };

  const fileButton = (slot: string, accept: string, apply: (url: string) => LeadFlowAssets, label: string) => (
    <label className={cn("shrink-0 rounded-lg border border-border px-2.5 py-1.5 text-[11px] font-semibold text-primary cursor-pointer", busy === slot && "opacity-50 pointer-events-none")}>
      {busy === slot ? "Upload…" : label}
      <input type="file" accept={accept} className="hidden" onChange={(e) => { void upload(slot, e.target.files?.[0], apply); e.target.value = ""; }} />
    </label>
  );

  if (isLoading) return null;
  const pdfs = assets.pdfByCategory ?? {};

  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
        Lead WhatsApp flow — photo aur PDF
      </div>
      <div className="rounded-2xl bg-surface border border-border p-3.5 space-y-3">
        <p className="text-[11px] text-muted-foreground">
          Welcome message ke upar ye photo jaati hai — iske bina welcome nahi jaayega. PDF abhi zaroori nahi (abhi ke templates bina PDF ke hain); baad me PDF wala version banayenge tab kaam aayegi. Patient ki koi jaankari yahan mat daalo — ye files public link se khulti hain.
        </p>
        <div className="flex items-center gap-3">
          {assets.welcomeImageUrl ? (
            <img src={assets.welcomeImageUrl} alt="Welcome photo" className="h-16 w-16 rounded-lg object-cover border border-border" />
          ) : (
            <div className="h-16 w-16 rounded-lg border border-dashed border-border grid place-items-center text-[10px] text-muted-foreground text-center">Photo nahi</div>
          )}
          <div className="flex-1 min-w-0">
            <div className="text-[12px] font-semibold">Welcome photo</div>
            <div className="text-[10px] text-muted-foreground">Clinic logo, doctor ki photo, naam, BHMS, Regd. No., dono branch ka address</div>
          </div>
          {fileButton("WELCOME_PHOTO", "image/jpeg,image/png", (url) => ({ ...assets, welcomeImageUrl: url }), assets.welcomeImageUrl ? "Badlo" : "Upload")}
        </div>
        <div className="flex items-center gap-3">
          <div className="flex-1 min-w-0">
            <div className="text-[12px] font-semibold">Common PDF {assets.defaultPdfUrl ? "✓" : ""}</div>
            <div className="text-[10px] text-muted-foreground">Jis category ki apni PDF nahi hai, use ye jaayegi</div>
            {assets.defaultPdfUrl && <a href={assets.defaultPdfUrl} target="_blank" rel="noopener" className="text-[10px] text-primary underline">Dekho</a>}
          </div>
          {fileButton("PDF_COMMON", "application/pdf", (url) => ({ ...assets, defaultPdfUrl: url }), assets.defaultPdfUrl ? "Badlo" : "Upload")}
        </div>
        <div className="space-y-1.5">
          <div className="text-[10px] font-bold text-muted-foreground uppercase">Category PDF</div>
          {FLOW_PDF_CATEGORIES.map((cat) => (
            <div key={cat} className="flex items-center gap-2 rounded-xl border border-border px-3 py-2">
              <span className="flex-1 min-w-0 text-[12px] truncate">
                {DISEASE_CATEGORY_LABELS[cat]} {pdfs[cat] ? "✓" : ""}
                {pdfs[cat] && <a href={pdfs[cat]} target="_blank" rel="noopener" className="ml-2 text-[10px] text-primary underline">Dekho</a>}
              </span>
              {fileButton(`PDF_${cat}`, "application/pdf", (url) => ({ ...assets, pdfByCategory: { ...pdfs, [cat]: url } }), pdfs[cat] ? "Badlo" : "Upload")}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// Same shape as LeadWhatsAppTemplatesCard above, separate settings key
// (followup_whatsapp_templates) and default wording — a follow-up message
// is a "come back for your next dose" nudge to an existing patient, not a
// reply to a fresh enquiry, so the two shouldn't share one template set.
function FollowupWhatsAppTemplatesCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["followup-wa-templates"], queryFn: fetchFollowupWhatsAppTemplates });
  const [draftTemplates, setDraftTemplates] = useState<LeadWhatsAppTemplates | null>(null);
  const [draftDisclosure, setDraftDisclosure] = useState<string | null>(null);
  const [openCat, setOpenCat] = useState<DiseaseCategory | null>(null);
  const [saving, setSaving] = useState(false);

  const templates = draftTemplates ?? data?.templates;
  const disclosure = draftDisclosure ?? data?.disclosure ?? DEFAULT_LEAD_WHATSAPP_DISCLOSURE;
  const dirty = draftTemplates !== null || draftDisclosure !== null;

  const save = async () => {
    if (!templates) return;
    setSaving(true);
    try {
      await saveFollowupWhatsAppTemplates(templates, disclosure);
      qc.invalidateQueries({ queryKey: ["followup-wa-templates"] });
      setDraftTemplates(null);
      setDraftDisclosure(null);
      toast.success("Follow-up WhatsApp templates update ho gaye");
    } catch (e: any) {
      toast.error(e?.message ?? "Save nahi hua");
    }
    setSaving(false);
  };

  if (!templates) return null;

  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
        Follow-up Messages — disease-wise WhatsApp drafts (Follow-up CRM)
      </div>
      <div className="rounded-2xl bg-surface border border-border p-3.5 space-y-2.5">
        <p className="text-[11px] text-muted-foreground">
          Follow-up CRM mein "WhatsApp" button dabane par patient ki primary_disease se match hone wala draft yahan se aata hai — staff review/edit karke khud WhatsApp mein bhejta hai.
        </p>
        <div>
          <label className="text-[10px] font-bold text-muted-foreground uppercase">Disclosure line (har draft ke neeche judti hai)</label>
          <textarea
            value={disclosure}
            onChange={(e) => setDraftDisclosure(e.target.value)}
            rows={2}
            className="w-full mt-1 rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
          />
        </div>
        <div className="space-y-1.5">
          {DISEASE_CATEGORIES.map((cat) => {
            const isOpen = openCat === cat;
            return (
              <div key={cat} className="rounded-xl border border-border overflow-hidden">
                <button
                  onClick={() => setOpenCat(isOpen ? null : cat)}
                  className="w-full flex items-center justify-between px-3 py-2 text-[12px] font-semibold text-primary"
                >
                  {DISEASE_CATEGORY_LABELS[cat]}
                  {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
                {isOpen && (
                  <div className="px-3 pb-3">
                    <textarea
                      value={templates[cat]}
                      onChange={(e) => setDraftTemplates({ ...templates, [cat]: e.target.value })}
                      rows={4}
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
                    />
                    <p className="text-[10px] text-muted-foreground mt-1">{"{name} = patient ka naam, {disclosure} = upar wali line"}</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {dirty && (
          <button
            onClick={save}
            disabled={saving}
            className="w-full rounded-full bg-accent text-accent-foreground font-bold py-2.5 text-sm disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save Templates"}
          </button>
        )}
      </div>
    </div>
  );
}

function OtherModules() {
  const links: { label: string; to: string; note: string }[] = [
    { label: "Medicine Master", to: "/pharmacy/master", note: "180+ remedies preloaded — add, rename, deactivate" },
    { label: "Inventory (branch-wise stock)", to: "/pharmacy/inventory", note: "Bajaj Nagar / Jagatpura / Total, potency-wise" },
    { label: "Lead CRM", to: "/leads", note: "Enquiries, HOT/Warm/Cold, convert to patient" },
    { label: "Follow-up CRM", to: "/follow-up", note: "Overdue + upcoming follow-up calls" },
    { label: "Deliveries (Courier)", to: "/delivery", note: "Advance-paid medicine delivery tracking" },
  ];
  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
        Other Modules — already built
      </div>
      <div className="rounded-2xl bg-surface border border-border overflow-hidden divide-y divide-border">
        {links.map((l) => (
          <Link key={l.to} to={l.to} className="flex items-center justify-between px-3.5 py-3">
            <div>
              <div className="text-[13px] font-semibold text-primary">{l.label}</div>
              <div className="text-[11px] text-muted-foreground">{l.note}</div>
            </div>
            <span className="text-muted-foreground text-lg">›</span>
          </Link>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground mt-2">
        WhatsApp (auto reminders), Hidden Identity (Case-DR contact-info hiding), Partial/Advance
        payment, and Case-DR Junior/Senior access are also live — built into their own screens,
        not separate toggles. Case-DR levels: Owner → Staff.
      </p>
    </div>
  );
}

function PlannedModules() {
  const items = ["Online Booking (patient self-service)", "Home Visits", "Marketing Module (GIOS — website/social/GMB)"];
  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
        Planned — not built yet
      </div>
      <div className="rounded-2xl bg-muted/50 border border-dashed border-border p-3.5 space-y-2">
        {items.map((i) => (
          <div key={i} className="text-[13px] text-muted-foreground flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/50 shrink-0" />
            {i}
          </div>
        ))}
      </div>
    </div>
  );
}


function ControlPage() {
  const { data, isLoading, isError, error, refetch } = useQuery({ queryKey: ["settings"], queryFn: fetchSettings });
  const [showBackupModal, setShowBackupModal] = useState(false);

  const backupCfg: BackupDoctorConfig | null = (() => {
    const row = (data ?? []).find((r: any) => r.key === "backup_doctor_config");
    try {
      return row?.value ? JSON.parse(row.value) : null;
    } catch {
      return null;
    }
  })();
  const backupIsOn = !!backupCfg?.enabled;

  return (
    <RoleShell wide
      title="Owner Control Centre"
      subtitle="Master switches"
      nav={OWNER_NAV}
      right={
        <Link
          to="/owner/health"
          className="rounded-full bg-white/15 text-primary-foreground text-[11px] px-3 py-1.5 font-semibold inline-flex items-center gap-1"
        >
          <Activity className="h-3.5 w-3.5" />
        </Link>
      }
    >
      {isLoading ? (
        <LoadingBlock />
      ) : isError ? (
        <ErrorBlock error={error} onRetry={() => void refetch()} />
      ) : (
        <div className="space-y-4">
          {showBackupModal && <BackupDoctorModal onClose={() => setShowBackupModal(false)} />}
          <StaffPermissionsPanel settings={data ?? []} />
          <ReceptionPermissionsGrid
            settings={data ?? []}
            items={RECEPTION_SCREENS}
            roles={["RECP1", "RECP2"]}
            title="Reception Permissions — per screen ON/OFF"
            helpText="Default sabke liye ON hai. Jisko rokna ho us role ka wahi switch OFF kar do — turant apply hoga."
          />
          <ReceptionPermissionsGrid
            settings={data ?? []}
            items={RECEPTION_FEATURES}
            roles={["RECP1", "RECP2"]}
            title="Feature-level Permissions — within a screen"
            helpText="Screen ON hone ke baad bhi in specific actions ko alag se rok sakte ho — poora screen band karne ki zaroorat nahi."
          />
          <ReceptionPermissionsGrid
            settings={data ?? []}
            items={RECEPTION_SCREENS.filter((s) => ["register", "leads", "followup"].includes(s.key))}
            roles={["CALLING"]}
            title="Calling Team Permissions — per screen ON/OFF"
            helpText="Calling role sirf Registration/Lead CRM/Follow-up hi dekh sakta hai — baaki Reception screens (Queue, Search, Payment, etc.) allowed hi nahi hain. Default sabke liye ON hai."
          />
          <ReceptionPermissionsGrid
            settings={data ?? []}
            items={CASE_DR_SCREENS}
            roles={["CASE_DR"]}
            title="Case-DR Permissions — per screen ON/OFF"
            helpText="Default sabke liye ON hai. Kisi Case-DR ki koi screen rokni ho to yahan se OFF karo."
          />
          <ReceptionPermissionsGrid
            settings={data ?? []}
            items={DOCTOR_SCREENS}
            roles={["DOCTOR"]}
            title="Doctor Permissions — per screen ON/OFF"
            helpText="Default sabke liye ON hai. Backup Doctor window mein bhi yahi permissions apply hote hain."
          />
          <ReceptionPermissionsGrid
            settings={data ?? []}
            items={PHARMACY_SCREENS}
            roles={["PHARMA"]}
            title="Pharmacy Permissions — per screen ON/OFF"
            helpText="Default sabke liye ON hai."
          />
          <LeadSourceToggle
            settings={data ?? []}
            settingKey="manual_date_entry_enabled"
            title="Purani Tareekh Se Entry (Backfill Mode)"
            help="ON karne par Register/Check-in screen pe purani date chunne ka option aayega — chhoote hue purane patients ki entry karne ke liye. Us tareekh se banaya gaya visit turant DONE maana jayega, aaj ki live queue mein nahi dikhega. Kaam poora hote hi OFF kar do."
          />
          <JustDialToggle settings={data ?? []} />
          <LeadSourcesPanel settings={data ?? []} />
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-2">
              Backup Doctor
            </div>
            <button
              onClick={() => setShowBackupModal(true)}
              className="w-full rounded-2xl bg-surface border border-border p-3.5 flex items-center justify-between text-left"
            >
              <div>
                <div className="text-sm font-semibold text-primary">
                  {backupIsOn ? "Active — tap to change" : "Not active — tap to set up"}
                </div>
                {backupIsOn && backupCfg && (
                  <div className="text-[11px] text-muted-foreground mt-0.5">
                    {new Date(backupCfg.start).toLocaleString("en-IN")} → {new Date(backupCfg.end).toLocaleString("en-IN")}
                  </div>
                )}
              </div>
              <span className={cn("h-3 w-3 rounded-full shrink-0", backupIsOn ? "bg-success" : "bg-border")} />
            </button>
          </div>
          <FeeMasterCard />
          <FeeRulesCard />
          <QuickFillAmountsCard />
          <NextVisitOptionsCard />
          <SlxInstructionsCard />
          <ReferenceRubricsCard />
          <LeadWhatsAppTemplatesCard />
          <LeadFlowMediaCard />
          <FollowupWhatsAppTemplatesCard />
          <OtherModules />
          <PlannedModules />
        </div>
      )}
    </RoleShell>
  );
}

