import { PatientIdChip } from "@/components/yhc/PatientIdChip";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { MobileShell } from "@/components/yhc/MobileShell";
import { DMYDateField } from "@/components/yhc/DMYDateField";
import { AuthGate, LoadingBlock } from "@/components/yhc/AuthGate";
import { DataQualityBanner } from "@/components/yhc/DataQualityBanner";
import { fetchAdvanceByVisit, fetchPaidOnVisit, fetchVisit, collectPayment, branchLabel, fetchAvailableCredit, fetchFeeMaster, feeKindForVisit, FEE_LABELS, DEFAULT_FEE_MASTER, fetchPreviousVisitDate, needsRecaseSurcharge, fetchFeeRules, activeFeeRulesTotal, DEFAULT_FEE_RULES, fetchPaymentModes, updatePatientContactInfo, displayPatientCode, fetchQuickFillAmounts, DEFAULT_QUICK_FILL_AMOUNTS, fetchSlxInstructions, DEFAULT_SLX_INSTRUCTIONS, type DBPatient } from "@/lib/db";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { remainingAfterAdvance } from "@/lib/advance";
import { Plus, X } from "lucide-react";
import { enqueueAction, isNetworkError, registerSubmitter } from "@/lib/offlineQueue";

// #14 offline register — registered once at module load, same reasoning
// as register.tsx's submitter right next to it.
registerSubmitter("payment", async (payload: any) => {
  await collectPayment(payload);
});

export const Route = createFileRoute("/pay/$id")({
  head: () => ({ meta: [{ title: "Collect Payment — YHC" }, { name: "robots", content: "noindex" }] }),
  component: () => (
    <AuthGate allow={["RECP1", "RECP2", "OWNER"]} permKey="payment">
      <PayPage />
    </AuthGate>
  ),
});

interface SplitRow { mode: string; amount: string }

// Confirm-at-payment (23 Sep 2026, Dr. Yadav) — Payment is the one
// screen every patient reliably passes through, so it's the most
// reliable place to (a) ask Call/WhatsApp preference, since the app
// never had an opt-out for calls before and most patients never had a
// chance to say no, and (b) backfill DOB/Anniversary for older patients
// who were bulk-imported before this much was collected. Every field
// here saves immediately on change via the same updatePatientContactInfo
// path Patient Profile and Doctor Rx Consult use — nothing is gated
// behind the Collect Payment button, so it's never lost if the payment
// itself is abandoned.
function ContactPrefsPanel({ patient, onPatientUpdate }: { patient: DBPatient; onPatientUpdate: (patch: Partial<DBPatient>) => void }) {
  const [savingField, setSavingField] = useState<string | null>(null);
  const [dobDraft, setDobDraft] = useState(patient.dob || "");
  const [anniversaryDraft, setAnniversaryDraft] = useState(patient.anniversary_date || "");

  const toggleCall = async (v: boolean) => {
    setSavingField("call");
    const res = await updatePatientContactInfo(patient.id, { call_consent: v });
    setSavingField(null);
    if (!res.success) { toast.error("Save nahi hua: " + res.error); return; }
    onPatientUpdate({ call_consent: v });
  };
  const toggleWa = async (v: boolean) => {
    setSavingField("wa");
    const res = await updatePatientContactInfo(patient.id, { wa_consent: v });
    setSavingField(null);
    if (!res.success) { toast.error("Save nahi hua: " + res.error); return; }
    onPatientUpdate({ wa_consent: v });
  };
  const saveDob = async (v: string) => {
    setDobDraft(v);
    if (!v) return;
    setSavingField("dob");
    const res = await updatePatientContactInfo(patient.id, { dob: v });
    setSavingField(null);
    if (!res.success) { toast.error("DOB save nahi hui: " + res.error); return; }
    onPatientUpdate({ dob: v });
    toast.success("DOB save ho gayi");
  };
  const saveAnniversary = async (v: string) => {
    setAnniversaryDraft(v);
    if (!v) return;
    setSavingField("anniversary");
    const res = await updatePatientContactInfo(patient.id, { anniversary_date: v });
    setSavingField(null);
    if (!res.success) { toast.error("Anniversary save nahi hui: " + res.error); return; }
    onPatientUpdate({ anniversary_date: v });
    toast.success("Anniversary save ho gayi");
  };

  const missingDob = !patient.dob;
  const missingAnniversary = !patient.anniversary_date;

  const prefBtn = (active: boolean) =>
    cn(
      "flex-1 rounded-lg py-2 text-xs font-bold border",
      active ? "bg-success/15 border-success/40 text-success" : "bg-surface border-border text-muted-foreground",
    );

  return (
    <div className="mt-3 rounded-xl bg-surface border border-border p-3">
      <div className="text-xs font-semibold text-primary uppercase tracking-wide mb-2">Patient se confirm karo</div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <div className="text-[10px] text-muted-foreground mb-1">Follow-up Call theek hai?</div>
          <div className="flex gap-1.5">
            <button type="button" disabled={savingField === "call"} onClick={() => toggleCall(true)} className={prefBtn(patient.call_consent)}>Haan</button>
            <button type="button" disabled={savingField === "call"} onClick={() => toggleCall(false)} className={prefBtn(!patient.call_consent)}>Nahi</button>
          </div>
        </div>
        <div>
          <div className="text-[10px] text-muted-foreground mb-1">WhatsApp (updates bhi) theek hai?</div>
          <div className="flex gap-1.5">
            <button type="button" disabled={savingField === "wa"} onClick={() => toggleWa(true)} className={prefBtn(patient.wa_consent)}>Haan</button>
            <button type="button" disabled={savingField === "wa"} onClick={() => toggleWa(false)} className={prefBtn(!patient.wa_consent)}>Nahi</button>
          </div>
        </div>
      </div>

      {(missingDob || missingAnniversary) && (
        <div className="mt-3 pt-3 border-t border-border">
          <div className="text-[10px] text-muted-foreground mb-1.5">
            Purane patient ki ye details missing hain — abhi bhar do:
          </div>
          <div className="space-y-2">
            {missingDob && (
              <div>
                <div className="text-[10px] font-bold text-muted-foreground uppercase">DOB</div>
                <DMYDateField value={dobDraft} onChange={saveDob} className="mt-1" />
              </div>
            )}
            {missingAnniversary && (
              <div>
                <div className="text-[10px] font-bold text-muted-foreground uppercase">Anniversary</div>
                <DMYDateField value={anniversaryDraft} onChange={saveAnniversary} className="mt-1" />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function PayPage() {
  const { id } = Route.useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { hasReceptionPermission } = useAuth();
  // Phase 1 #11 — feature-level permission, separate from the whole-screen
  // "payment" gate above. Owner can restrict specific RECP1/RECP2 staff
  // from saving a partial payment at all, without touching their access
  // to the Payment screen for full payments.
  const canPartial = hasReceptionPermission("payment.partial");
  const { data: visit, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["visit", id],
    queryFn: () => fetchVisit(id),
  });

  const [charged, setCharged] = useState<number>(0);
  const [received, setReceived] = useState<number>(0);
  const [mode, setMode] = useState<string>("CASH");
  const [busy, setBusy] = useState(false);

  // Split payment (10 Aug 2026, Dr. Yadav's request) — e.g. ₹2000 cash +
  // ₹1000 Paytm in one collection. Off by default (single-mode stays the
  // fast path for the common case); toggling on switches from the single
  // mode-picker to a list of mode+amount rows that must sum to `received`
  // exactly before Collect is enabled — same rigor as the rest of this
  // screen's money handling.
  const [isSplit, setIsSplit] = useState(false);
  const [splitRows, setSplitRows] = useState<SplitRow[]>([{ mode: "CASH", amount: "" }, { mode: "UPI", amount: "" }]);
  const { data: paymentModes } = useQuery({ queryKey: ["payment-modes"], queryFn: () => fetchPaymentModes(true) });
  const modes = paymentModes ?? [];
  const { data: quickFillData } = useQuery({ queryKey: ["quick-fill-amounts"], queryFn: fetchQuickFillAmounts });
  const quick = quickFillData ?? DEFAULT_QUICK_FILL_AMOUNTS;
  // SLX/"dawai lene ka tarika" reminder (25 Sep 2026, Dr. Yadav) — was only
  // ever shown on the Doctor Rx screen + printed PDF, not here, even
  // though Payment is often the last moment staff sees the patient before
  // they leave with medicine.
  const { data: slxInstructions } = useQuery({ queryKey: ["slx-instructions"], queryFn: fetchSlxInstructions });
  const splitTotal = splitRows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const splitValid = isSplit && splitRows.some((r) => Number(r.amount) > 0) && splitTotal === received;
  // 04 Aug 2026 fix: one key per mount of this screen (not per click) —
  // reused across retries of the same submission (clinic wifi timeout,
  // a re-tap while the first request is still in flight), so a payment
  // that actually went through server-side doesn't get inserted twice
  // just because the client thought it failed. Navigating away and back
  // (a genuinely new attempt) gets a fresh key on remount.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [useCredit, setUseCredit] = useState(true);

  // Overpayment ledger (audit P0-6) — patients can have credit sitting from
  // a past overpayment the Owner converted to a credit note. Show it here so
  // reception offers it before asking for fresh cash, instead of it staying
  // invisible forever.
  const { data: availableCredit } = useQuery({
    queryKey: ["available-credit", visit?.patient_id],
    queryFn: () => fetchAvailableCredit(visit!.patient_id),
    enabled: !!visit?.patient_id,
  });
  const credit = availableCredit ?? 0;

  // TASK 4 — Fee Master. Reception was starting every payment from a blank
  // 0 and typing the consultation fee from memory, which is where the wrong
  // amounts came from. Prefill the standard fee for this visit's kind
  // (new case / follow-up / online) and keep the field fully editable for
  // concessions.
  const { data: feeMaster } = useQuery({ queryKey: ["fee-master"], queryFn: fetchFeeMaster });
  const fees = feeMaster ?? DEFAULT_FEE_MASTER;
  const feeKind = visit ? feeKindForVisit(visit) : null;

  // Re-case surcharge (Phase 3 decision #24) — needs the visit BEFORE this
  // one, not patient.last_visit_date (already stamped to today by the time
  // payment happens). See fetchPreviousVisitDate for why.
  const { data: previousVisitDate } = useQuery({
    queryKey: ["previous-visit-date", visit?.patient_id, visit?.id],
    queryFn: () => fetchPreviousVisitDate(visit!.patient_id, visit!.id),
    enabled: !!visit?.patient_id && !!visit?.id,
  });
  const recaseApplies = needsRecaseSurcharge(visit?.patient?.lifetime_visits, previousVisitDate ?? null);

  // Owner-managed extra rules (03 Aug 2026 request) — replaces the old
  // hard-coded RECASE_SURCHARGE constant with a dynamic, owner-editable
  // list (see Owner Control Centre > Extra Fee Rules). Re-case is still
  // the only one gated on the 1-year-gap check above; any other rule the
  // Owner adds applies purely by matching feeKind (or ALL).
  const { data: feeRules } = useQuery({ queryKey: ["fee-rules"], queryFn: fetchFeeRules });
  const rules = feeRules ?? DEFAULT_FEE_RULES;
  const { total: extraTotal, applied: appliedRules } = feeKind
    ? activeFeeRulesTotal(rules, feeKind, recaseApplies)
    : { total: 0, applied: [] };
  const standardFee = feeKind ? fees[feeKind] + extraTotal : 0;

  // Advance already paid for this visit (Dr. Yadav, 23 Oct 2026): only money
  // flagged as an advance comes off the final bill — never the registration fee.
  const { data: advanceMap } = useQuery({
    queryKey: ["advance-by-visit", "pay", visit?.id],
    queryFn: () => fetchAdvanceByVisit([visit!.id]),
    enabled: !!visit?.id,
  });
  // Online patients pay the whole bundle (registration + first month +
  // courier) at registration, so that money is part of this same fee and
  // comes off it here. A walk-in's ₹1,000 registration stays separate: the
  // NEW fee is consultation only (QA bug PAY-021, 16 Dec 2026).
  const isOnlineBundle = feeKind === "ONLINE";
  const { data: paidOnVisit } = useQuery({
    queryKey: ["paid-on-visit", visit?.id],
    queryFn: () => fetchPaidOnVisit(visit!.id),
    enabled: !!visit?.id && isOnlineBundle,
  });
  const bundlePaid = isOnlineBundle ? paidOnVisit ?? 0 : 0;
  const advancePaid = (advanceMap?.get(visit?.id ?? "") ?? 0) + bundlePaid;
  const feeAfterAdvance = remainingAfterAdvance(standardFee, advancePaid);

  // Prefill exactly once per visit, and never over something already typed.
  // Gated on previousVisitDate query having settled (not `isLoading`, since
  // `undefined` vs `null` both mean "resolved, no surcharge") so the re-case
  // surcharge — when it applies — is never missed by a prefill that fired
  // before the check finished.
  const [prefilledFor, setPrefilledFor] = useState<string | null>(null);
  useEffect(() => {
    if (!visit || !standardFee) return;
    if (previousVisitDate === undefined) return; // still loading
    if (advanceMap === undefined) return; // advance not known yet
    if (isOnlineBundle && paidOnVisit === undefined) return; // bundle payment not known yet
    if (prefilledFor === visit.id) return;
    setPrefilledFor(visit.id);
    if (charged === 0 && received === 0) {
      setCharged(feeAfterAdvance);
      setReceived(feeAfterAdvance);
    }
  }, [visit, standardFee, prefilledFor, charged, received, previousVisitDate, advanceMap, feeAfterAdvance, isOnlineBundle, paidOnVisit]);

  if (isLoading) return <MobileShell title="Collect Payment" showBack><LoadingBlock /></MobileShell>;
  // Was a single "Visit nahi mila" for both a genuine not-found AND a
  // network/server error — the second one told staff to give up on a
  // real visit that just had a fetch hiccup, instead of retrying.
  if (isError) {
    return (
      <MobileShell title="Collect Payment" showBack>
        <div className="py-10 text-center text-sm text-muted-foreground">
          Visit load nahi hua — connection check karo.
          <div className="text-[11px] mt-1 opacity-70">{(error as any)?.message ?? ""}</div>
          <button onClick={() => refetch()} className="mt-3 rounded-full bg-primary text-primary-foreground px-4 py-2 text-xs font-semibold">
            Dobara try karo
          </button>
        </div>
      </MobileShell>
    );
  }
  if (!visit) return <MobileShell title="Collect Payment" showBack><div className="py-10 text-center text-sm text-muted-foreground">Visit nahi mila.</div></MobileShell>;

  // Still owed after cash — this is the ceiling on how much credit can
  // usefully be applied (never apply more credit than what's actually due).
  const owedAfterCash = Math.max(0, charged - received);
  const creditToApply = useCredit ? Math.min(credit, owedAfterCash) : 0;
  const balance = Math.max(0, owedAfterCash - creditToApply);

  const doCollect = async () => {
    if (charged <= 0 && advancePaid <= 0) return toast.error("Amount daalo");
    if (balance > 0 && !canPartial) {
      return toast.error("Partial payment ki permission nahi hai — Owner/Doctor se poora amount collect karwao.");
    }
    if (isSplit && received > 0 && !splitValid) {
      return toast.error(`Split amounts (₹${splitTotal}) received amount (₹${received}) se match nahi karte`);
    }
    const activeSplits = isSplit ? splitRows.filter((r) => Number(r.amount) > 0).map((r) => ({ mode: r.mode, amount: Number(r.amount) })) : undefined;
    setBusy(true);
    const paymentInput = {
      visit_id: visit.id,
      patient_id: visit.patient_id,
      amount_charged: charged,
      amount_received: received,
      payment_mode: activeSplits && activeSplits.length > 1 ? "SPLIT" : activeSplits?.[0]?.mode ?? mode,
      branch: visit.branch,
      credit_to_apply: creditToApply,
      idempotency_key: idempotencyKey,
      splits: activeSplits,
    };
    try {
      // Credit consumption + payment insert now happen inside ONE atomic
      // RPC call (migration 0012) — no more separate apply-then-revert
      // steps. If anything fails, Postgres rolls back the whole thing,
      // including any credit that was about to be spent, so credit can
      // never get stuck "applied" against a payment that never happened.
      await collectPayment(paymentInput);
      qc.invalidateQueries({ queryKey: ["today-queue"] });
      qc.invalidateQueries({ queryKey: ["visit", id] });
      qc.invalidateQueries({ queryKey: ["available-credit", visit.patient_id] });
      toast.success(balance === 0 ? "Payment done." : "Partial payment saved.");
      navigate({ to: "/", replace: true });
    } catch (e: any) {
      if (isNetworkError(e)) {
        enqueueAction("payment", paymentInput, `Payment — ₹${received} (${visit.patient?.name ?? visit.patient_id})`);
        toast.success("Internet nahi hai — payment save ho gaya, connection aate hi automatic sync ho jaayega");
        navigate({ to: "/", replace: true });
      } else {
        toast.error(e?.message || "Payment fail hua");
      }
    } finally {
      setBusy(false);
    }
  };

  const existingDue = Number(visit.patient?.current_balance ?? 0);

  return (
    <MobileShell title="Collect Payment" showBack>
      <div className="rounded-2xl bg-primary text-primary-foreground p-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[10px] uppercase opacity-70">Token</div>
            <div className="text-2xl font-black">{visit.token_number ?? "—"}</div>
          </div>
          <div className="text-right">
            <div className="text-sm font-bold">{visit.patient?.name} <PatientIdChip patient={visit.patient} onDark /></div>
            <div className="text-[10px] opacity-70">{displayPatientCode(visit.patient)} • {branchLabel(visit.branch)}</div>
          </div>
        </div>
        <div className="mt-2 text-xs opacity-80">{visit.chief_complaint || "—"}</div>
      </div>

      {visit.patient && <DataQualityBanner patient={visit.patient} />}

      {visit.patient && (
        <ContactPrefsPanel
          patient={visit.patient}
          onPatientUpdate={(patch) => qc.setQueryData(["visit", id], (old: any) => (old ? { ...old, patient: { ...old.patient, ...patch } } : old))}
        />
      )}

      {advancePaid > 0 && (
        <div className="mt-3 rounded-xl bg-success/10 border border-success/40 p-3 text-xs text-success font-semibold">
          <div className="flex items-center justify-between">
            <span>💰 {bundlePaid > 0 ? "Online bundle / advance pehle se diya" : "Advance pehle se diya"}</span>
            <span className="text-sm font-bold">₹{advancePaid.toLocaleString("en-IN")}</span>
          </div>
          <div className="mt-1 font-normal text-muted-foreground">
            Fee ₹{standardFee.toLocaleString("en-IN")} me se ye kat gaya — ab sirf ₹{feeAfterAdvance.toLocaleString("en-IN")} lena hai.
          </div>
        </div>
      )}

      {existingDue > 0 && (
        <div className="mt-3 rounded-xl bg-destructive/10 border border-destructive/30 p-3 text-xs text-destructive font-semibold flex items-center justify-between">
          <span>Previous balance due</span>
          <span className="text-sm font-bold">₹{existingDue.toLocaleString("en-IN")}</span>
        </div>
      )}

      {credit > 0 && (
        <button
          type="button"
          onClick={() => setUseCredit((v) => !v)}
          className={cn(
            "mt-3 w-full rounded-xl border p-3 text-xs font-semibold flex items-center justify-between",
            useCredit ? "bg-success/15 border-success/40 text-success" : "bg-surface border-border text-muted-foreground",
          )}
        >
          <span>{useCredit ? "✓ Credit note apply ho raha hai" : "Available credit — apply karein?"}</span>
          <span className="text-sm font-bold">₹{credit.toLocaleString("en-IN")}</span>
        </button>
      )}


      {feeKind && (
        <div className="mt-3 rounded-xl bg-surface border border-border p-3 flex items-center justify-between">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Standard fee</div>
            <div className="text-xs font-semibold text-primary">
              {FEE_LABELS[feeKind]}
              {appliedRules.map((r) => (
                <span key={r.id} className={r.amount >= 0 ? "text-warning" : "text-success"}>
                  {" "}+ {r.label} {r.amount >= 0 ? "₹" : "-₹"}{Math.abs(r.amount).toLocaleString("en-IN")}
                </span>
              ))}
            </div>
            {recaseApplies && appliedRules.some((r) => r.key === "RECASE") && (
              <div className="text-[10px] text-muted-foreground mt-0.5">1 saal se follow-up nahi aaya — re-case charge lagega</div>
            )}
          </div>
          <button
            type="button"
            onClick={() => { setCharged(standardFee); setReceived(standardFee); }}
            className="rounded-full bg-primary text-primary-foreground px-3 py-1.5 text-xs font-bold"
          >
            ₹{standardFee.toLocaleString("en-IN")}
          </button>
        </div>
      )}

      <div className="mt-4">
        <div className="text-xs font-semibold text-primary uppercase tracking-wide mb-2">Quick fill</div>
        <div className="grid grid-cols-4 gap-2">
          {quick.map((q) => (
            <button
              key={q.id}
              onClick={() => { setCharged(q.amount); setReceived(q.amount); }}
              className="rounded-lg border border-border bg-surface py-2 text-sm font-bold text-primary"
            >
              ₹{q.amount}
            </button>
          ))}
        </div>
      </div>

      {slxInstructions && (
        <div className="mt-3 rounded-xl bg-accent/10 border border-accent/30 p-2.5">
          <p className="text-[11px] font-bold text-primary">Dawai lene ka tarika (patient ko batao)</p>
          <p className="text-[11px] text-muted-foreground mt-0.5">{slxInstructions}</p>
        </div>
      )}

      <div className="mt-4 grid grid-cols-2 gap-3">
        <div>
          <label className="text-xs font-semibold text-primary uppercase">Charged</label>
          <input
            inputMode="numeric"
            value={charged || ""}
            onChange={(e) => setCharged(Number(e.target.value.replace(/\D/g, "")) || 0)}
            className="mt-1 w-full rounded-lg bg-surface border border-input px-3 py-2.5 text-sm"
          />
        </div>
        <div>
          <label className="text-xs font-semibold text-primary uppercase">Received</label>
          <input
            inputMode="numeric"
            value={received || ""}
            onChange={(e) => setReceived(Number(e.target.value.replace(/\D/g, "")) || 0)}
            className="mt-1 w-full rounded-lg bg-surface border border-input px-3 py-2.5 text-sm"
          />
        </div>
      </div>

      <div className="mt-4">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-semibold text-primary uppercase">Mode</span>
          <button
            type="button"
            onClick={() => setIsSplit((v) => !v)}
            className="text-[11px] font-semibold text-primary underline"
          >
            {isSplit ? "Single mode se collect karo" : "Multiple modes mein split karo"}
          </button>
        </div>

        {!isSplit ? (
          <div className="flex gap-2">
            {modes.map((m) => (
              <button
                key={m.code}
                onClick={() => setMode(m.code)}
                className={cn(
                  "flex-1 rounded-lg py-2.5 text-sm font-semibold border",
                  mode === m.code ? "bg-primary text-primary-foreground border-primary" : "bg-surface text-foreground border-border",
                )}
              >
                {m.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="space-y-2">
            {splitRows.map((row, i) => (
              <div key={i} className="flex gap-2">
                <select
                  value={row.mode}
                  onChange={(e) => setSplitRows((rows) => rows.map((r, ri) => (ri === i ? { ...r, mode: e.target.value } : r)))}
                  className="w-28 rounded-lg bg-surface border border-input px-2 py-2.5 text-sm shrink-0"
                >
                  {modes.map((m) => <option key={m.code} value={m.code}>{m.label}</option>)}
                </select>
                <input
                  inputMode="numeric"
                  placeholder="Amount"
                  value={row.amount}
                  onChange={(e) => {
                    const v = e.target.value.replace(/\D/g, "");
                    setSplitRows((rows) => rows.map((r, ri) => (ri === i ? { ...r, amount: v } : r)));
                  }}
                  className="flex-1 min-w-0 rounded-lg bg-surface border border-input px-3 py-2.5 text-sm"
                />
                {splitRows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setSplitRows((rows) => rows.filter((_, ri) => ri !== i))}
                    className="shrink-0 h-10 w-10 grid place-items-center rounded-lg bg-muted"
                    aria-label="Remove row"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            ))}
            <button
              type="button"
              onClick={() => setSplitRows((rows) => [...rows, { mode: modes[0]?.code ?? "CASH", amount: "" }])}
              className="w-full rounded-lg border border-dashed border-border py-2 text-xs font-semibold text-muted-foreground inline-flex items-center justify-center gap-1"
            >
              <Plus className="h-3.5 w-3.5" /> Aur ek mode add karo
            </button>
            <div className={cn("text-[11px] font-semibold text-right", splitTotal === received ? "text-success" : "text-destructive")}>
              Split total: ₹{splitTotal.toLocaleString("en-IN")} / ₹{received.toLocaleString("en-IN")} received
            </div>
          </div>
        )}
      </div>

      {balance > 0 && (
        <div className="mt-4 rounded-lg bg-accent/20 border border-accent/40 p-3 text-xs text-accent-foreground">
          ⚠ Partial payment — ₹{balance} balance due. Visit "Pay Due" mein rahega.
        </div>
      )}
      {balance > 0 && !canPartial && (
        <div className="mt-2 rounded-lg bg-destructive/10 border border-destructive/30 p-3 text-xs text-destructive font-semibold">
          Aapke paas partial payment save karne ki permission nahi hai. Poora amount collect karo ya Owner/Doctor ko bulao.
        </div>
      )}

      <button
        onClick={doCollect}
        disabled={busy || (balance > 0 && !canPartial) || (isSplit && received > 0 && !splitValid)}
        className="mt-5 w-full rounded-xl bg-success text-success-foreground py-3.5 text-sm font-bold disabled:opacity-60"
      >
        {busy ? "Saving…" : balance === 0 ? "Collect Payment" : "Save Partial Payment"}
      </button>
    </MobileShell>
  );
}
