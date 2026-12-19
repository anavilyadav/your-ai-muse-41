import { rankMedicineNames } from "./medicineSearch";
import { closureFor, closureBlocksTime, filterTimesForClosure, type ClinicClosure } from "./clinicClosures";
import { supabase, today, istNow } from "./supabase";
import { sendWhatsApp } from "./whatsapp";
import { cardFilterGroup, sortPatients, type PatientSort } from "./patientSearch";

// ---------- Read failures must be LOUD, not empty ----------
// Every read in this file used to do `if (error) return []`, which made a
// permission denial, an expired session or a dropped network call render
// exactly like "there is genuinely nothing here". On a clinic screen that
// means an empty queue nobody questions, ₹0 outstanding nobody chases, and
// a revenue report that silently under-reports a real day's takings.
// Reads now throw; React Query turns that into `isError` and the screen
// shows "Couldn't load — Retry" instead of a plausible-looking blank.
export class DataLoadError extends Error {
  readonly code: string | null;
  readonly detail: string | null;
  constructor(message: string, code: string | null, detail: string | null) {
    super(message);
    this.name = "DataLoadError";
    this.code = code;
    this.detail = detail;
  }
}

interface SupabaseishError {
  message?: string | null;
  code?: string | null;
  details?: string | null;
  hint?: string | null;
}

export function dataLoadError(error: unknown): DataLoadError {
  const e = (error ?? {}) as SupabaseishError;
  const code = e.code ?? null;
  const detail = e.message ?? null;
  // Map the handful of codes staff can actually act on; everything else
  // gets the generic retry wording plus the raw message for the console.
  let message = "Data load nahi ho paaya. Dobara try karein.";
  if (code === "42501" || code === "PGRST301") {
    message = "Is data ka access nahi hai. Dobara login karke try karein.";
  } else if (code === "PGRST116") {
    message = "Record nahi mila.";
  } else if (detail && /fetch|network|timeout/i.test(detail)) {
    message = "Network problem. Connection check karke retry karein.";
  }
  if (detail) console.error("[db] read failed:", code ?? "-", detail);
  return new DataLoadError(message, code, detail);
}

// Safe to show to staff — never leaks a raw Postgres string into the UI.
export function readErrorMessage(error: unknown): string {
  if (error instanceof DataLoadError) return error.message;
  return "Data load nahi ho paaya. Dobara try karein.";
}

// ---------- Types (loose — matches DB shape) ----------
export interface DBPatient {
  id: string;
  patient_code: string | null;
  name: string;
  mobile: string;
  mobile_country_code: string;
  mobile_confirmed: boolean;
  whatsapp_country_code: string | null;
  whatsapp_number: string | null;
  whatsapp_confirmed: boolean;
  // Second reachable contact (23 Sep 2026) — e.g. a child patient's
  // Mother/Father number, distinct from the primary mobile above. Purely
  // a "staff can see and personally call/WhatsApp this too" field — NOT
  // wired into automated WhatsApp campaign sends (see migration 0078).
  secondary_mobile: string | null;
  secondary_mobile_country_code: string;
  secondary_mobile_label: string | null;
  secondary_mobile_confirmed: boolean;
  age: number | null;
  gender: string | null;
  blood_group: string | null;
  city: string | null;
  pincode: string | null;
  address: string | null;
  primary_disease: string | null;
  wa_consent: boolean;
  // Independent of wa_consent — a patient can be fine with a follow-up
  // call but not want WhatsApp, or vice versa. Defaults true (see
  // migration 0079) since the app always called every patient with no
  // opt-out until this existed.
  call_consent: boolean;
  is_online?: boolean; // consults online (video / online follow-up)
  uses_courier?: boolean; // gets medicine by courier
  dob: string | null;
  anniversary_date: string | null;
  profession: string | null;
  annual_income: number | null;
  card_series: string | null;
  card_number: string | null;
  card_register: string | null;
  // Earlier card numbers ("A-57-39") after the 7-8 yearly re-numbering (0112).
  old_cards?: string[] | null;
  branch: string;
  lifetime_visits: number;
  lifetime_revenue: number;
  current_balance: number;
  last_visit_date: string | null;
  family_group_id: string | null;
  family_relationship: string | null;
  photo_url: string | null;
  pending_recase?: boolean;
  recase_note?: string | null;
}

export interface DBVisit {
  id: string;
  /** When reception marked the patient as arrived (queue "Arrived"). */
  arrived_at?: string | null;
  patient_id: string;
  visit_date: string;
  visit_type: string;
  visit_status: string;
  token_number: string | null;
  branch: string;
  chief_complaint: string | null;
  doctor_notes: string | null;
  // Migration 0055 — the Case-DR's structured history (generals/mentals/
  // modalities/etc) used to be written into `doctor_notes`, the SAME
  // column the prescribing doctor's own free-text follow-up notes also
  // read from, edited, and saved back into on the Rx screen. Last write
  // won; a prescribing doctor's routine note-save could silently erase
  // real case-taking history with no version check. Now a separate
  // column, written only by saveCaseNotes, read-only everywhere else.
  case_notes: string | null;
  next_visit_date: string | null;
  created_at: string;
  // Set at Case-DR time (doctor.case.form.$token.tsx) -- were already
  // coming through fetchVisit()'s select("*") at runtime, just not typed
  // here, which is why the prescribing screen never rendered them (audit
  // 03 Aug 2026: "photo upload ki thi, doctor prescribing mein nahi
  // dikh rahi").
  case_photo_url?: string | null;
  tongue_photo_url?: string | null;
  reports_photo_url?: string | null;
  // Several photos per slot (0111, 30 Oct 2026); the single column above is
  // always the first of these.
  case_photo_urls?: string[] | null;
  tongue_photo_urls?: string[] | null;
  reports_photo_urls?: string[] | null;
  // Rx Autosave (03 Aug 2026 backlog item B) -- migration 0022. Whole draft
  // written as one JSON blob (rows/notes/next-visit/etc), cleared to null
  // by submit_prescription_atomic() the moment the Rx is actually submitted.
  // Undefined-safe: on a pre-migration DB this key just won't be present
  // in the row and every read below already treats that as "no draft".
  rx_draft?: RxDraft | null;
  // Recase (18 Sep 2026) — needs_recase is set at check-in time when the
  // patient carried a pending_recase flag from a prior "Recase Next Time";
  // it forces this visit through case-taking again instead of the usual
  // follow-up shortcut straight to Rx. recased_at/recase_reason are set by
  // "Recase Now" on a visit already at the Rx screen.
  needs_recase?: boolean;
  recased_at?: string | null;
  recase_reason?: string | null;
}

export interface DBPrescription {
  id: string;
  visit_id: string;
  patient_id: string;
  medicine_name: string;
  potency: string | null;
  dose: string | null;
  frequency: string | null;
  duration_days: number | null;
  is_slx: boolean;
  start_offset_days?: number | null;
  remarks: string | null;
  created_at: string;
}

// ---------- Patient registration ----------
// Used only by the legacy fallback path (register_patient_with_visit RPC
// missing) and by bulk import. Both used to guess the next number from a
// single count() read -- if a live registration and a bulk import (or two
// imports) landed at the same moment, they could compute the same
// patient_code (audit P0-3 remainder, the "bulk-import path not touched"
// part). next_patient_codes() reserves numbers from a real Postgres
// sequence, which is atomic under concurrency by construction -- no row
// locking needed. Falls back to the old (racy) approach only until that
// SQL migration is run, same not-hard-fail pattern as the RPC above.
export async function nextPatientCode(): Promise<string> {
  const { data, error } = await supabase.rpc("next_patient_codes", { p_count: 1 });
  if (!error && Array.isArray(data) && data[0]) return data[0] as string;
  logDegradedModeAlert("next_patient_codes");
  const { count } = await supabase.from("patients").select("id", { count: "exact", head: true });
  return `YHC-${1000 + (count ?? 0) + 1}`;
}

export async function nextTokenForToday(branch: string): Promise<string> {
  // Was a plain count()+1 — same race class as the old patient_code bug
  // (audit finding, re-audit 29 Jul): two simultaneous registrations at
  // the same branch could compute the same token (T-05, T-05). Now an
  // atomic RPC (a real per-branch-per-day counter row, incremented with
  // ON CONFLICT ... DO UPDATE, which Postgres serializes safely).
  // Falls back to the old racy count() only until that SQL is run.
  const { data, error } = await supabase.rpc("next_token_for_day", { p_branch: branch, p_date: today() });
  if (!error && typeof data === "string") return data;
  logDegradedModeAlert("next_token_for_day", { branch });

  const { count } = await supabase
    .from("visits")
    .select("id", { count: "exact", head: true })
    .eq("visit_date", today())
    .eq("branch", branch);
  const n = (count ?? 0) + 1;
  return `T-${String(n).padStart(2, "0")}`;
}

// ---------- International phone number handling ----------
// ---------- Lead → Patient auto-conversion ----------
// "Converted" used to be a manual status label only — nothing actually
// linked the lead to the patient record it became, so nurture messages
// had no way to know to stop. This closes that gap: whenever a patient
// registers, any lead sitting on the same mobile number gets flipped and
// linked automatically. Best-effort — a lead-matching hiccup must never
// block a real registration that already succeeded.
export async function autoConvertMatchingLead(patientId: string, mobile: string, mobileCountryCode?: string | null): Promise<void> {
  // Phase 1 #6 — +91 prefix mismatch guard. The leads table has no
  // mobile_country_code column at all: every lead in it (JustDial,
  // manual entry, bulk import) is implicitly assumed to be a +91 Indian
  // 10-digit number. Matching purely on the raw digits, with no country
  // check, risks converting an unrelated lead that happens to share the
  // same 10 digits under a different country code. The register.tsx
  // caller already guarded this at the call site (only calls for +91
  // patients) — moved the guard IN here too so it's structurally
  // guaranteed even if a future caller (e.g. the returning-patient
  // check-in flow) forgets to check first.
  if (mobileCountryCode && mobileCountryCode !== "+91") return;
  try {
    const { error } = await supabase
      .from("leads")
      .update({ status: "CONVERTED", converted_patient_id: patientId, converted_at: new Date().toISOString() })
      .eq("mobile", mobile)
      .neq("status", "CONVERTED");
    if (error) console.error("autoConvertMatchingLead failed:", error.message);
  } catch (e: any) {
    console.error("autoConvertMatchingLead threw:", e?.message ?? e);
  }
}

// ---------- Returning patient check-in ----------
// Until now the ONLY way to create a visit was createPatientWithVisit,
// which also creates a brand-new patient — so a returning patient hit a
// dead-end "already registered" block with no way forward. This is the
// missing other half: find the existing patient, create just a new visit
// for them (no duplicate patient record), and since they've now actually
// walked in, resolve any pending follow-ups for them automatically so
// reminders don't keep going out to someone who's already here.
export interface MobileMatch {
  id: string; name: string; mobile: string; patient_code: string | null;
  card_series: string | null; card_register: string | null; card_number: string | null;
  mobile_confirmed: boolean; whatsapp_confirmed: boolean; whatsapp_number: string | null;
  last_visit_date: string | null;
}

// Every patient on this number — families share one phone (258 numbers
// cover 553 patients, Oct 2026). This was a single-row lookup, which
// errored on a shared number and left Reception with no Check-In button
// at all for anyone in such a family.
export async function findPatientsByMobile(mobile: string, countryCode: string = "+91"): Promise<MobileMatch[]> {
  const { data, error } = await supabase
    .from("patients")
    .select("id, name, mobile, patient_code, card_series, card_register, card_number, mobile_confirmed, whatsapp_confirmed, whatsapp_number, last_visit_date")
    .eq("mobile", mobile)
    .eq("mobile_country_code", countryCode)
    .eq("is_deleted", false)
    .order("last_visit_date", { ascending: false, nullsFirst: false })
    .limit(20);
  // Live-typing hint, not a hard gate: a failed lookup must not look like
  // "no such patient", so it's at least logged.
  if (error) console.error("findPatientsByMobile failed:", error.message);
  return (data ?? []) as MobileMatch[];
}

export async function checkInExistingPatient(input: {
  patient_id: string;
  branch: "BAJAJ_NAGAR" | "JAGATPURA";
  chief_complaint?: string;
  case_channel?: "WALK_IN" | "ONLINE";
  // Backfill mode — see the matching field on createPatientWithVisit.
  visit_date?: string;
}): Promise<{ visit: DBVisit }> {
  // Token generation + visit insert + lifetime_visits bump + follow-up
  // closure all happen inside one Postgres function now — this was the
  // one live (non-fallback) path still generating T-XX tokens with a
  // plain client-side count()+1, so two simultaneous check-ins at the
  // same branch could land on the same token number.
  if (input.visit_date && input.visit_date !== today()) {
    // Backfilling a day that's already in the app doubles the visit and
    // the patient's visit count — found 22 Oct 2026: 26 of 44 backfilled
    // visits for 1–5 Oct already existed.
    const { data: existing, error: dupErr } = await supabase
      .from("visits")
      .select("id, created_at")
      .eq("patient_id", input.patient_id)
      .eq("visit_date", input.visit_date)
      .eq("is_deleted", false)
      .limit(1);
    if (dupErr) throw dupErr;
    if (existing && existing.length > 0) {
      const when = new Date(existing[0].created_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
      throw new Error(`Is patient ki ${input.visit_date} ki visit app me pehle se hai (${when} ko daali gayi thi) — dobara entry ki zaroorat nahi.`);
    }
  }
  const { data, error } = await supabase.rpc("check_in_existing_patient_atomic", {
    p_patient_id: input.patient_id,
    p_branch: input.branch,
    p_chief_complaint: input.chief_complaint ?? null,
    p_visit_date: input.visit_date || today(),
  });
  const isBackfill = !!input.visit_date && input.visit_date !== today();
  if (!error && data) {
    let visit = data as DBVisit;
    if (input.case_channel === "ONLINE") {
      // FIXED 06 Aug: was writing visit_type="ONLINE" — visits_visit_type_check
      // only allows OPD/FOLLOWUP/VIDEO/DELIVERY, so this UPDATE has been
      // silently failing (error wasn't even checked here) on every online
      // check-in. Effect: every video consultation kept whatever visit_type
      // the RPC set by default (OPD), so feeKindForVisit() never classified
      // it as ONLINE and it got billed the wrong fee. "ONLINE" stays the
      // app-level case_channel value (that's just this function's own
      // parameter contract, not a DB value) — only the DB write changes.
      const { data: updatedVisit, error: onlineErr } = await supabase
        .from("visits")
        .update({ visit_type: "VIDEO" })
        .eq("id", visit.id)
        .select("*")
        .maybeSingle();
      if (onlineErr) console.error("Marking visit as VIDEO failed:", onlineErr.message);
      if (updatedVisit) visit = updatedVisit as DBVisit;
    }
    if (isBackfill) {
      // See the matching comment on createPatientWithVisit — a backfilled
      // check-in already happened in real life, so it must not show up as
      // "waiting" in today's live queues.
      const { data: doneVisit, error: doneErr } = await supabase
        .from("visits")
        .update({ visit_status: "DONE" })
        .eq("id", visit.id)
        .select("*")
        .maybeSingle();
      if (doneErr) console.error("Marking backfilled check-in as DONE failed:", doneErr.message);
      if (doneVisit) visit = doneVisit as DBVisit;
    }
    return { visit };
  }
  // Fall back to the old approach only if the RPC isn't deployed yet
  // (SQL migration not run) — check-in must never hard-fail just because
  // a migration is pending. Same pattern as createPatientWithVisit.
  const isMissingFunction = error?.code === "42883" || /function .* does not exist/i.test(error?.message ?? "");
  if (!isMissingFunction) throw error ?? new Error("Check-in fail hua");
  logDegradedModeAlert("check_in_existing_patient_atomic", { patient_id: input.patient_id });
  return checkInExistingPatientLegacy(input);
}

async function checkInExistingPatientLegacy(input: {
  patient_id: string;
  branch: "BAJAJ_NAGAR" | "JAGATPURA";
  chief_complaint?: string;
  case_channel?: "WALK_IN" | "ONLINE";
  visit_date?: string;
}): Promise<{ visit: DBVisit }> {
  const legacyVisitDate = input.visit_date || today();
  const token = legacyVisitDate === today()
    ? await nextTokenForToday(input.branch)
    : `T-${String(((await supabase.from("visits").select("id", { count: "exact", head: true }).eq("visit_date", legacyVisitDate).eq("branch", input.branch)).count ?? 0) + 1).padStart(2, "0")}`;
  const { data: v, error: ve } = await supabase
    .from("visits")
    .insert({
      patient_id: input.patient_id,
      visit_date: legacyVisitDate,
      visit_type: input.case_channel === "ONLINE" ? "VIDEO" : "OPD", // FIXED 06 Aug — visits_visit_type_check has no "ONLINE"
      visit_status: legacyVisitDate === today() ? "REGISTERED" : "DONE",
      token_number: token,
      branch: input.branch,
      chief_complaint: input.chief_complaint ?? null,
    })
    .select("*")
    .maybeSingle();
  if (ve || !v) throw ve ?? new Error("Failed to create visit");

  // Best-effort — a visit was already created successfully above, so a
  // hiccup in either of these must never surface as a check-in failure.
  try {
    const { data: p } = await supabase.from("patients").select("lifetime_visits").eq("id", input.patient_id).maybeSingle();
    await supabase.from("patients").update({ lifetime_visits: (p?.lifetime_visits ?? 0) + 1 }).eq("id", input.patient_id);
  } catch (e: any) {
    console.error("checkInExistingPatientLegacy: lifetime_visits bump failed:", e?.message ?? e);
  }
  try {
    // Item #8: patient is physically here now, so any reminder still
    // pending for them is moot — stop it from firing later today.
    await supabase.from("followups").update({ status: "DONE" }).eq("patient_id", input.patient_id).eq("status", "PENDING");
  } catch (e: any) {
    console.error("checkInExistingPatientLegacy: followup closure failed:", e?.message ?? e);
  }

  return { visit: v as DBVisit };
}

// India (+91) stays exactly as before — AiSensy already auto-prepends 91
// for a bare 10-digit number, and that's live/working, so we don't touch
// it. Any other country code gets the digits prefixed explicitly, since
// AiSensy has no way to guess a non-Indian country from local digits alone.
export function buildWhatsAppDestination(countryCode: string | null | undefined, localNumber: string | null | undefined): string {
  const cc = (countryCode || "+91").replace(/\D/g, "");
  const digits = (localNumber || "").replace(/\D/g, "");
  if (!digits) return "";
  return cc === "91" ? digits : cc + digits;
}

// Picks WhatsApp number if the patient gave a separate one, else falls
// back to their mobile — this is the single place every send should go
// through so registration, reminders, follow-ups etc. all agree.
//
// This is for AiSensy's API ONLY. Do not reuse it for a wa.me link — see
// patientWaMeNumber below.
export function patientWhatsAppTarget(p: {
  mobile: string;
  mobile_country_code?: string | null;
  whatsapp_number?: string | null;
  whatsapp_country_code?: string | null;
}): string {
  if (p.whatsapp_number) {
    return buildWhatsAppDestination(p.whatsapp_country_code || p.mobile_country_code, p.whatsapp_number);
  }
  return buildWhatsAppDestination(p.mobile_country_code, p.mobile);
}

// wa.me deep links (12 Aug 2026) — unlike buildWhatsAppDestination above,
// which deliberately omits "91" because AiSensy's API auto-prepends it
// itself, wa.me needs the full number with country code every time. The
// patient detail page's WhatsApp button was reusing patientWhatsAppTarget
// and sending bare 10-digit numbers for Indian patients (the vast
// majority) — wa.me can't resolve that, so it opened WhatsApp with "user
// not found" even for real, existing contacts. Every other wa.me link in
// the app already hardcodes "91" for this reason; this is the same fix,
// generalized to also respect a patient's separate WhatsApp number/country
// code the way patientWhatsAppTarget does.
export function patientWaMeNumber(p: {
  mobile: string;
  mobile_country_code?: string | null;
  whatsapp_number?: string | null;
  whatsapp_country_code?: string | null;
}): string {
  const cc = ((p.whatsapp_number ? p.whatsapp_country_code : null) || p.mobile_country_code || "+91").replace(/\D/g, "");
  const digits = ((p.whatsapp_number || p.mobile) ?? "").replace(/\D/g, "");
  if (!digits) return "";
  return cc + digits;
}

// Same wa.me full-number shape as patientWaMeNumber, for the OTHER
// contact (secondary_mobile) — a distinct person (e.g. a child patient's
// mother/father), not a fallback for the patient's own number.
export function secondaryWaMeNumber(p: { secondary_mobile: string | null; secondary_mobile_country_code?: string | null }): string {
  const digits = (p.secondary_mobile ?? "").replace(/\D/g, "");
  if (!digits) return "";
  const cc = (p.secondary_mobile_country_code || "+91").replace(/\D/g, "");
  return cc + digits;
}

// Card numbers are kept the way the paper registers print them: series in
// capitals, register and number zero-padded to 2 digits ("4" -> "04",
// "26a" -> "26A"), so a typed card matches the imported ones exactly.
export function normalizeCardParts(series: string, register: string, number: string) {
  const pad = (digits: string) => (digits.length === 0 ? digits : digits.padStart(2, "0"));
  const num = number.trim().toUpperCase().replace(/\s+/g, "");
  const m = num.match(/^(\d+)([A-Z]?)$/);
  return {
    series: series.trim().toUpperCase().replace(/\s+/g, ""),
    register: /^\d+$/.test(register.trim()) ? pad(register.trim()) : register.trim(),
    number: m ? pad(m[1]) + m[2] : num,
  };
}

// Saves a card typed at registration as its own write, after the patient
// exists — a failure here is logged and never undoes the registration.
async function saveNewPatientCard(
  patient: DBPatient,
  input: { card_series?: string; card_register?: string; card_number?: string },
): Promise<DBPatient> {
  if (!input.card_series && !input.card_register && !input.card_number) return patient;
  const c = normalizeCardParts(input.card_series ?? "", input.card_register ?? "", input.card_number ?? "");
  const { data, error } = await supabase
    .from("patients")
    .update({ card_series: c.series || null, card_register: c.register, card_number: c.number || null })
    .eq("id", patient.id)
    .select("*")
    .maybeSingle();
  if (error) console.error("card number save failed:", error.message);
  return (data as DBPatient | null) ?? patient;
}

export async function createPatientWithVisit(input: {
  name: string;
  mobile: string;
  mobile_country_code?: string;
  mobile_confirmed?: boolean;
  whatsapp_country_code?: string;
  whatsapp_number?: string;
  whatsapp_confirmed?: boolean;
  age?: number;
  gender?: string;
  blood_group?: string;
  city?: string;
  address?: string;
  pincode?: string;
  primary_disease?: string;
  wa_consent: boolean;
  dob?: string;
  anniversary_date?: string;
  profession?: string;
  annual_income?: number;
  branch: "BAJAJ_NAGAR" | "JAGATPURA";
  chief_complaint?: string;
  // Online-case tracking (Dr. Yadav, 29 Jul 2026) — was entirely
  // paper-based before, which is exactly why cases went missing for
  // 10-20 days. Defaults to walk-in so every existing caller keeps
  // working unchanged.
  case_channel?: "WALK_IN" | "ONLINE";
  // TASK 5 — where this patient came from (Walk-in, Referral, JustDial, ...).
  lead_source?: string;
  // #14 offline register — caller generates one key per registration
  // attempt (see src/lib/offlineQueue.ts) and reuses it across every retry
  // of that same submission, so a network blip that retries the request
  // can never create a second, duplicate patient.
  idempotency_key?: string;
  // Backfill mode (Owner-gated "Purani Tareekh Se Entry" toggle, 23 Sep
  // 2026) — lets staff catch up real historical patients one at a time
  // through this same form instead of another CSV import, by picking the
  // real visit date instead of always today. Only meaningful when it's
  // actually in the past; a same-day value behaves exactly like omitting
  // it. See the DONE-status follow-up write below for why this can't just
  // be "pass a different date and nothing else changes."
  visit_date?: string;
  // Paper card number (Series-Register-Number, e.g. B-78-50) typed at
  // registration. Optional so a registration is never blocked for want of it.
  card_series?: string;
  card_register?: string;
  card_number?: string;
  // Back-dated entry whose consultation has NOT happened yet (the patient
  // paid in advance and is still waiting): the visit stays pending instead
  // of being closed as DONE, and the payment is recorded as an advance.
  keep_pending?: boolean;
}, payment?: Omit<Parameters<typeof collectPayment>[0], "visit_id" | "patient_id">): Promise<{
  patient: DBPatient;
  visit: DBVisit;
  /** Present when `payment` was given: collected here, before a back-dated visit is closed. */
  payment?: { collected: boolean; error: string | null };
}> {
  // Both inserts (patient + visit) happen inside one Postgres function
  // call, which runs as a single transaction — if either insert fails,
  // Postgres rolls back everything automatically. No phantom-patient
  // window can occur, even momentarily, unlike doing the two inserts
  // separately from the client.
  const { data, error } = await supabase.rpc("register_patient_with_visit", {
    p_name: input.name,
    p_mobile: input.mobile,
    p_age: input.age ?? null,
    p_gender: input.gender ?? null,
    p_blood_group: input.blood_group ?? null,
    p_city: input.city ?? null,
    p_pincode: input.pincode ?? null,
    p_primary_disease: input.primary_disease ?? null,
    p_wa_consent: input.wa_consent,
    p_branch: input.branch,
    p_chief_complaint: input.chief_complaint ?? null,
    p_visit_date: input.visit_date || today(),
    p_idempotency_key: input.idempotency_key ?? null,
  });
  const isBackfill = !!input.visit_date && input.visit_date !== today();
  if (!error && data) {
    let patient = data.patient as DBPatient;
    // The atomic RPC doesn't know about these newer columns yet (it's a
    // deployed Postgres function — changing it blind is riskier than one
    // small follow-up write). Only fires when there's actually something
    // non-default to save, so the common case with none of this filled
    // in does zero extra work.
    const hasExtra =
      (input.mobile_country_code && input.mobile_country_code !== "+91") ||
      input.whatsapp_number || input.dob || input.anniversary_date ||
      input.profession || input.annual_income != null || input.address ||
      input.mobile_confirmed || input.whatsapp_confirmed;
    if (hasExtra) {
      const { data: updated } = await supabase
        .from("patients")
        .update({
          mobile_country_code: input.mobile_country_code || "+91",
          mobile_confirmed: input.mobile_confirmed ?? false,
          whatsapp_country_code: input.whatsapp_number ? input.whatsapp_country_code || null : null,
          whatsapp_number: input.whatsapp_number || null,
          whatsapp_confirmed: input.whatsapp_number ? (input.whatsapp_confirmed ?? false) : (input.mobile_confirmed ?? false),
          address: input.address || null,
          dob: input.dob || null,
          anniversary_date: input.anniversary_date || null,
          profession: input.profession || null,
          annual_income: input.annual_income ?? null,
        })
        .eq("id", patient.id)
        .select("*")
        .maybeSingle();
      if (updated) patient = updated as DBPatient;
    }
    patient = await saveNewPatientCard(patient, input);
    // TASK 5 — kept as its own write on purpose: lead_source only exists
    // after migration 0018, and folding it into the block above would make
    // an un-migrated DB reject the whole update and silently lose the
    // WhatsApp/DOB/profession fields too.
    if (input.lead_source) {
      const { data: srcUpdated, error: srcErr } = await supabase
        .from("patients")
        .update({ lead_source: input.lead_source })
        .eq("id", patient.id)
        .select("*")
        .maybeSingle();
      if (srcErr) console.error("lead_source save failed (migration 0018 pending?):", srcErr.message);
      if (srcUpdated) patient = srcUpdated as DBPatient;
    }

    let visit = data.visit as DBVisit;
    if (input.case_channel === "ONLINE") {
      // FIXED 06 Aug — see checkInExistingPatient's identical fix for the
      // full explanation: DB constraint has no "ONLINE", only "VIDEO".
      const { data: updatedVisit, error: onlineErr } = await supabase
        .from("visits")
        .update({ visit_type: "VIDEO" })
        .eq("id", visit.id)
        .select("*")
        .maybeSingle();
      if (onlineErr) console.error("Marking visit as VIDEO failed:", onlineErr.message);
      if (updatedVisit) visit = updatedVisit as DBVisit;
    }
    // Registration payment is taken BEFORE a back-dated visit is closed:
    // collect_payment_atomic refuses a visit that is already DONE, so with
    // the payment taken afterwards (as register.tsx used to) every
    // "Purani Tareekh Se Entry" patient was saved with ₹0 — the fee they
    // really paid on that day was never recorded (Dr. Yadav, 23 Oct 2026).
    let paymentResult: { collected: boolean; error: string | null } | undefined;
    if (payment && payment.amount_received > 0) {
      try {
        await collectPayment({ visit_id: visit.id, patient_id: patient.id, ...payment });
        if (input.keep_pending) {
          await supabase.from("payments").update({ is_advance: true }).eq("visit_id", visit.id);
        }
        paymentResult = { collected: true, error: null };
      } catch (e: any) {
        console.error("Inline payment collection failed:", e?.message ?? e);
        paymentResult = { collected: false, error: e?.message ?? String(e) };
      }
    }
    if (isBackfill && !input.keep_pending) {
      // A backfilled historical visit already happened in real life —
      // leaving it as REGISTERED would surface it in today's live
      // Reception/Doctor/Pharmacy queues (fetchTodayQueue shows any
      // non-DONE visit from the last 30 days, not just today's), mixing a
      // resolved past-day patient in with real walk-ins. Matches exactly
      // how the CSV Visit History import already treats every row
      // (visit_status: "DONE" — see commitVisitHistoryImport).
      const { data: doneVisit, error: doneErr } = await supabase
        .from("visits")
        .update({ visit_status: "DONE" })
        .eq("id", visit.id)
        .select("*")
        .maybeSingle();
      if (doneErr) console.error("Marking backfilled visit as DONE failed:", doneErr.message);
      if (doneVisit) visit = doneVisit as DBVisit;
    }
    return { patient, visit, payment: paymentResult };
  }
  // Fall back to the old two-step approach if the RPC isn't deployed yet
  // (SQL migration not run) — registration must never hard-fail just
  // because a database migration is pending. Postgres error 42883 =
  // "function does not exist"; PostgREST surfaces this distinctly, so we
  // only silently fall back for that specific case and still throw for
  // any other (real) RPC error.
  const isMissingFunction = error?.code === "42883" || /function .* does not exist/i.test(error?.message ?? "");
  if (!isMissingFunction) throw error ?? new Error("Registration fail hui");
  logDegradedModeAlert("register_patient_with_visit", { mobile: input.mobile });
  const legacy = await createPatientWithVisitLegacy(input);
  legacy.patient = await saveNewPatientCard(legacy.patient, input);
  if (input.lead_source) {
    // Best-effort, same reasoning as the atomic path above.
    const { data: srcUpdated, error: srcErr } = await supabase
      .from("patients")
      .update({ lead_source: input.lead_source })
      .eq("id", legacy.patient.id)
      .select("*")
      .maybeSingle();
    if (srcErr) console.error("lead_source save failed (migration 0018 pending?):", srcErr.message);
    if (srcUpdated) legacy.patient = srcUpdated as DBPatient;
  }
  return legacy;

}

async function createPatientWithVisitLegacy(input: {
  name: string;
  mobile: string;
  mobile_country_code?: string;
  mobile_confirmed?: boolean;
  whatsapp_country_code?: string;
  whatsapp_number?: string;
  whatsapp_confirmed?: boolean;
  age?: number;
  gender?: string;
  blood_group?: string;
  city?: string;
  address?: string;
  pincode?: string;
  primary_disease?: string;
  wa_consent: boolean;
  dob?: string;
  anniversary_date?: string;
  profession?: string;
  annual_income?: number;
  branch: "BAJAJ_NAGAR" | "JAGATPURA";
  chief_complaint?: string;
  case_channel?: "WALK_IN" | "ONLINE";
  visit_date?: string;
}) {
  const code = await nextPatientCode();
  const legacyVisitDate = input.visit_date || today();
  // nextTokenForToday is hardcoded to today's date — fine for the common
  // case, but a backfilled visit needs its token scoped to ITS OWN date
  // (matches register_patient_with_visit's own p_visit_date-scoped count),
  // not mixed into today's real counter.
  const token = legacyVisitDate === today()
    ? await nextTokenForToday(input.branch)
    : `T-${String(((await supabase.from("visits").select("id", { count: "exact", head: true }).eq("visit_date", legacyVisitDate).eq("branch", input.branch)).count ?? 0) + 1).padStart(2, "0")}`;
  const { data: p, error: pe } = await supabase
    .from("patients")
    .insert({
      patient_code: code,
      name: input.name,
      mobile: input.mobile,
      mobile_country_code: input.mobile_country_code || "+91",
      mobile_confirmed: input.mobile_confirmed ?? false,
      whatsapp_country_code: input.whatsapp_number ? input.whatsapp_country_code || null : null,
      whatsapp_number: input.whatsapp_number || null,
      whatsapp_confirmed: input.whatsapp_number ? (input.whatsapp_confirmed ?? false) : (input.mobile_confirmed ?? false),
      dob: input.dob || null,
      anniversary_date: input.anniversary_date || null,
      profession: input.profession || null,
      annual_income: input.annual_income ?? null,
      age: input.age ?? null,
      gender: input.gender ?? null,
      blood_group: input.blood_group ?? null,
      city: input.city ?? null,
      pincode: input.pincode ?? null,
      address: input.address ?? null,
      primary_disease: input.primary_disease ?? null,
      wa_consent: input.wa_consent,
      branch: input.branch,
      lifetime_visits: 1,
    })
    .select("*")
    .maybeSingle();
  if (pe || !p) throw pe ?? new Error("Failed to create patient");

  const { data: v, error: ve } = await supabase
    .from("visits")
    .insert({
      patient_id: p.id,
      visit_date: legacyVisitDate,
      visit_type: input.case_channel === "ONLINE" ? "VIDEO" : "OPD", // FIXED 06 Aug — visits_visit_type_check has no "ONLINE"
      // A backfilled historical visit is already resolved in real life —
      // see the matching comment on the primary (non-legacy) path.
      visit_status: legacyVisitDate === today() ? "REGISTERED" : "DONE",
      token_number: token,
      branch: input.branch,
      chief_complaint: input.chief_complaint ?? null,
    })
    .select("*")
    .maybeSingle();
  if (ve || !v) {
    // Best-effort cleanup — this is the fallback path used only when the
    // atomic RPC isn't available yet.
    await supabase.from("patients").delete().eq("id", p.id);
    throw ve ?? new Error("Failed to create visit");
  }

  return { patient: p as DBPatient, visit: v as DBVisit };
}

export async function isDuplicateMobile(mobile: string, countryCode: string = "+91", excludePatientId?: string): Promise<boolean> {
  // India stays strict at exactly 10 digits (unchanged behavior). Other
  // countries vary in length, so we just require a plausible minimum
  // instead of guessing an exact digit count per country.
  const minLen = countryCode === "+91" ? 10 : 4;
  if (mobile.length < minLen) return false;
  // Same local number under a different country code is NOT a duplicate
  // (e.g. India +91 98765... vs UK +44 98765... are different people) —
  // scoping by both columns avoids false "already registered" warnings.
  let q = supabase
    .from("patients")
    .select("id", { count: "exact", head: true })
    .eq("mobile", mobile)
    .eq("mobile_country_code", countryCode);
  if (excludePatientId) q = q.neq("id", excludePatientId);
  // RF-09: was `const { count } = await q`, ignoring `error` entirely — on a
  // failed query `count` comes back null/undefined, so `(count ?? 0) > 0`
  // silently resolved to "not a duplicate." There's no DB-level unique
  // constraint on mobile (verified live), so this check is the only thing
  // stopping a true duplicate patient from being created — failing open on
  // a transient error meant staff got zero warning. Throw instead so both
  // call sites can catch it and tell staff the check itself failed.
  const { count, error } = await q;
  if (error) throw dataLoadError(error);
  return (count ?? 0) > 0;
}

// Everything a patient might need corrected after registration — name
// (spelling mistakes are common on a real bulk-imported sheet, and staff
// who spot one shouldn't need Owner access to fix it), mobile, WhatsApp
// number, address, and the "collect once" fields in case they were
// skipped at intake. Only the fields actually passed get touched.
export async function updatePatientContactInfo(
  patientId: string,
  fields: Partial<{
    name: string;
    mobile: string;
    mobile_country_code: string;
    mobile_confirmed: boolean;
    whatsapp_country_code: string | null;
    whatsapp_number: string | null;
    whatsapp_confirmed: boolean;
    secondary_mobile: string | null;
    secondary_mobile_country_code: string;
    secondary_mobile_label: string | null;
    secondary_mobile_confirmed: boolean;
    wa_consent: boolean;
    call_consent: boolean;
    address: string;
    city: string;
    pincode: string;
    dob: string | null;
    anniversary_date: string | null;
    profession: string | null;
    annual_income: number | null;
  }>,
): Promise<{ success: boolean; error: string | null; patient: DBPatient | null }> {
  // Block 3: registration already refuses duplicate mobiles, but this edit
  // path did not — so a correction could quietly point two patient records
  // at the same number and break every WhatsApp/lookup flow keyed on it.
  if (fields.mobile) {
    const dup = await isDuplicateMobile(
      fields.mobile,
      fields.mobile_country_code ?? "+91",
      patientId,
    );
    if (dup) {
      return { success: false, error: "Yeh mobile number kisi aur patient pe already registered hai.", patient: null };
    }
  }
  const { data, error } = await supabase
    .from("patients")
    .update(fields)
    .eq("id", patientId)
    .select("*")
    .maybeSingle();
  return { success: !error, error: error?.message ?? null, patient: (data as DBPatient) ?? null };
}


// ---------- Queue reads ----------
// IMPORTANT: this used to filter strictly on visit_date = today, which meant
// any visit not resolved the same day it was registered (e.g. an online
// case taken today with the doctor's actual consult scheduled days later)
// would silently disappear from every queue forever once the date rolled
// over — nobody would ever see it again unless they manually searched for
// the patient by name. Now: still-open visits (anything not DONE) show up
// regardless of which day they were registered, so nothing gets lost.
// Only DONE visits are date-scoped, so "today's completed count" still
// means today, not all-time.
//
// A 30-day floor is applied to the "still open" side too — a visit that's
// been stuck for over a month is already broken data (something else went
// wrong), not a realistic "carried-over case". Without this floor the
// query and the queue itself would grow without bound over the life of
// the clinic. 30 days comfortably covers the real scenario this fix was
// built for (a case taken today, doctor visit days later).
export function thirtyDaysAgo(): string {
  const d = istNow();
  d.setUTCDate(d.getUTCDate() - 30);
  return d.toISOString().slice(0, 10);
}

// Every visit dated `date` (any status, back-entered ones too) — the
// queue screen's date picker.
export async function fetchQueueForDate(date: string, branch?: string) {
  let q = supabase
    .from("visits")
    .select("*, patient:patients(*)")
    .eq("visit_date", date)
    .eq("is_deleted", false)
    .order("created_at", { ascending: true });
  if (branch) q = q.eq("branch", branch);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as (DBVisit & { patient: DBPatient })[];
}

// Light read for the Live Flow strip: only each of today's visits' token and
// stage — no patient details, so it is safe to show on every role's screen
// (Case-DR's Hidden Identity Mode included).
export async function fetchFlowToday(branch?: string) {
  let q = supabase
    .from("visits")
    .select("token_number, visit_status, created_at, arrived_at")
    .eq("visit_date", today())
    .eq("is_deleted", false)
    .order("created_at", { ascending: true })
    .limit(500);
  if (branch) q = q.eq("branch", branch);
  const { data, error } = await q;
  if (error) throw dataLoadError(error);
  return (data ?? []) as { token_number: string | null; visit_status: string; created_at: string; arrived_at: string | null }[];
}

export async function fetchTodayQueue(branch?: string) {
  let q = supabase
    .from("visits")
    .select("*, patient:patients(*)")
    .eq("is_deleted", false)
    .or(`visit_date.eq.${today()},and(visit_status.neq.DONE,visit_date.gte.${thirtyDaysAgo()})`)
    // 25 Sep 2026, Dr. Yadav: "date wise token nahi dikhte, decending order
    // me ho, date naye sabse upar baaki niche" — was created_at ascending
    // only, so a 20-day-old still-open visit sat above today's queue with
    // no date grouping at all. Newest visit_date first, token order
    // preserved within each date.
    .order("visit_date", { ascending: false })
    .order("created_at", { ascending: true });
  if (branch) q = q.eq("branch", branch);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as (DBVisit & { patient: DBPatient })[];
}


export async function fetchVisit(visitId: string) {
  const { data, error } = await supabase
    .from("visits")
    .select("*, patient:patients(*)")
    .eq("id", visitId)
    .maybeSingle();
  if (error) throw error;
  return data as (DBVisit & { patient: DBPatient }) | null;
}

// ---------- Case-DR eligibility (Junior sees Simple only, Senior sees all) ----------
export async function fetchCaseDrLevels(): Promise<Record<string, "Junior" | "Senior">> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "case_dr_levels").maybeSingle();
  // RF-22: was `console.error(...)` then falling through to `return {}` —
  // identical to the legitimate "Owner hasn't configured any levels yet"
  // empty state, so the caller (doctor.case.index.tsx) couldn't tell a real
  // fetch failure apart from "nothing configured" and defaulted every
  // Case-DR to Senior (full access, including Complex cases) either way.
  // Throwing lets the caller distinguish "error" from "genuinely empty" and
  // fail closed to Junior only for the former.
  if (error) throw dataLoadError(error);
  if (!data?.value) return {};
  try {
    return JSON.parse(data.value);
  } catch {
    return {};
  }
}

export async function saveCaseDrLevels(levels: Record<string, "Junior" | "Senior">) {
  await upsertSetting("case_dr_levels", JSON.stringify(levels));
}

const CASE_DR_SAFE_PATIENT_FIELDS = "id, name, age, gender, primary_disease, card_series, card_number, card_register, lifetime_visits";

// Same fix as fetchTodayQueue (including the 30-day floor) — an unfinished
// case-taking (e.g. a Junior Case-DR's draft) must not vanish from the
// board just because a day passed, but shouldn't accumulate forever either.
export async function fetchTodayQueueCaseDR(branch?: string) {
  let q = supabase
    .from("visits")
    .select(`*, patient:patients(${CASE_DR_SAFE_PATIENT_FIELDS})`)
    .eq("is_deleted", false)
    .or(`visit_date.eq.${today()},and(visit_status.neq.DONE,visit_date.gte.${thirtyDaysAgo()})`)
    // Same date-descending fix as fetchTodayQueue above.
    .order("visit_date", { ascending: false })
    .order("created_at", { ascending: true });
  if (branch) q = q.eq("branch", branch);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as (DBVisit & { patient: Partial<DBPatient> })[];
}


// Case Board for one chosen day (its date picker) — same patient fields as
// fetchTodayQueueCaseDR, so Hidden Identity Mode still applies.
export async function fetchQueueForDateCaseDR(date: string, branch?: string) {
  let q = supabase
    .from("visits")
    .select(`*, patient:patients(${CASE_DR_SAFE_PATIENT_FIELDS})`)
    .eq("visit_date", date)
    .eq("is_deleted", false)
    .order("created_at", { ascending: true });
  if (branch) q = q.eq("branch", branch);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as (DBVisit & { patient: Partial<DBPatient> })[];
}

export async function updateCaseComplexity(visitId: string, complexity: "Simple" | "Complex") {
  const { error } = await supabase.from("visits").update({ case_complexity: complexity }).eq("id", visitId);
  return { success: !error, error: error?.message ?? null };
}

export async function fetchVisitForCaseDR(visitId: string) {
  const { data, error } = await supabase
    .from("visits")
    .select(`*, patient:patients(${CASE_DR_SAFE_PATIENT_FIELDS})`)
    .eq("id", visitId)
    .maybeSingle();
  if (error) throw error;
  return data as (DBVisit & { patient: Partial<DBPatient> }) | null;
}

// ---------- Payments ----------
export async function collectPayment(input: {
  visit_id: string;
  patient_id: string;
  amount_charged: number;
  amount_received: number;
  // Was a fixed "CASH"|"UPI"|"CARD" union — modes are now Owner-managed
  // (payment_modes table), so any active mode code is valid here. For a
  // split payment this is the "primary"/summary mode stored on the
  // payments row itself; the real breakdown lives in payment_splits.
  payment_mode: string;
  branch: string;
  notes?: string;
  // Phase 1 #1: credit consumption now happens INSIDE this same RPC/
  // transaction (see migration 0012), not as a separate apply-then-revert
  // pair of calls. Pass how much credit to apply here — the DB locks and
  // consumes the patient's CREDIT_AVAILABLE rows atomically alongside the
  // payment insert, so there's no window where credit is "applied" but no
  // payment exists (or vice versa).
  credit_to_apply?: number;
  // 04 Aug 2026 fix: caller generates one UUID per payment-screen visit
  // (not per click) and reuses it across retries of that same submission.
  // Lets collect_payment_atomic recognise "this exact attempt already
  // went through" and return the original result instead of inserting a
  // second payment row — closes the partial-payment double-submit gap
  // (full payments were already accidentally protected by the DONE guard,
  // partial ones weren't). Optional so old callers keep working unchanged.
  idempotency_key?: string;
  // Multiple payment modes in one collection (e.g. ₹2000 cash + ₹1000
  // Paytm) — 10 Aug 2026. Must sum EXACTLY to amount_received or the RPC
  // rejects the whole call (Dr. Yadav's decision — no rounding slack).
  // Omitted/undefined = single-mode payment, same as before this existed.
  splits?: { mode: string; amount: number }[];
}) {
  // Payment insert + credit consumption + patient-totals recompute +
  // visit-status update all happen inside ONE Postgres function
  // (collect_payment_atomic), which runs as a single transaction with
  // row-level locks on the visit, patient, and credit rows. If any step
  // fails, Postgres rolls back everything — no window where money is
  // recorded but the visit/patient are stale, and no race where two
  // simultaneous payments (or two simultaneous credit spends) for the
  // same patient clobber each other. current_balance is always recomputed
  // as SUM(payments.balance_due) for the patient, not overwritten from
  // just this visit, so older outstanding dues are never wiped.
  const baseArgs = {
    p_visit_id: input.visit_id,
    p_patient_id: input.patient_id,
    p_amount_charged: input.amount_charged,
    p_amount_received: input.amount_received,
    p_payment_mode: input.payment_mode,
    p_branch: input.branch,
    p_notes: input.notes ?? null,
    p_credit_to_apply: input.credit_to_apply ?? 0,
    p_splits: input.splits && input.splits.length > 0 ? input.splits : null,
  };

  let data: any, error: any;
  if (input.idempotency_key) {
    ({ data, error } = await supabase.rpc("collect_payment_atomic", {
      ...baseArgs,
      p_idempotency_key: input.idempotency_key,
    }));
    // Trailing-param gap only: migration 0025 (adds p_idempotency_key)
    // deploys via a separate manual SQL step, but this code deploys the
    // moment it's pushed (Vercel auto-deploy) — there will be a real
    // window where the client sends a 9th arg the live function doesn't
    // have yet. Retrying the SAME atomic RPC without that one arg is not
    // the racy multi-step client fallback (collectPayment still refuses
    // that entirely, below) — it's just running one version behind on
    // the idempotency layer specifically, same trailing-default pattern
    // migration 0012 already established for p_credit_to_apply.
    const isMissingParam = error?.code === "42883" || /function .* does not exist/i.test(error?.message ?? "");
    if (error && isMissingParam) {
      logDegradedModeAlert("collect_payment_atomic_idempotency_key", { visit_id: input.visit_id });
      ({ data, error } = await supabase.rpc("collect_payment_atomic", baseArgs));
    }
  } else {
    ({ data, error } = await supabase.rpc("collect_payment_atomic", baseArgs));
  }
  if (error) throw error;

  // Follow-up scheduling is a downstream side effect, not money — it
  // stays as a separate best-effort call so a follow-up-table hiccup
  // never rolls back a payment that was already accepted from the
  // patient. It's still surfaced (not silently swallowed) so staff know
  // to check the follow-up queue manually if it fails.
  //
  // BUG FIX (16 Sep 2026): this used to key off `data?.balance === 0`,
  // which was correct back when a full payment could only ever happen
  // AFTER a real consultation (visit already past REGISTERED). Once
  // inline payment-at-registration shipped, collect_payment_atomic was
  // changed to leave a REGISTERED visit's status alone on a full payment
  // (0044/13 Aug) instead of jumping it to DONE — but this check was never
  // updated to match, so every registration with payment collected up
  // front scheduled a full follow-up sequence for a patient the doctor had
  // never seen. 520 phantom follow-up rows across 52 patients resulted,
  // 95 of which had already sent a real WhatsApp reminder for a visit that
  // never happened, before this was caught (cleanup: see
  // 0046_cancel_phantom_followups.sql). Gate on the RPC's own
  // visit_status instead — it only reports DONE when the visit had
  // already left REGISTERED before this payment, i.e. real clinical work
  // actually happened.
  if (data?.visit_status === "DONE") {
    try {
      await generateFollowupSchedule(input.patient_id, input.visit_id, data?.next_visit_date ?? null);
    } catch (e: any) {
      throw new Error(
        "Payment collect ho gaya aur visit DONE mark ho gayi, lekin follow-up schedule create nahi ho paya — follow-up queue manually check karo: " +
          (e?.message || "unknown error"),
      );
    }
  }
}

// ---------- Payment modes (Owner-managed) + split breakdown ----------
// 10 Aug 2026: payment_mode used to be a fixed CASH/UPI/CARD union baked
// into the type system and every report. Owner can now add modes (e.g.
// Paytm) from Settings; CASH/UPI/CARD stay as protected system defaults
// (is_system=true) since they're still referenced as literal strings in
// CSV-import normalization elsewhere.
export interface PaymentMode {
  id: string;
  code: string;
  label: string;
  is_active: boolean;
  is_system: boolean;
  sort_order: number;
}

export async function fetchPaymentModes(activeOnly = false): Promise<PaymentMode[]> {
  let q = supabase.from("payment_modes").select("*").order("sort_order", { ascending: true });
  if (activeOnly) q = q.eq("is_active", true);
  const { data, error } = await q;
  if (error) throw dataLoadError(error);
  return (data ?? []) as PaymentMode[];
}

export async function addPaymentMode(code: string, label: string) {
  const cleanCode = code.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
  if (!cleanCode || !label.trim()) return { success: false, error: "Code aur label dono chahiye" };
  const { data: existing } = await supabase.from("payment_modes").select("id").eq("code", cleanCode).maybeSingle();
  if (existing) return { success: false, error: "Ye code already exist karta hai" };
  const { data: maxRow } = await supabase.from("payment_modes").select("sort_order").order("sort_order", { ascending: false }).limit(1).maybeSingle();
  const { error } = await supabase.from("payment_modes").insert({
    code: cleanCode,
    label: label.trim(),
    sort_order: (maxRow?.sort_order ?? 0) + 1,
  });
  return { success: !error, error: error?.message ?? null };
}

export async function setPaymentModeActive(id: string, isActive: boolean) {
  const { error } = await supabase.from("payment_modes").update({ is_active: isActive }).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

// Deleting a mode that's already been used on real payments would orphan
// payment_splits.mode values that no report could label anymore —
// deactivating (above) is the safe removal path. This is only reachable
// for modes that were added and then never actually used.
export async function deletePaymentMode(id: string) {
  const { data: mode } = await supabase.from("payment_modes").select("code, is_system").eq("id", id).maybeSingle();
  if (!mode) return { success: false, error: "Mode nahi mila" };
  if (mode.is_system) return { success: false, error: "Cash/UPI/Card ko delete nahi kar sakte — deactivate kar sakte ho" };
  const { count } = await supabase.from("payment_splits").select("id", { count: "exact", head: true }).eq("mode", mode.code);
  if ((count ?? 0) > 0) return { success: false, error: "Ye mode already use ho chuka hai — delete nahi, sirf deactivate kar sakte ho" };
  return softDeleteRow("payment_modes", id);
}

export interface ModeBreakdown { mode: string; label: string; amount: number }

// Shared by every report/dashboard that shows a Cash/UPI/Card/... split.
// Reads from payment_splits (which has one row per mode per payment, for
// every payment — split or not, backfilled for history too — see
// migration 0037) instead of payments.payment_mode directly, so a payment
// split across multiple modes counts correctly in each mode's own bucket.
// Every active mode is included even at ₹0 (so the UI always shows a
// consistent set of rows); any mode with real history that's since been
// deactivated/removed from payment_modes still appears using its raw code
// as the label, so old money is never silently dropped from a report.
export async function fetchModeBreakdown(paymentIds: string[]): Promise<ModeBreakdown[]> {
  const modes = await fetchPaymentModes();
  if (paymentIds.length === 0) {
    return modes.filter((m) => m.is_active).map((m) => ({ mode: m.code, label: m.label, amount: 0 }));
  }
  const { data: splits, error } = await supabase.from("payment_splits").select("mode,amount").in("payment_id", paymentIds);
  if (error) return modes.filter((m) => m.is_active).map((m) => ({ mode: m.code, label: m.label, amount: 0 }));
  const byMode = new Map<string, number>();
  (splits ?? []).forEach((s: any) => byMode.set(s.mode, (byMode.get(s.mode) ?? 0) + Number(s.amount ?? 0)));
  const known = modes
    .filter((m) => m.is_active || (byMode.get(m.code) ?? 0) > 0)
    .map((m) => ({ mode: m.code, label: m.label, amount: byMode.get(m.code) ?? 0 }));
  const extraCodes = [...byMode.keys()].filter((c) => !modes.some((m) => m.code === c));
  const extra = extraCodes.map((c) => ({ mode: c, label: c, amount: byMode.get(c) ?? 0 }));
  return [...known, ...extra];
}

// ---------- Payment Adjustments — overpayment ledger (audit P0-6) ----------
// Overpayment used to be silently absorbed: if received > charged,
// balance_due just clamped to 0 and the extra money left no trace. Now
// a DB trigger on every `payments` insert (see 12_payment_adjustments.sql)
// auto-logs the difference here as PENDING — no code path can skip it,
// because it doesn't depend on the app remembering to check.
export interface PaymentAdjustment {
  id: string;
  patient_id: string;
  source_payment_id: string | null;
  visit_id: string | null;
  branch: string | null;
  amount: number;
  type: string;
  status: "PENDING" | "REFUNDED" | "CREDIT_AVAILABLE" | "APPLIED";
  resolution_method: "REFUND" | "CREDIT_NOTE" | null;
  resolved_by: string | null;
  resolved_at: string | null;
  applied_to_visit_id: string | null;
  applied_amount: number | null;
  notes: string | null;
  created_at: string;
  patient?: { name: string; mobile: string; patient_code: string | null; card_series?: string | null; card_register?: string | null; card_number?: string | null };
}

export async function fetchPendingPaymentAdjustments(): Promise<PaymentAdjustment[]> {
  const { data, error } = await supabase
    .from("payment_adjustments")
    .select("*, patient:patients(name, mobile, patient_code, card_series, card_register, card_number)")
    .eq("status", "PENDING")
    .order("created_at", { ascending: true });
  if (error) throw dataLoadError(error);
  return (data ?? []) as PaymentAdjustment[];
}

// Owner decides once: REFUND closes it out (cash handed back outside the
// system), CREDIT_NOTE turns it into spendable credit for that patient's
// next visit. Both go through one RPC so "already resolved" can't race.
export async function resolvePaymentAdjustment(
  adjustmentId: string,
  method: "REFUND" | "CREDIT_NOTE",
  resolvedBy: string,
  notes?: string,
) {
  const { data, error } = await supabase.rpc("resolve_payment_adjustment", {
    p_adjustment_id: adjustmentId,
    p_method: method,
    p_resolved_by: resolvedBy,
    p_notes: notes ?? null,
  });
  if (error) return { success: false, error: error.message };
  return { success: true, error: null, result: data };
}

// Shown on the payment screen so reception knows there's credit to offer
// before asking the patient for fresh cash.
export async function fetchAvailableCredit(patientId: string): Promise<number> {
  const { data, error } = await supabase
    .from("payment_adjustments")
    .select("amount")
    .eq("patient_id", patientId)
    .eq("status", "CREDIT_AVAILABLE");
  if (error) return 0;
  return (data ?? []).reduce((s: number, r: any) => s + Number(r.amount ?? 0), 0);
}

// ---------- Prescriptions ----------
export async function fetchInventorySearch(term: string, branch?: string) {

  const clean = sanitizeIlikeTerm(term);
  let q = supabase.from("inventory").select("*").limit(20);
  if (branch) q = q.eq("branch", branch);
  const { data, error } = clean
    ? await q.ilike("medicine_name", `%${clean}%`)
    : await q;
  if (error) throw dataLoadError(error);
  return data ?? [];
}

export async function fetchPatientHistory(patientId: string, limit = 3) {
  // 18 Sep 2026: was `const { data: visits } = await supabase...` on both
  // queries — a real fetch failure looked identical to "no history at
  // all," which is dangerous specifically on the Doctor Rx Consult screen
  // (a doctor prescribing without knowing a past-visit fetch actually
  // failed, not that there's genuinely no history) and misleading
  // everywhere else this feeds the merged patient timeline.
  const { data: visits, error: visitsError } = await supabase
    .from("visits")
    .select("*")
    .eq("patient_id", patientId)
    .order("visit_date", { ascending: false })
    .limit(limit);
  if (visitsError) throw dataLoadError(visitsError);
  if (!visits || visits.length === 0) return [];
  const ids = visits.map((v: any) => v.id);
  const { data: rx, error: rxError } = await supabase
    .from("prescriptions")
    .select("*")
    .in("visit_id", ids);
  if (rxError) throw dataLoadError(rxError);
  return visits.map((v: any) => ({
    ...v,
    prescriptions: (rx ?? []).filter((r: any) => r.visit_id === v.id),
  }));
}

// ---------- Patient Interaction Log (04 Aug 2026, Operational Manual Feature 2) ----------
// Records non-visit patient touchpoints — a phone call, verbal advice given
// in-clinic, a dose change told over WhatsApp, a query answered — none of
// which had anywhere to live before this. Standalone table (migration
// 0026): a patient can have interactions with no visit attached at all,
// so this isn't an extension of visits/followups. Reception logs these
// from the patient profile; Doctor logs them from the Rx screen (verbal
// dosing changes happen mid-consultation constantly).
export const INTERACTION_TYPES = ["CALL", "WHATSAPP_REPLY", "IN_CLINIC_VERBAL", "DOSE_CHANGE", "QUERY", "COMPLAINT"] as const;
export type InteractionType = (typeof INTERACTION_TYPES)[number];
export const INTERACTION_TYPE_LABELS: Record<InteractionType, string> = {
  CALL: "Call",
  WHATSAPP_REPLY: "WhatsApp Reply",
  IN_CLINIC_VERBAL: "In-Clinic Verbal",
  DOSE_CHANGE: "Dose Change",
  QUERY: "Query",
  COMPLAINT: "Complaint / Support Call",
};

export type ComplaintStatus = "OPEN" | "RESOLVED";

export interface PatientInteraction {
  id: string;
  patient_id: string;
  type: InteractionType;
  note: string;
  created_by: string | null;
  created_at: string;
  // Only meaningful when type === "COMPLAINT" — every other type stays null.
  status: ComplaintStatus | null;
  clarified_note: string | null;
  resolved_note: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
}

export async function logPatientInteraction(
  patientId: string,
  type: InteractionType,
  note: string,
  createdBy?: string,
) {
  const { error } = await supabase.from("patient_interactions").insert({
    patient_id: patientId,
    type,
    note: note.trim(),
    created_by: createdBy || null,
    // 18 Sep 2026 — Complaint/Support Call workflow: Reception logs an
    // acute issue mid-treatment as OPEN; it stays visible on a Junior
    // Doctor's worklist (fetchOpenComplaints) until someone calls back
    // and resolves it. Every other type has no status concept at all.
    status: type === "COMPLAINT" ? "OPEN" : null,
  });
  return { success: !error, error: error?.message ?? null };
}

// The Junior Doctor's evening worklist — every complaint Reception has
// logged that nobody has called back on yet, oldest first so nothing sits
// unanswered. Patient contact details are included so the doctor doesn't
// need to open the full profile just to place the call.
export interface OpenComplaint {
  id: string;
  patient_id: string;
  note: string;
  created_by: string | null;
  created_at: string;
  patient: { name: string; mobile: string; patient_code: string | null; card_series: string | null; card_register: string | null; card_number: string | null; branch: string } | null;
}

export async function fetchOpenComplaints(): Promise<OpenComplaint[]> {
  const { data, error } = await supabase
    .from("patient_interactions")
    .select("id, patient_id, note, created_by, created_at, patient:patients(name, mobile, patient_code, card_series, card_register, card_number, branch)")
    .eq("type", "COMPLAINT")
    .eq("status", "OPEN")
    .order("created_at", { ascending: true })
    .limit(200);
  if (error) throw dataLoadError(error);
  return (data ?? []).map((r: any) => ({ ...r, patient: r.patient ?? null })) as OpenComplaint[];
}

// Closes the loop: what the doctor actually told the patient (relaying
// Dr. Yadav's instruction), who answered it, when. Left as a plain
// authenticated-staff UPDATE (matching this table's existing blanket
// policy) rather than a new RPC — nothing here is Owner-sensitive config,
// it's the same operational log every Case-DR/Doctor already writes to.
// 18 Sep 2026 — a resolve now carries TWO separate pieces of text, not one:
// Reception's original note is often rough ("jiski samajh aaye uski entry
// karde" — they only log what they understood). The Junior Doctor actually
// calls the patient and needs their own column for what the complaint
// really is, distinct from Dr. Yadav's answer that gets relayed back.
// clarifiedNote is optional (a doctor who agrees with Reception's note
// verbatim can leave it blank) but resolutionNote (the answer) stays required.
export async function resolveComplaint(interactionId: string, resolutionNote: string, resolvedBy?: string, clarifiedNote?: string) {
  const { error } = await supabase
    .from("patient_interactions")
    .update({
      status: "RESOLVED",
      resolved_note: resolutionNote.trim(),
      clarified_note: clarifiedNote?.trim() || null,
      resolved_by: resolvedBy || null,
      resolved_at: new Date().toISOString(),
    })
    .eq("id", interactionId)
    .eq("status", "OPEN"); // don't silently re-resolve an already-closed complaint with stale UI state
  return { success: !error, error: error?.message ?? null };
}

export async function fetchPatientInteractions(patientId: string, limit = 50): Promise<PatientInteraction[]> {
  const { data, error } = await supabase
    .from("patient_interactions")
    .select("*")
    .eq("patient_id", patientId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw dataLoadError(error);
  return (data ?? []) as PatientInteraction[];
}

export interface RxRow {
  medicine_name: string;
  potency: string;
  dose: string;
  frequency: string;
  duration_days: number;
  is_slx: boolean;
  // Sequenced/staggered dosing (03 Aug 2026 backlog item D) -- how many
  // days after the Rx date this specific row actually starts. 0 = starts
  // same day (the old, only, behaviour). Only meaningful when the doctor
  // has turned "sequence" on for this Rx; otherwise every row stays 0.
  start_offset_days?: number;
  // SLX display fix (item E) -- previously an SLX row's medicine_name was
  // literally "SLX (Sulphur)" so it showed up as a fake medicine on the
  // pharmacy/patient screens. Now medicine_name is just "SLX" and remarks
  // carries which real medicine it's paired with, purely for context.
  remarks?: string | null;
}

// Rx Autosave (item B) -- exact shape of the draft JSON kept in
// visits.rx_draft. Mirrors the doctor.rx.consult screen's own local state
// 1:1 so hydrating a draft back into the form is a straight assignment.
export interface RxDraft {
  rows: {
    medicine_name: string;
    potency: string;
    dose: string;
    frequency: string;
    duration_num: number;
    duration_unit: "days" | "weeks" | "months";
  }[];
  slxOn: boolean;
  sequenced: boolean;
  notes: string;
  nextVisit: string;
  savedAt: string; // ISO timestamp, shown to the doctor as "Draft saved ..."
}

/**
 * Background write, debounced from the Rx screen -- never throws into the
 * UI (a failed autosave shouldn't interrupt someone writing a
 * prescription), just logs. Deliberately NOT run through
 * submit_prescription_atomic -- this is a lightweight single-column write,
 * not a state-transition, so it needs no transaction/locking of its own.
 */
export async function saveRxDraft(visitId: string, draft: RxDraft): Promise<boolean> {
  const { error } = await supabase.from("visits").update({ rx_draft: draft }).eq("id", visitId);
  if (error) {
    // Missing-column is expected until migration 0022 is run -- fail
    // silently in that case (no autosave yet, same as before this
    // feature existed) instead of spamming the console every few seconds.
    const missingColumn = error.code === "42703" || /column .*rx_draft.* does not exist/i.test(error.message ?? "");
    if (!missingColumn) console.error("saveRxDraft failed:", error.message);
    return false;
  }
  return true;
}

export async function submitPrescription(input: {
  visit_id: string;
  patient_id: string;
  rows: RxRow[];
  doctor_notes: string;
  next_visit_date: string | null;
}) {
  if (input.rows.length === 0) throw new Error("Add at least one medicine");

  // Now one atomic RPC: status guard + prescription insert + visit-status
  // update + patient.last_visit_date + case_discussed_at all happen in one
  // transaction. This used to be 3 separate writes — a crash between them
  // (e.g. prescriptions inserted but the visit-status update failing)
  // left medicine "prescribed" with the visit never reaching Pharmacy, or
  // the visit advancing without last_visit_date updating (which quietly
  // skews win-back cutoffs). case_discussed_at is new — it's what powers
  // the online-case pending-discussion tracking (Dr. Yadav, 29 Jul 2026).
  // Falls back to the old 3-step approach only until the SQL is run.
  const { error } = await supabase.rpc("submit_prescription_atomic", {
    p_visit_id: input.visit_id,
    p_patient_id: input.patient_id,
    p_rows: input.rows.map((r) => ({
      medicine_name: r.medicine_name,
      potency: r.potency,
      dose: r.dose,
      frequency: r.frequency,
      duration_days: r.duration_days,
      is_slx: r.is_slx,
      start_offset_days: r.start_offset_days ?? 0,
      remarks: r.remarks ?? null,
    })),
    p_doctor_notes: input.doctor_notes,
    p_next_visit_date: input.next_visit_date,
  });
  if (!error) return;

  const isMissingFunction = error?.code === "42883" || /function .* does not exist/i.test(error?.message ?? "");
  if (!isMissingFunction) throw error;
  logDegradedModeAlert("submit_prescription_atomic", { visit_id: input.visit_id });

  // ---- Legacy fallback (pre-atomic behaviour) ----
  const { data: existing, error: exErr } = await supabase
    .from("visits")
    .select("visit_status")
    .eq("id", input.visit_id)
    .maybeSingle();
  if (exErr) throw exErr;
  if (!existing) throw new Error("Visit not found");
  if (existing.visit_status === "PAYMENT" || existing.visit_status === "DONE") {
    throw new Error("Yeh visit already Pharmacy se aage badh chuki hai — prescription dobara submit nahi kar sakte is stage se.");
  }

  const { error: re } = await supabase.from("prescriptions").insert(
    input.rows.map((r) => ({
      visit_id: input.visit_id,
      patient_id: input.patient_id,
      medicine_name: r.medicine_name,
      potency: r.potency,
      dose: r.dose,
      frequency: r.frequency,
      duration_days: r.duration_days,
      is_slx: r.is_slx,
      start_offset_days: r.start_offset_days ?? 0,
      remarks: r.remarks ?? null,
    })),
  );
  if (re) throw re;
  const { error: ve } = await supabase
    .from("visits")
    .update({
      visit_status: "PHARMACY",
      doctor_notes: input.doctor_notes,
      next_visit_date: input.next_visit_date,
      case_discussed_at: new Date().toISOString(),
      rx_draft: null,
    })
    .eq("id", input.visit_id);
  if (ve) throw ve;
  const { error: pe } = await supabase
    .from("patients")
    .update({ last_visit_date: today() })
    .eq("id", input.patient_id);
  if (pe) throw pe;
}

// ---------- Case discussion tracking (Dr. Yadav, 29 Jul 2026) ----------
// The actual problem being solved: online cases pay upfront (₹3700, vs
// ₹1000 for walk-in) and used to be tracked entirely on paper — a case
// could sit for 10-20 days with nobody noticing the doctor never
// reviewed it and the courier never went out. case_discussed_at (set
// atomically the moment Rx is submitted, see submitPrescription above)
// is what makes "still pending" a real, queryable fact instead of
// something staff had to remember to check a notebook for.
export interface PendingCase {
  id: string;
  patient_id: string;
  visit_date: string;
  visit_type: string;
  visit_status: string;
  token_number: string | null;
  branch: string;
  created_at: string;
  patient?: { name: string; mobile: string; patient_code: string | null; card_series?: string | null; card_register?: string | null; card_number?: string | null };
}

// Deliberately NO 30-day floor like fetchTodayQueue has — a case that's
// been stuck for 45 days must still show up here. That's the entire
// point: it should be structurally impossible for one to go missing.
export async function fetchPendingCases(): Promise<PendingCase[]> {
  const { data, error } = await supabase
    .from("visits")
    .select("*, patient:patients(name, mobile, patient_code, card_series, card_register, card_number)")
    .is("case_discussed_at", null)
    // CASE-039 (17 Dec 2026): imported history visits never went through
    // the app; oldest-first they filled all 500 rows and hid real cases.
    .is("imported_batch", null)
    .eq("is_deleted", false)
    .order("created_at", { ascending: true })
    .limit(500);
  if (error) throw dataLoadError(error);
  return (data ?? []) as PendingCase[];
}

export interface CaseFunnelPeriodStats {
  total: number;
  discussed: number;
  online_total: number;
  online_discussed: number;
}
export interface CaseFunnelStats {
  today: CaseFunnelPeriodStats;
  week: CaseFunnelPeriodStats;
  month: CaseFunnelPeriodStats;
  year: CaseFunnelPeriodStats;
}

export async function fetchCaseFunnelStats(): Promise<CaseFunnelStats | null> {
  const { data, error } = await supabase.rpc("case_funnel_stats");
  // RF-23: was `if (error || !data) return null` — a real RPC failure and
  // "the RPC genuinely returned nothing" were indistinguishable, and
  // owner.case-tracking.tsx's null-check rendered the same "Stats load
  // nahi hue" block either way with no retry. Throw on a real error so
  // that screen's ErrorBlock (now wired) can actually offer a retry;
  // `null` stays reserved for the RPC legitimately returning no row.
  if (error) throw dataLoadError(error);
  if (!data) return null;
  return data as CaseFunnelStats;
}

// ---------- Degraded-mode alerts (re-audit C-4, 29 Jul 2026) ----------
// Several functions (registration, check-in, dispense, Rx submission,
// patient code, token, stock) fall back to an older, less-safe path if
// their atomic RPC is missing (SQL migration not run yet, or the
// function got dropped/renamed). That fallback is intentional — it
// keeps the clinic running instead of hard-failing — but it used to be
// completely silent. Nobody would know it was happening for months.
// This logs it, fire-and-forget, so Owner Health can surface it.
export async function logDegradedModeAlert(rpcName: string, context?: Record<string, unknown>) {
  try {
    await supabase.from("system_alerts").insert({
      type: "RPC_FALLBACK",
      message: `${rpcName} RPC missing — fell back to the older, less-safe path. Run the matching SQL migration.`,
      context: context ?? null,
    });
  } catch (e: any) {
    // Never let alert-logging itself break the actual operation.
    console.error("logDegradedModeAlert failed:", e?.message ?? e);
  }
}

// A bulk-import row failure used to only ever show up once, in an
// in-memory React state the Owner had to actually notice before
// navigating away or refreshing — no durable record. Found live 22 Sep
// 2026: 21 patients failed during the real master-sheet import and were
// simply lost, since nothing outlived that one toast. This writes the
// same "X rows failed" summary to system_alerts (Owner > Health, same
// place RPC-fallback and WhatsApp-send failures already surface) so a
// partial import failure is never silent even if nobody was watching the
// screen at the time.
export async function logImportFailureAlert(kind: string, failures: { reason: string; [k: string]: unknown }[]) {
  if (failures.length === 0) return;
  try {
    await supabase.from("system_alerts").insert({
      type: "IMPORT_ROW_FAILURE",
      message: `${kind}: ${failures.length} rows import nahi hui — Owner > Import screen pe dobara try karne se pehle neeche samples dekho.`,
      context: { kind, count: failures.length, samples: failures.slice(0, 20) },
    });
  } catch (e: any) {
    console.error("logImportFailureAlert failed:", e?.message ?? e);
  }
}

export interface SystemAlert {
  id: string;
  type: string;
  message: string;
  context: Record<string, unknown> | null;
  created_at: string;
  resolved: boolean;
  /** 0119: how many times this alert came (repeats fold into one row). */
  repeat_count?: number;
  last_seen_at?: string | null;
}

/** Newest first, at most 50 rows; `total` is the real number of open
 * alerts (HEALTH-038: the banner used to say "50" with 1,761 open). */
export async function fetchSystemAlerts(): Promise<SystemAlert[] & { total?: number }> {
  const [{ data, error }, { count }] = await Promise.all([
    supabase.from("system_alerts").select("*").eq("resolved", false)
      .order("last_seen_at", { ascending: false, nullsFirst: false }).limit(50),
    supabase.from("system_alerts").select("id", { count: "exact", head: true }).eq("resolved", false),
  ]);
  if (error) throw dataLoadError(error);
  const rows = (data ?? []) as SystemAlert[] & { total?: number };
  rows.total = count ?? rows.length;
  return rows;
}

export async function resolveSystemAlert(id: string) {
  const { error } = await supabase.from("system_alerts").update({ resolved: true }).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

// Manual override for the staff PIN lockout (audit P1-14). The lockout
// auto-expires after 15 minutes on its own, but a staff member stuck
// mid-shift can't wait that out — Owner needs a way to clear it
// immediately. Gap Dr. Yadav caught (29 Jul 2026): this didn't exist.
export async function unlockStaffLogin(mobile: string) {
  const cleaned = mobile.replace(/\D/g, "");
  const { error } = await supabase.from("login_attempts").delete().eq("mobile", cleaned);
  return { success: !error, error: error?.message ?? null };
}


// Festival dates change every year (Diwali, Holi, Eid...), so this is a
// plain list the owner adds specific dates to — no recurrence logic to
// get wrong. whatsapp-holiday-greetings Edge Function (Cron, daily)
// checks today against this list and broadcasts to every consented
// patient. Needs an approved AiSensy campaign named "HOLIDAY_GREETING".
export interface Holiday {
  id: string;
  name: string;
  date: string; // YYYY-MM-DD, specific to this year
  active: boolean;
}

export async function fetchHolidays(): Promise<Holiday[]> {
  const { data, error } = await supabase.from("holidays").select("*").order("date", { ascending: true });
  if (error) throw dataLoadError(error);
  return (data ?? []) as Holiday[];
}

export async function saveHoliday(input: Partial<Holiday> & { name: string; date: string }) {
  const { id, ...rest } = input;
  const { error } = id
    ? await supabase.from("holidays").update(rest).eq("id", id)
    : await supabase.from("holidays").insert(rest);
  return { success: !error, error: error?.message ?? null };
}

export async function deleteHoliday(id: string) {
  return softDeleteRow("holidays", id);
}

// ---------- Win-back tiers (owner-configurable) ----------
// Lapsed patients get a staged nudge (60/90/120/150+ days by default) —
// not one message then silence. Owner edits tiers from the app; the
// whatsapp-winback Edge Function (Cron, daily) reads this table and does
// the sending. Needs an approved AiSensy campaign named "WINBACK".
export interface WinbackTier {
  id: string;
  label: string;
  days_lapsed: number;
  active: boolean;
}

export async function fetchWinbackTiers(): Promise<WinbackTier[]> {
  const { data, error } = await supabase.from("winback_tiers").select("*").order("days_lapsed", { ascending: true });
  if (error) throw dataLoadError(error);
  return (data ?? []) as WinbackTier[];
}

export async function saveWinbackTier(input: Partial<WinbackTier> & { label: string; days_lapsed: number }) {
  const { id, ...rest } = input;
  const { error } = id
    ? await supabase.from("winback_tiers").update(rest).eq("id", id)
    : await supabase.from("winback_tiers").insert(rest);
  return { success: !error, error: error?.message ?? null };
}

export async function deleteWinbackTier(id: string) {
  return softDeleteRow("winback_tiers", id);
}

// ---------- Follow-up sequence engine (owner-configurable) ----------
// Owner edits `followup_touchpoints` from the app (Owner → Follow-up
// Rules) — add/remove/change touchpoints any time, no code changes ever
// needed again. Longer treatment gaps get more check-ins spread across
// the wait; short gaps get just the close-in reminders.
export interface FollowupTouchpoint {
  id: string;
  label: string;
  min_gap_days: number;
  max_gap_days: number;
  // 04 Aug 2026: was always "days before due date" (must be positive).
  // Now allows negative values too, meaning "this many days AFTER the
  // due date" — needed for the staged post-due chase sequence (Day 2/5/
  // 9/14/19/25), which fires only once a patient has already missed
  // their date, not before it.
  days_before_due: number;
  // 04 Aug 2026: which channel this touchpoint is for. CALL rows are a
  // manual-worklist-only entry (RECP2 has to actually call); WHATSAPP
  // rows also get an automated message from whatsapp-daily-reminders.
  // Defaults to WHATSAPP so every pre-existing rule (all created before
  // this field existed) keeps behaving exactly as it did.
  channel: "CALL" | "WHATSAPP";
  active: boolean;
}

export async function fetchFollowupTouchpoints(): Promise<FollowupTouchpoint[]> {
  const { data, error } = await supabase
    .from("followup_touchpoints")
    .select("*")
    .order("min_gap_days", { ascending: true })
    .order("days_before_due", { ascending: false });
  // DELIBERATELY best-effort, unlike every other read here: the follow-up
  // scheduler falls back to a DEFAULT 30-day row when no rules load, so a
  // rules-table failure must degrade to "no custom rules", not to "this
  // patient gets no follow-up at all". Logged, never silent.
  if (error) {
    console.error("[db] followup_touchpoints read failed, using DEFAULT schedule:", error.message);
    return [];
  }
  return (data ?? []) as FollowupTouchpoint[];
}

export async function saveFollowupTouchpoint(
  input: Partial<FollowupTouchpoint> & { label: string; min_gap_days: number; max_gap_days: number; days_before_due: number; channel: "CALL" | "WHATSAPP" },
) {
  const { id, ...rest } = input;
  const { error } = id
    ? await supabase.from("followup_touchpoints").update(rest).eq("id", id)
    : await supabase.from("followup_touchpoints").insert(rest);
  return { success: !error, error: error?.message ?? null };
}

export async function deleteFollowupTouchpoint(id: string) {
  return softDeleteRow("followup_touchpoints", id);
}

// Generates every reminder row for one visit's next-visit date, based on
// whichever bracket its gap falls into. With no next_visit_date the due
// date comes from the Rx course length (rxCourseDays), else 30 days; a
// single DEFAULT reminder is used if no rule matches — a patient
// must never end up with zero follow-up just because the rules table is
// empty or mid-edit.
// When the doctor left no next-visit date, the medicine itself says when
// the patient runs out: the latest (start offset + duration) among the
// visit's real medicines (SLX excluded). QA FU-024, 16 Dec 2026: a 7-day
// Rx with no next-visit date used to be treated as a 1-month plan.
// Best-effort: any read problem returns null and the 30-day default applies.
export async function rxCourseDays(visitId: string): Promise<number | null> {
  try {
    const { data, error } = await supabase
      .from("prescriptions")
      .select("duration_days,start_offset_days,is_slx")
      .eq("visit_id", visitId);
    if (error || !Array.isArray(data)) return null;
    const ends = data
      .filter((r: any) => !r.is_slx)
      .map((r: any) => Number(r.start_offset_days ?? 0) + Number(r.duration_days ?? 0))
      .filter((n) => Number.isFinite(n) && n > 0);
    return ends.length ? Math.max(...ends) : null;
  } catch {
    return null;
  }
}

export async function generateFollowupSchedule(patientId: string, visitId: string, nextVisitDate: string | null): Promise<void> {
  const todayD = new Date(today());
  let dueTarget = nextVisitDate ? new Date(nextVisitDate) : null;
  if (!dueTarget || isNaN(dueTarget.getTime())) {
    const course = await rxCourseDays(visitId);
    dueTarget = new Date(todayD);
    dueTarget.setDate(dueTarget.getDate() + (course ?? 30));
  }
  const gapDays = Math.max(0, Math.round((dueTarget.getTime() - todayD.getTime()) / 86_400_000));

  const rules = await fetchFollowupTouchpoints();
  const matched = rules.filter((r) => r.active && gapDays >= r.min_gap_days && gapDays <= r.max_gap_days);

  const rows =
    matched.length > 0
      ? matched.map((r) => {
          const d = new Date(dueTarget!);
          d.setDate(d.getDate() - r.days_before_due);
          if (d < todayD) d.setTime(todayD.getTime()); // never schedule a reminder in the past
          return {
            due_date: d.toISOString().slice(0, 10),
            followup_type: r.label,
            channel: r.channel ?? "WHATSAPP",
          };
        })
      : [
          {
            due_date: dueTarget.toISOString().slice(0, 10),
            followup_type: "DEFAULT",
            channel: "WHATSAPP" as const,
          },
        ];

  // 04 Aug 2026 fix: this used to be a separate DELETE (error only
  // console.error'd, never thrown) followed by a separate INSERT -- two
  // network round-trips, not one transaction. If the DELETE failed, old
  // PENDING rows stayed AND the fresh set got inserted on top (duplicate
  // reminders). If the two calls raced a concurrent retry for the same
  // visit, both could insert on top of each other the same way. Now one
  // atomic RPC does delete+insert inside a single transaction, with the
  // visit row locked so a concurrent retry serializes instead of racing
  // (supabase/sql-manual/0024_atomic_followup_reschedule.sql). Falls back
  // to the old (racy) two-step approach only until that SQL is run.
  const { error: rpcError } = await supabase.rpc("reschedule_followups_atomic", {
    p_patient_id: patientId,
    p_visit_id: visitId,
    p_rows: rows,
  });
  if (!rpcError) return;

  const isMissingFunction = rpcError?.code === "42883" || /function .* does not exist/i.test(rpcError?.message ?? "");
  if (!isMissingFunction) throw rpcError;
  logDegradedModeAlert("reschedule_followups_atomic", { visit_id: visitId });

  const fallbackRows = rows.map((r) => ({
    patient_id: patientId,
    visit_id: visitId,
    due_date: r.due_date,
    followup_type: r.followup_type,
    channel: r.channel,
    status: "PENDING" as const,
  }));

  const { error: delErr } = await supabase
    .from("followups")
    .delete()
    .eq("visit_id", visitId)
    .eq("status", "PENDING");
  if (delErr) console.error("generateFollowupSchedule fallback: clearing old pending rows failed:", delErr.message);

  const { error } = await supabase.from("followups").insert(fallbackRows);
  if (error) {
    // Must not silently lose follow-up coverage — this used to only
    // console.error and swallow, which meant collectPayment's catch
    // around this call could never actually fire for the most likely
    // failure (the insert itself). Now it throws, so the caller's
    // "payment saved, but follow-up schedule didn't" message is real.
    console.error("generateFollowupSchedule fallback insert failed:", error.message);
    throw error;
  }
}

// ---------- Follow-ups ----------
export async function fetchFollowups() {
  // Was previously .lte("due_date", today()) — overdue + due-today only.
  // That made the UI's "Due Soon" stat and "N din baaki" (days remaining)
  // display permanently unreachable, since nothing with a future due_date
  // was ever fetched. Now includes the next 7 days too, so upcoming
  // follow-ups are visible ahead of time instead of only on/after the day
  // they're due.
  const upper = istNow();
  upper.setDate(upper.getDate() + 7);
  const upperStr = upper.toISOString().slice(0, 10);
  const todayStr = today();
  // Was capped at 200, with the stat boxes computed from that same
  // capped array — a real "8277 due" queue (a since-corrected
  // over-generated backfill) silently showed "200 Due" instead,
  // understating the real backlog by 40x with no indication anything
  // was cut off. Owner explicitly asked to see everyone actually due,
  // not a sample.
  //
  // .limit(5000) (the fix at the time) never actually worked — found live
  // 25 Sep 2026: a single .select().limit(N) does NOT override PostgREST's
  // own server-side max-rows cap (1000 on this project), so this silently
  // stayed truncated at 1000 the whole time regardless of the 5000
  // written here. .range() pagination, same fix as fetchCardIndex/
  // fetchDailyTokenCounts, actually gets all 5000 now.
  const rows: any[] = [];
  for (let from = 0; from < 5000; from += 1000) {
    const { data, error } = await supabase
      .from("followups")
      .select("*, patient:patients(*)")
      .eq("status", "PENDING")
      .lte("due_date", upperStr)
      .order("due_date", { ascending: true })
      .range(from, from + 999);
    if (error) throw dataLoadError(error);
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  const [totalRes, overdueRes] = await Promise.all([
    // Decoupled from the row cap above — exact counts regardless of how
    // many rows the list itself renders.
    supabase.from("followups").select("id", { count: "exact", head: true }).eq("status", "PENDING").lte("due_date", upperStr),
    supabase.from("followups").select("id", { count: "exact", head: true }).eq("status", "PENDING").lt("due_date", todayStr),
  ]);

  // Expected revenue per row (25 Sep 2026, Dr. Yadav: "Rohit 30 din ki
  // dawai lekar gaya, 2500 diye... ek mahine baad aayega to 2500 honge")
  // — followups isn't directly related to payments via a foreign key
  // PostgREST can join (both point at visits, not each other), so this
  // is a second query: every payment on each row's originating visit,
  // summed client-side. followup_revenue_forecast() (the RPC) covers the
  // true totals across ALL pending follow-ups; this only needs to cover
  // the same rows already fetched above.
  const visitIds = Array.from(new Set(rows.map((r) => r.visit_id).filter(Boolean)));
  const amountByVisit = new Map<string, number>();
  const CHUNK = 300;
  for (let i = 0; i < visitIds.length; i += CHUNK) {
    const chunk = visitIds.slice(i, i + CHUNK);
    const { data, error } = await supabase.from("payments").select("visit_id, amount_charged").in("visit_id", chunk);
    if (error) throw dataLoadError(error);
    for (const p of (data ?? []) as any[]) {
      amountByVisit.set(p.visit_id, (amountByVisit.get(p.visit_id) ?? 0) + Number(p.amount_charged ?? 0));
    }
  }
  for (const r of rows) {
    r.expectedAmount = r.visit_id ? (amountByVisit.get(r.visit_id) ?? 0) : 0;
  }

  return {
    rows,
    total: totalRes.count ?? rows.length,
    overdueTotal: overdueRes.count ?? 0,
  };
}

export interface FollowupRevenueForecast {
  dueSoonCount: number;
  dueSoonAmount: number;
  overdueCount: number;
  overdueAmount: number;
}

export async function fetchFollowupRevenueForecast(): Promise<FollowupRevenueForecast> {
  const { data, error } = await supabase.rpc("followup_revenue_forecast");
  if (error) throw dataLoadError(error);
  const d = (data ?? {}) as any;
  return {
    dueSoonCount: Number(d.due_soon_count ?? 0),
    dueSoonAmount: Number(d.due_soon_amount ?? 0),
    overdueCount: Number(d.overdue_count ?? 0),
    overdueAmount: Number(d.overdue_amount ?? 0),
  };
}

// Call-outcome + staff attribution for follow-ups (14 Oct 2026) — mirrors
// logLeadCall's pattern. Until now, followups.called_by/outcome existed in
// the schema but nothing ever wrote to them — markFollowupDone only ever
// flipped status, with no record of WHO worked a follow-up or how it went.
// This is the piece the planned "Sales Agent — Follow-up Calling" role's
// incentive needs to be measurable from the app itself, same way
// logLeadCall already makes the New-Case Sales Agent's work countable.
export const FOLLOWUP_CALL_OUTCOMES = ["No Answer", "Confirmed Coming", "Rescheduled", "Not Coming", "Already Visited"] as const;
export async function logFollowupCall(
  id: string,
  outcome: (typeof FOLLOWUP_CALL_OUTCOMES)[number],
  staffId: string | null,
) {
  const update: Record<string, unknown> = {
    outcome,
    called_by: staffId,
    modified_at: new Date().toISOString(),
    modified_by: staffId,
  };
  // "Not Coming" / "Already Visited" are terminal — no reason to keep
  // nudging a patient who's already said no or already came in some other
  // way the schedule didn't know about. The other 3 outcomes leave it
  // PENDING so it keeps showing up (re-call later / wait for the
  // rescheduled date / try again).
  if (outcome === "Not Coming" || outcome === "Already Visited") update.status = "DONE";
  const { error } = await supabase.from("followups").update(update).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

export async function markFollowupDone(id: string) {
  const { error } = await supabase.from("followups").update({ status: "DONE" }).eq("id", id);
  if (error) throw error;
}

// Undo for the "Undo" toast right after markFollowupDone — a plain status
// flip back to PENDING, not a trash-table restore, since nothing was ever
// deleted here.
export async function reopenFollowup(id: string) {
  const { error } = await supabase.from("followups").update({ status: "PENDING" }).eq("id", id);
  if (error) throw error;
}

// Manual follow-up (23 Sep 2026) — until now the ONLY way a followups row
// got created was automatically off a prescription's next_visit_date
// (generateFollowupSchedule). Reception had no way to schedule one for a
// patient directly — found live via Search → Patient Profile, no option
// there to add a follow-up at all. `visit_id` deliberately null (not tied
// to any specific past visit) — the Follow-up CRM's own query
// (fetchFollowups) never joins on visits, so this shows up there exactly
// like an auto-generated one.
export async function createManualFollowup(input: {
  patient_id: string;
  branch: string;
  due_date: string;
  followup_type?: string;
  channel?: "CALL" | "WHATSAPP";
  notes?: string;
}) {
  const { error } = await supabase.from("followups").insert({
    patient_id: input.patient_id,
    branch: input.branch,
    due_date: input.due_date,
    followup_type: input.followup_type?.trim() || "MANUAL",
    channel: input.channel ?? "CALL",
    notes: input.notes?.trim() || null,
    status: "PENDING",
  });
  if (error) throw error;
}

// ---------- Leads ----------
// ---------- Call + WhatsApp interaction timeline ----------
// Shared by Lead CRM and Follow-up CRM. Whoever picks up the phone next —
// even after staff turnover — can see exactly when messages went out and
// what was discussed on the last call, instead of starting from zero.
export interface Interaction {
  id: string;
  lead_id: string | null;
  patient_id: string | null;
  type: "call" | "whatsapp";
  summary: string;
  created_by: string | null;
  created_at: string;
}

export async function fetchInteractions(target: { leadId?: string; patientId?: string }): Promise<Interaction[]> {
  let q = supabase.from("interactions").select("*").order("created_at", { ascending: false }).limit(50);
  if (target.leadId) q = q.eq("lead_id", target.leadId);
  if (target.patientId) q = q.eq("patient_id", target.patientId);
  const { data, error } = await q;
  if (error) throw dataLoadError(error);
  return (data ?? []) as Interaction[];
}

export async function logCallInteraction(input: {
  leadId?: string;
  patientId?: string;
  summary: string;
  createdBy?: string;
}): Promise<{ success: boolean; error: string | null }> {
  if (!input.summary.trim()) return { success: false, error: "Summary required" };
  const { error } = await supabase.from("interactions").insert({
    lead_id: input.leadId ?? null,
    patient_id: input.patientId ?? null,
    type: "call",
    summary: input.summary.trim(),
    created_by: input.createdBy ?? null,
  });
  return { success: !error, error: error?.message ?? null };
}

// Fire-and-forget — a logging hiccup must never block the WhatsApp send
// itself, which has already gone out by the time this is called.
export async function logWhatsAppInteraction(
  target: { leadId?: string; patientId?: string },
  summary: string,
): Promise<void> {
  try {
    const { error } = await supabase.from("interactions").insert({
      lead_id: target.leadId ?? null,
      patient_id: target.patientId ?? null,
      type: "whatsapp",
      summary,
    });
    if (error) console.error("logWhatsAppInteraction failed:", error.message);
  } catch (e: any) {
    console.error("logWhatsAppInteraction threw:", e?.message ?? e);
  }
}

// FIXED 05 Aug: this used to be one enum mixing "temperature" (HOT/Warm/
// Cold) with "funnel stage" (Converted/Lost) — but the live DB has TWO
// separate columns for these (leads.status = funnel stage, leads.lead_quality
// = temperature), each with its own CHECK constraint. Writing "Cold" or
// "HOT" into `status` violated leads_status_check on every single insert.
export const LEAD_STAGES = ["NEW", "CONTACTED", "NURTURING", "APPOINTMENT_FIXED", "CONVERTED", "LOST"] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
export const LEAD_STAGE_LABELS: Record<LeadStage, string> = {
  NEW: "New", CONTACTED: "Contacted", NURTURING: "Nurturing",
  APPOINTMENT_FIXED: "Appointment Fixed", CONVERTED: "Converted", LOST: "Lost",
};

export const LEAD_QUALITIES = ["HOT", "WARM", "COLD"] as const;
export type LeadQuality = (typeof LEAD_QUALITIES)[number];

// Once leads volume is large (thousands+), the plain list (capped at 500,
// most-recent-first) can't be how anyone finds an older lead — this is
// the server-side search that makes that possible regardless of table size.
export async function searchLeads(term: string) {
  // Staff see the app number as "SYS-13217" but it is stored as "YHC-13217".
  const t = sanitizeOrFilterTerm(term).replace(/^sys-/i, "YHC-");
  if (!t) return [];
  const like = `%${t}%`;
  const { data, error } = await supabase
    .from("leads")
    .select("*")
    .or(`name.ilike.${like},mobile.ilike.${like},lead_source.ilike.${like}`)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw dataLoadError(error);
  return data ?? [];
}

// Real counts via COUNT queries — independent of fetchLeads()'s 500-row
// display cap, so these numbers stay accurate no matter how large the
// leads table gets (30k+ imported leads would otherwise make the
// client-side-computed stats wildly wrong, since they'd only reflect
// whichever 500 rows happened to load).
export async function fetchLeadStats() {
  const [total, hot, converted, newToday, repeats] = await Promise.all([
    supabase.from("leads").select("id", { count: "exact", head: true }),
    supabase.from("leads").select("id", { count: "exact", head: true }).eq("lead_quality", "HOT"),
    supabase.from("leads").select("id", { count: "exact", head: true }).eq("status", "CONVERTED"),
    supabase.from("leads").select("id", { count: "exact", head: true }).gte("created_at", istDayStart(today())),
    supabase.from("lead_repeat_enquiries").select("id", { count: "exact", head: true }),
  ]);
  return {
    total: total.count ?? 0,
    // Every JustDial sheet row is one enquiry; a person searching again
    // doesn't get a second lead card, so enquiries = leads + repeats.
    repeatEnquiries: repeats.count ?? 0,
    totalEnquiries: (total.count ?? 0) + (repeats.count ?? 0),
    hot: hot.count ?? 0,
    converted: converted.count ?? 0,
    newToday: newToday.count ?? 0,
  };
}

// ---------- Repeat-enquiry detection (same mobile, multiple lead rows) ----------
// A patient who enquires more than once — same complaint re-asked, or a
// different symptom/disease each time — is worth flagging to staff: either
// they're genuinely persistent (higher-priority follow-up) or they're
// confused about what they already asked. Computed only for whichever
// mobiles are currently on screen (the visible 500-row list or a search
// result), not the whole table, same bounded-scope pattern as the rest of
// this file's lead queries — a full-table GROUP BY isn't needed for a
// per-screen badge and would cost far more than it's worth at 30k+ rows.
// Full chronological history, not just a count+dedup'd disease list (16
// Oct 2026, Dr. Yadav: "clear mention ho pehle kis cheez ke liye search
// hui thi, ab kiske liye hai, aur kaunsi baar search kiya hai") — staff
// needs to read back the actual sequence (1st time X, 2nd time Y, ...),
// not just an unordered disease list, especially when the SAME disease
// was searched more than once (the old dedup'd-diseases version would
// have silently collapsed that into one entry, hiding that it was a
// repeat of the same complaint).
export interface LeadRepeatOccurrence {
  date: string; // created_at, ISO
  disease: string; // "" if disease_interest was blank on that row
}
export interface LeadRepeatInfo {
  count: number;
  occurrences: LeadRepeatOccurrence[]; // oldest first, so occurrences[0] is "1st time"
}
export async function fetchLeadRepeatInfo(mobiles: string[]): Promise<Map<string, LeadRepeatInfo>> {
  const uniqueMobiles = Array.from(new Set(mobiles.filter((m) => m && m.length === 10)));
  const result = new Map<string, LeadRepeatInfo>();
  if (uniqueMobiles.length === 0) return result;
  const CHUNK = 300;
  const rows: { mobile: string; disease_interest: string | null; created_at: string }[] = [];
  for (let i = 0; i < uniqueMobiles.length; i += CHUNK) {
    const slice = uniqueMobiles.slice(i, i + CHUNK);
    const { data, error } = await supabase
      .from("leads")
      .select("mobile, disease_interest, created_at")
      .in("mobile", slice)
      .order("created_at", { ascending: true }) // oldest first — occurrences[0] is "1st time"
      .limit(1000);
    if (error) throw dataLoadError(error);
    rows.push(...(data ?? []));
  }
  // Repeat JustDial searches that sync-justdial-leads logged instead of
  // creating a second lead row (migration 0088, 16 Oct 2026) — without
  // these, a mobile that re-searched JustDial 3 times after already being
  // a lead would show as "not a repeat" (only 1 row in `leads`), hiding
  // exactly the history Dr. Yadav wants staff to see.
  for (let i = 0; i < uniqueMobiles.length; i += CHUNK) {
    const slice = uniqueMobiles.slice(i, i + CHUNK);
    const { data, error } = await supabase
      .from("lead_repeat_enquiries")
      .select("mobile, disease_interest, occurred_at")
      .in("mobile", slice)
      .order("occurred_at", { ascending: true })
      .limit(5000);
    if (error) throw dataLoadError(error);
    for (const r of data ?? []) rows.push({ mobile: r.mobile, disease_interest: r.disease_interest, created_at: r.occurred_at });
  }
  const byMobile = new Map<string, { disease_interest: string | null; created_at: string }[]>();
  for (const r of rows) {
    if (!byMobile.has(r.mobile)) byMobile.set(r.mobile, []);
    byMobile.get(r.mobile)!.push(r);
  }
  for (const [mobile, entries] of byMobile) {
    entries.sort((a, b) => a.created_at.localeCompare(b.created_at)); // merge leads + repeat-log, oldest first
    if (entries.length < 2) continue; // not a repeat
    result.set(mobile, {
      count: entries.length,
      occurrences: entries.map((e) => ({ date: e.created_at, disease: (e.disease_interest ?? "").trim() })),
    });
  }
  return result;
}

// ---------- Lead WhatsApp templates — disease-category drafts (staff-reviewed, manual send) ----------
// IMPORTANT, read before changing wording: NCH's 29 Jan 2026 (BERH) circular
// already bans misleading advertisements and false affiliation/approval
// claims over social/electronic media for homoeopathy practitioners, and
// NMC's 6 Oct 2026 "Ethical Advertising" guidelines (not directly binding on
// NCH-registered doctors, but an explicit signal of where NCH is likely
// headed next) additionally ban: guaranteed-outcome language, patient
// testimonials/success-stories used for promotion, and require qualification
// + registration-number disclosure on promotional communication. These
// defaults are written as factual/informational replies to a person who
// already enquired — not promotional pitches — on purpose. Keep edits in
// that lane: no "best/guaranteed/100% cure" language, no testimonials.
// Owner-editable (Owner Control) so wording can be refined without a code
// change — and so Dr. Yadav, not this file, owns the final text.
export const DISEASE_CATEGORIES = [
  "SKIN", "AUTOIMMUNE", "CANCER", "RENAL", "GENETIC", "AUTISM", "NERVOUS",
  "CHILDREN", "WOMEN", "MEN", "RESPIRATORY", "DIGESTIVE", "HORMONAL",
  "MENTAL", "JOINT_BONE", "CARDIAC", "SEXUAL", "HOMEOPATHY_DIRECT", "GENERAL",
] as const;
export type DiseaseCategory = (typeof DISEASE_CATEGORIES)[number];

export const DISEASE_CATEGORY_LABELS: Record<DiseaseCategory, string> = {
  SKIN: "Skin Diseases", AUTOIMMUNE: "Autoimmune Diseases", CANCER: "Cancer Support",
  RENAL: "Kidney & Renal Diseases", GENETIC: "Genetic & Rare Diseases",
  AUTISM: "Autism & Child Development", NERVOUS: "Nervous System Disorders",
  CHILDREN: "Children's Health", WOMEN: "Women's Health", MEN: "Men's Health",
  RESPIRATORY: "Respiratory Diseases", DIGESTIVE: "Digestive Diseases",
  HORMONAL: "Hormonal & Endocrine", MENTAL: "Mental Health",
  JOINT_BONE: "Joint & Bone Diseases", CARDIAC: "Cardiac & Heart Support",
  SEXUAL: "Sexual Health", HOMEOPATHY_DIRECT: "Direct Homeopathy Enquiry",
  GENERAL: "Unclassified",
};

// Keyword match, most-specific categories checked first (AUTISM before the
// broader GENETIC, for example) — approximate on purpose, a free-text field
// staff typed ("Hair fall", "PCOD" etc.) will never map perfectly. Extend
// this list as real disease_interest values show up that land in GENERAL
// when they shouldn't.
const DISEASE_KEYWORDS: [DiseaseCategory, string[]][] = [
  ["AUTISM", ["autism", "add", "adhd", "speech delay", "developmental delay"]],
  ["CANCER", ["cancer", "tumou", "tumor", "oncolog", "chemo"]],
  ["RENAL", ["kidney", "renal", "creatinine", "dialysis", "nephro"]],
  ["GENETIC", ["genetic", "rare disease", "down syndrome", "muscular dystrophy"]],
  ["NERVOUS", ["nerve", "neuro", "paralysis", "migraine", "epilepsy", "seizure", "parkinson", "sciatica", "numbness", "headache"]],
  ["WOMEN", ["pcod", "pcos", "menstrual", "period", "infertility", "menopause", "uterus", "breast", "pregnan", "leucorrhea"]],
  ["MEN", ["prostate", "erectile", "male infertility", "sperm", "urolog"]],
  ["SEXUAL", ["sexual", "std", "hiv", "genital", "herpes"]],
  ["RESPIRATORY", ["asthma", "breathing", "cough", "sinus", "bronchitis", "allerg", "pulmo"]],
  ["DIGESTIVE", ["stomach", "acidity", "gas", "constipation", "ibs", "colitis", "piles", "digestion", "liver", "fissure"]],
  ["HORMONAL", ["thyroid", "hormone", "diabetes", "obesity", "weight"]],
  ["MENTAL", ["anxiety", "depression", "stress", "insomnia", "sleep", "ocd"]],
  ["JOINT_BONE", ["joint", "arthritis", "knee", "back pain", "spondylitis", "osteoporosis", "bone", "rheumat"]],
  ["CARDIAC", ["heart", "cardiac", "blood pressure", " bp", "cholesterol"]],
  ["AUTOIMMUNE", ["autoimmune", "lupus", "sjogren", "scleroderma"]],
  ["CHILDREN", ["child", "kids", "bedwetting", "bed wetting", "paediat", "pediatric"]],
  ["SKIN", ["skin", "psoriasis", "eczema", "vitiligo", "acne", "pimple", "rash", "dermat", "hair fall", "hair loss", "baldness", "alopecia", "wart", "fungal"]],
  ["HOMEOPATHY_DIRECT", ["homeopath", "homeo clinic", "homeo hospital", "homeo doctor"]],
];

export function classifyDiseaseCategory(diseaseInterest: string | null | undefined): DiseaseCategory {
  const text = (diseaseInterest ?? "").toLowerCase();
  if (!text.trim()) return "GENERAL";
  for (const [category, keywords] of DISEASE_KEYWORDS) {
    if (keywords.some((k) => text.includes(k))) return category;
  }
  return "GENERAL";
}

// Reads a repeat-searcher's history and says what it most likely means, so
// the caller knows how to open the call (Dr. Yadav, 19 Oct 2026). Hints,
// not verdicts — thresholds were picked against the real top repeaters
// (e.g. 17 searches across 6 specialties; 14 "Homeopathic Doctors"
// searches in ~6 weeks; 9 "Neurologists" over 1.5 years).
export type RepeatPatternKind =
  | "BRAND" | "SUSPICIOUS" | "MANY_PROBLEMS" | "WANTS_HOMEOPATHY" | "URGENT_SAME" | "SAME_AGAIN" | "NEW_PROBLEM_LATER" | "NEW_PROBLEM_SOON";
export interface RepeatPattern { kind: RepeatPatternKind; text: string }

const DAY_MS = 86_400_000;

function gapText(days: number): string {
  if (days < 1) return "usi din";
  if (days < 60) return `${days} din baad`;
  return `${Math.round(days / 30)} mahine baad`;
}

export function describeRepeatPattern(occurrences: { date: string; disease: string }[]): RepeatPattern | null {
  if (occurrences.length < 2) return null;
  const occ = [...occurrences].sort((a, b) => a.date.localeCompare(b.date));
  const times = occ.map((o) => new Date(o.date).getTime());
  const cats = occ.map((o) => classifyDiseaseCategory(o.disease));
  const distinct = new Set(cats.filter((c) => c !== "GENERAL")).size;

  const brandHits = occ.filter((o) => /yadav\s*homeo/i.test(o.disease)).length;
  if (brandHits * 2 >= occ.length) {
    return { kind: "BRAND", text: `Clinic ka naam ${brandHits} baar search kiya — shayad purana patient hai jo number dhoondhta hai. Patient list me mobile check karein.` };
  }

  let densest = 1;
  for (let i = 0, j = 0; j < times.length; j++) {
    while (times[j] - times[i] > 60 * DAY_MS) i++;
    densest = Math.max(densest, j - i + 1);
  }
  const spanDays = Math.round((times[times.length - 1] - times[0]) / DAY_MS);
  if (densest >= 5 || (distinct >= 4 && spanDays <= 180)) {
    const why = densest >= 5 ? `2 mahine ke andar ${densest} baar search` : `${spanDays} din me ${distinct} alag tarah ke doctor`;
    return { kind: "SUSPICIOUS", text: `${why} — competitor ya agent ho sakta hai. Call par pehle poochhein kis ke liye dhoondh rahe hain.` };
  }
  if (distinct >= 4) {
    return { kind: "MANY_PROBLEMS", text: `${Math.round(spanDays / 30)} mahine me ${distinct} alag takleef ke doctor — ya to poora parivaar yahin se doctor dhoondhta hai, ya koi agent. Call par poochhein.` };
  }

  const label = (c: DiseaseCategory) => DISEASE_CATEGORY_LABELS[c];
  // "Homeopathic Doctors" / unknown names a way of treating, not a problem;
  // compare against the last real specialty before it.
  const isReal = (c: DiseaseCategory) => c !== "GENERAL" && c !== "HOMEOPATHY_DIRECT";
  const last = cats[cats.length - 1];
  const earlierReal = cats.slice(0, -1).reverse().find(isReal);
  if (last === "HOMEOPATHY_DIRECT" && earlierReal) {
    return { kind: "WANTS_HOMEOPATHY", text: `Pehle ${label(earlierReal)} ke liye doctor dhoondha tha, ab seedha homeopathy dhoondh raha hai — shayad doosre ilaaj se aaram nahi mila. Achha mauka hai, jaldi call karein.` };
  }
  const prev = isReal(last) && earlierReal ? earlierReal : cats[cats.length - 2];
  const gapDays = Math.round((times[times.length - 1] - times[times.length - 2]) / DAY_MS);
  if (prev === last) {
    if (gapDays <= 2) {
      return { kind: "URGENT_SAME", text: `Wahi takleef ke liye ${gapText(gapDays)} dobara search — abhi zaroorat hai, jaldi call karein.` };
    }
    const what = last === "HOMEOPATHY_DIRECT" || last === "GENERAL" ? "Homeopathy doctor" : label(last);
    return { kind: "SAME_AGAIN", text: `${what} dobara, ${gapText(gapDays)} — lagta hai abhi tak aaram nahi mila. Call par yahi poochhein ki ab tak kya ilaaj liya.` };
  }
  if (gapDays > 90) {
    return { kind: "NEW_PROBLEM_LATER", text: `${gapText(gapDays)} nayi takleef: pehle ${label(prev)}, ab ${label(last)} — ho sakta hai ghar me kisi aur ke liye ho.` };
  }
  return { kind: "NEW_PROBLEM_SOON", text: `${gapText(gapDays)} alag takleef: pehle ${label(prev)}, ab ${label(last)} — ek se zyada problem, ya parivaar me kisi aur ke liye.` };
}

export type LeadWhatsAppTemplates = Record<DiseaseCategory, string>;

// {name} is substituted with the lead's name; {disclosure} with the
// clinic's disclosure line below (qualification + registration number —
// set this in Owner Control before actually sending anything, the
// placeholder below is deliberately obvious/incomplete so it can't go out
// unnoticed).
//
// Pain-first welcome per category (17 Oct 2026, Dr. Yadav). No name on
// purpose: the lead searched for a different specialist and many JustDial
// rows are literally "Justdial User". Mirrors the LEAD_WELCOME_<CAT>
// AiSensy templates, which carry the same options as tap buttons.
export interface LeadWelcomeContent {
  searched: string;
  pain: string;
  question: string;
  options: [string, string, string];
  concern: string; // fills {{1}} in the follow-up (no-reply) templates
}

export const LEAD_WELCOME_CONTENT: Record<DiseaseCategory, LeadWelcomeContent> = {
  NERVOUS: {
    searched: "Aapne haal hi mein sar dard, chakkar ya nas (nerve) se judi problem ke liye online search kiya tha.",
    pain: "Baar-baar ka dard sirf body ko nahi thakata — kaam, neend aur mood, sab par asar padta hai. Hum pehle aapki takleef achhe se samajhna chahte hain.",
    question: "Aapko sabse zyada kya pareshan karta hai?",
    options: ["Sar dard / Migraine", "Chakkar aana", "Nas ka dard"],
    concern: "sar dard ya chakkar",
  },
  SKIN: {
    searched: "Aapne haal hi mein skin ya baalon ki problem ke liye online search kiya tha.",
    pain: "Skin ki takleef sirf khujli ya daag nahi hoti — kai baar log doosron ke saamne jaane mein bhi jhijhakne lagte hain. Hum pehle aapki problem achhe se samajhna chahte hain.",
    question: "Aapki problem kis tarah ki hai?",
    options: ["Khujli / Eczema", "Psoriasis / Daag", "Baal jhadna"],
    concern: "skin aur baalon ki takleef",
  },
  CHILDREN: {
    searched: "Aapne haal hi mein bachche ki sehat ke liye online search kiya tha.",
    pain: "Bachcha baar-baar beemar pade to poora ghar pareshan rehta hai — aur har baar strong dawai dena bhi man ko theek nahi lagta. Hum pehle bachche ki takleef samajhna chahte hain.",
    question: "Bachche ko kya pareshani hai?",
    options: ["Baar-baar sardi", "Pet / Bhookh kam", "Kuch aur"],
    concern: "bachche ki baar-baar ki beemari",
  },
  DIGESTIVE: {
    searched: "Aapne haal hi mein pet ya paachan (digestion) ki problem ke liye online search kiya tha.",
    pain: "Pet theek na ho to din bhar bechaini rehti hai — khana, neend aur kaam, sab par asar padta hai. Hum pehle aapki takleef samajhna chahte hain.",
    question: "Sabse zyada kya pareshan karta hai?",
    options: ["Gas / Acidity", "Kabz / IBS", "Piles / Fissure"],
    concern: "pet aur paachan ki takleef",
  },
  RESPIRATORY: {
    searched: "Aapne haal hi mein saans, asthma ya allergy ki problem ke liye online search kiya tha.",
    pain: "Saans phoolna ya baar-baar ki allergy — har mausam badalne par fikar hone lagti hai. Hum pehle aapki takleef samajhna chahte hain.",
    question: "Aapki problem kis tarah ki hai?",
    options: ["Asthma / Saans", "Allergy / Cheenk", "Purani khansi"],
    concern: "saans aur allergy ki takleef",
  },
  HOMEOPATHY_DIRECT: {
    searched: "Aapne haal hi mein homeopathic doctor ke liye online search kiya tha.",
    pain: "Homeopathy mein ilaaj sirf bimari ke naam se nahi, poore vyakti ko samajh kar hota hai — isliye hum pehle aapki takleef jaanna chahte hain.",
    question: "Aap kis problem ke liye ilaaj dhoondh rahe hain?",
    options: ["Skin / Baal", "Bachche ke liye", "Kuch aur"],
    concern: "purani bimariyon",
  },
  MEN: {
    searched: "Aapne haal hi mein peshaab, pathri ya prostate se judi problem ke liye online search kiya tha.",
    pain: "Aisi takleef ke baare mein baat karna aasaan nahi hota — yahan aapki har baat poori tarah confidential rehti hai.",
    question: "Aapki problem kis tarah ki hai?",
    options: ["Peshaab ki takleef", "Pathri / Stone", "Prostate"],
    concern: "peshaab ya prostate ki takleef",
  },
  RENAL: {
    searched: "Aapne haal hi mein kidney se judi problem ke liye online search kiya tha.",
    pain: "Kidney ki report mein gadbad aaye ya pathri ka dard ho — chinta hona swabhavik hai. Hum pehle aapki poori sthiti samajhna chahte hain.",
    question: "Aapki problem kya hai?",
    options: ["Kidney stone", "Report gadbad hai", "Kuch aur"],
    concern: "kidney ki takleef",
  },
  JOINT_BONE: {
    searched: "Aapne haal hi mein jodon ya haddiyon ke dard ke liye online search kiya tha.",
    pain: "Jodon ka dard chalna, uthna-baithna aur seedhiyaan chadhna, sab mushkil kar deta hai. Hum pehle aapki takleef samajhna chahte hain.",
    question: "Dard sabse zyada kahan hai?",
    options: ["Ghutno ka dard", "Kamar / Gardan", "Arthritis / Sujan"],
    concern: "jodon ke dard",
  },
  CANCER: {
    searched: "Aapne haal hi mein cancer se judi jaankari ke liye online search kiya tha.",
    pain: "Ilaaj ke dauraan mareez aur parivaar dono bahut kuch jhelte hain. Hum oncologist ka ilaaj band karne ki salah kabhi nahi dete — homeopathy sirf saath mein supportive care ke roop mein di jaati hai.",
    question: "Aap kis baare mein baat karna chahenge?",
    options: ["Side effects", "Kamzori / Thakaan", "Doctor se baat"],
    concern: "is takleef",
  },
  AUTISM: {
    searched: "Aapne haal hi mein bachche ke development ya autism se judi chinta ke liye online search kiya tha.",
    pain: "Har bachcha alag hota hai — aur parents ke liye har chhota sudhaar bahut maayne rakhta hai. Hum pehle bachche ko achhe se samajhna chahte hain.",
    question: "Sabse zyada chinta kis baat ki hai?",
    options: ["Bolna / Speech", "Dhyan / Behaviour", "Neend / Gussa"],
    concern: "bachche ke development",
  },
  AUTOIMMUNE: {
    searched: "Aapne haal hi mein autoimmune bimari ke liye online search kiya tha.",
    pain: "Autoimmune bimari lambi chalti hai — dard aur thakaan roz ki ladaai ban jaate hain. Hum pehle aapki poori sthiti samajhna chahte hain.",
    question: "Kaunsi condition hai?",
    options: ["Rheumatoid arthritis", "Lupus / SLE", "Kuch aur"],
    concern: "autoimmune bimari",
  },
  SEXUAL: {
    searched: "Aapne haal hi mein ek private health problem ke liye online search kiya tha.",
    pain: "Aisi baat kisi se karna aasaan nahi hota — yahan aapki har baat poori tarah confidential rehti hai.",
    question: "Aap kaise baat karna chahenge?",
    options: ["Private call", "Pehle chat par", "Fees / timing"],
    concern: "is takleef",
  },
  WOMEN: {
    searched: "Aapne haal hi mein periods, PCOD ya mahilaon ki sehat se judi problem ke liye online search kiya tha.",
    pain: "Periods ki gadbadi ya PCOD — har mahine ki pareshani aur aage ki chinta, dono saath chalti hain. Hum pehle aapki takleef samajhna chahte hain.",
    question: "Aapki problem kis tarah ki hai?",
    options: ["PCOD / PCOS", "Periods ki problem", "Kuch aur"],
    concern: "periods ya PCOD ki takleef",
  },
  HORMONAL: {
    searched: "Aapne haal hi mein thyroid ya hormone se judi problem ke liye online search kiya tha.",
    pain: "Thakaan, wazan badhna, mood badalna — hormone ki gadbadi roz ki zindagi par asar daalti hai. Hum pehle aapki takleef samajhna chahte hain.",
    question: "Aapki problem kya hai?",
    options: ["Thyroid", "Wazan / Sugar", "Kuch aur"],
    concern: "thyroid ya hormone ki takleef",
  },
  MENTAL: {
    searched: "Aapne haal hi mein neend, tension ya ghabrahat se judi problem ke liye online search kiya tha.",
    pain: "Ye takleef bahar se dikhti nahi, par andar se poori tarah thaka deti hai. Hum pehle aapki baat dhyan se samajhna chahte hain.",
    question: "Sabse zyada kya pareshan karta hai?",
    options: ["Neend nahi aati", "Ghabrahat / Tension", "Kuch aur"],
    concern: "neend aur tension ki takleef",
  },
  CARDIAC: {
    searched: "Aapne haal hi mein BP ya heart se judi problem ke liye online search kiya tha.",
    pain: "Lambi chalne wali dawai aur sehat ki fikar, dono saath chalti hain. Hum chal rahi dawai band karne ki salah kabhi nahi dete — homeopathy saath mein supportive care ke roop mein di jaati hai.",
    question: "Aapki problem kya hai?",
    options: ["High BP", "Cholesterol", "Kuch aur"],
    concern: "BP ya heart ki takleef",
  },
  GENETIC: {
    searched: "Aapne haal hi mein genetic ya rare bimari se judi jaankari ke liye online search kiya tha.",
    pain: "Aisi bimari mein sahi jaankari milna hi mushkil hota hai. Hum pehle aapki poori sthiti samajhna chahte hain.",
    question: "Aap kaise aage badhna chahenge?",
    options: ["Doctor se baat", "Pehle jaankari", "Fees / timing"],
    concern: "is bimari",
  },
  GENERAL: {
    searched: "Aapne haal hi mein hamare baare mein jaankari maangi thi.",
    pain: "Hum pehle aapki takleef achhe se samajhna chahte hain, taaki sahi salah de sakein.",
    question: "Aap kaise aage badhna chahenge?",
    options: ["Apni problem batani", "Fees / timing", "Doctor se baat"],
    concern: "aapki takleef",
  },
};

// Staff send these by hand from their own WhatsApp (no tap buttons there),
// so the options become numbers to reply with.
export const DEFAULT_LEAD_WHATSAPP_TEMPLATES: LeadWhatsAppTemplates = DISEASE_CATEGORIES.reduce((acc, cat) => {
  const c = LEAD_WELCOME_CONTENT[cat];
  acc[cat] =
    `Namaste 🙏\nYe message Yadav Homeo Clinic, Jaipur se hai. ${c.searched}\n\n${c.pain}\n\n` +
    `${c.question} Bas number likh kar reply karein:\n1. ${c.options[0]}\n2. ${c.options[1]}\n3. ${c.options[2]}\n\n{disclosure}`;
  return acc;
}, {} as LeadWhatsAppTemplates);

export const DEFAULT_LEAD_WHATSAPP_DISCLOSURE =
  "— [Doctor ka naam], BHMS, Regd. No. [yahan daalo] (Owner Control → Lead Messages se set karo)";

export async function fetchLeadWhatsAppTemplates(): Promise<{ templates: LeadWhatsAppTemplates; disclosure: string }> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "lead_whatsapp_templates").maybeSingle();
  if (error) throw error;
  let parsed: { templates?: Partial<LeadWhatsAppTemplates>; disclosure?: string } = {};
  if (data?.value) {
    try { parsed = JSON.parse(data.value); } catch { /* keep defaults */ }
  }
  return {
    templates: { ...DEFAULT_LEAD_WHATSAPP_TEMPLATES, ...(parsed.templates ?? {}) },
    disclosure: parsed.disclosure ?? DEFAULT_LEAD_WHATSAPP_DISCLOSURE,
  };
}

export async function saveLeadWhatsAppTemplates(templates: LeadWhatsAppTemplates, disclosure: string) {
  await upsertSetting("lead_whatsapp_templates", JSON.stringify({ templates, disclosure }));
}

// Builds the ready-to-review draft for one lead — still a manual send (opens
// WhatsApp with this text prefilled; staff reviews/edits, then taps send
// themselves). No automated/API send is wired to this on purpose.
export function buildLeadWhatsAppDraft(
  lead: { name: string; disease_interest?: string | null },
  templates: LeadWhatsAppTemplates,
  disclosure: string,
): { category: DiseaseCategory; text: string } {
  const category = classifyDiseaseCategory(lead.disease_interest);
  const body = templates[category] ?? DEFAULT_LEAD_WHATSAPP_TEMPLATES[category];
  const text = body.replace(/\{name\}/g, lead.name || "").replace(/\{disclosure\}/g, disclosure);
  return { category, text };
}

// ---------- Follow-up CRM WhatsApp drafts (14 Oct 2026) ----------
// Same disease-category machinery as the Lead CRM drafts above (same
// DISEASE_CATEGORIES/classifyDiseaseCategory — a follow-up patient's
// primary_disease classifies exactly like a lead's disease_interest did),
// different default wording: this is a "your follow-up is due" nudge to
// someone who's ALREADY a patient, not a reply to a fresh enquiry. Same
// NCH-safe, factual, staff-reviewed-before-send design as the lead
// version — see DEFAULT_LEAD_WHATSAPP_TEMPLATES's comment above for the
// compliance reasoning, it applies identically here.
const FOLLOWUP_TEMPLATE_BODY =
  "Namaste {name} ji, Yadav Homeo Clinic se. Aapki follow-up due hai — dawai continue rakhne aur progress check karne ke liye ek baar clinic visit ya call zaroor karein. Koi dikkat ho rahi ho to bataiye, hum madad karte hain.\n\n{disclosure}";

export const DEFAULT_FOLLOWUP_WHATSAPP_TEMPLATES: LeadWhatsAppTemplates = DISEASE_CATEGORIES.reduce((acc, cat) => {
  acc[cat] = FOLLOWUP_TEMPLATE_BODY;
  return acc;
}, {} as LeadWhatsAppTemplates);

export async function fetchFollowupWhatsAppTemplates(): Promise<{ templates: LeadWhatsAppTemplates; disclosure: string }> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "followup_whatsapp_templates").maybeSingle();
  if (error) throw error;
  let parsed: { templates?: Partial<LeadWhatsAppTemplates>; disclosure?: string } = {};
  if (data?.value) {
    try { parsed = JSON.parse(data.value); } catch { /* keep defaults */ }
  }
  return {
    templates: { ...DEFAULT_FOLLOWUP_WHATSAPP_TEMPLATES, ...(parsed.templates ?? {}) },
    disclosure: parsed.disclosure ?? DEFAULT_LEAD_WHATSAPP_DISCLOSURE,
  };
}

export async function saveFollowupWhatsAppTemplates(templates: LeadWhatsAppTemplates, disclosure: string) {
  await upsertSetting("followup_whatsapp_templates", JSON.stringify({ templates, disclosure }));
}

export function buildFollowupWhatsAppDraft(
  patient: { name: string; primary_disease?: string | null },
  templates: LeadWhatsAppTemplates,
  disclosure: string,
): { category: DiseaseCategory; text: string } {
  const category = classifyDiseaseCategory(patient.primary_disease);
  const body = templates[category] ?? DEFAULT_FOLLOWUP_WHATSAPP_TEMPLATES[category];
  const text = body.replace(/\{name\}/g, patient.name || "").replace(/\{disclosure\}/g, disclosure);
  return { category, text };
}

// ---------- Lead source tracking (TASK 5, fixed 05 Aug — see migration 0030) ----------
// CRITICAL FIX (05 Aug): these values used to be Title-Case free strings
// ("Walk-in", "JustDial"...) that DON'T match the live `leads_lead_source_check`
// CHECK constraint, which only allows the exact uppercase set below. Every
// insert using the old values was failing silently at the DB layer — this
// is why the live leads table had 0 rows despite a fully-built UI. Values
// here are the DB's canonical vocabulary; LEAD_SOURCE_LABELS is what staff
// actually see on screen.
export const LEAD_SOURCES = [
  "WALK_IN",
  "JUSTDIAL",
  "WHATSAPP",
  "INSTAGRAM",
  "FACEBOOK",
  "GOOGLE",
  "REFERRAL",
  "YOUTUBE",
  "OTHER",
] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

export const LEAD_SOURCE_LABELS: Record<LeadSource, string> = {
  WALK_IN: "Walk-in",
  JUSTDIAL: "JustDial",
  WHATSAPP: "WhatsApp",
  INSTAGRAM: "Instagram",
  FACEBOOK: "Facebook",
  GOOGLE: "Google",
  REFERRAL: "Referral",
  YOUTUBE: "YouTube",
  OTHER: "Other",
};

// Per-source capture criteria — what's required/expected when a lead comes
// in from each channel, and how it actually reaches the leads table today.
// Shown in the Add Lead form (conditional fields) and documented here so
// it doesn't live only in one person's head.
export const LEAD_SOURCE_CRITERIA: Record<LeadSource, { capture: "auto" | "manual"; required: string[]; note: string }> = {
  WALK_IN: { capture: "manual", required: ["name", "mobile"], note: "Reception adds on the spot when someone walks in or calls without an online trail." },
  JUSTDIAL: { capture: "auto", required: ["name", "mobile"], note: "Pabbly → Apps Script → justdial-lead-webhook (HMAC-secured). Auto lead_quality=HOT, auto LEAD_WELCOME WhatsApp." },
  WHATSAPP: { capture: "manual", required: ["name", "mobile"], note: "Staff logs when a fresh number messages the clinic WhatsApp. Auto-capture via AiSensy incoming webhook is on the roadmap, not built yet." },
  INSTAGRAM: { capture: "manual", required: ["name", "mobile"], note: "DM/comment enquiry — staff logs manually. Meta Lead Ads webhook not built yet." },
  FACEBOOK: { capture: "manual", required: ["name", "mobile"], note: "Same as Instagram — manual today, Meta webhook is a future upgrade." },
  GOOGLE: { capture: "manual", required: ["name", "mobile"], note: "Search/Maps/Ads enquiry call — manual today, Google Ads lead-form webhook is a future upgrade." },
  REFERRAL: { capture: "manual", required: ["name", "mobile", "referred_by_patient_id"], note: "Must link the referring patient — used for thank-you follow-up and future incentive tracking." },
  YOUTUBE: { capture: "manual", required: ["name", "mobile"], note: "Comment/DM enquiry — manual." },
  OTHER: { capture: "manual", required: ["name", "mobile"], note: "Catch-all — use the Notes field to say what it actually was." },
};

export function normalizeLeadSource(raw: string | null | undefined): LeadSource {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s) return "OTHER";
  if (/walk|opd|clinic/.test(s)) return "WALK_IN";
  if (/refer/.test(s)) return "REFERRAL";
  if (/just ?dial|^jd$/.test(s)) return "JUSTDIAL";
  if (/google|gmb|search|ads?$/.test(s)) return "GOOGLE";
  if (/facebook|fb|meta/.test(s)) return "FACEBOOK";
  if (/insta|ig$/.test(s)) return "INSTAGRAM";
  if (/whats ?app|wa$/.test(s)) return "WHATSAPP";
  if (/you ?tube|yt$/.test(s)) return "YOUTUBE";
  return "OTHER";
}

// ---------- Owner-extensible lead sources (06 Aug, migration 0033) ----------
// The 9 above are the well-known/built-in set (with real per-source
// criteria text). Beyond that, Dr. Yadav asked for an "Add More" option —
// a new ad platform (IndiaMART, Sulekha, whatever comes next) shouldn't
// need a code change. leads.lead_source is now a foreign key into
// public.lead_sources instead of a hardcoded CHECK list, so adding a row
// here IS the whole operation — external-lead-webhook validates against
// this same live table, so a newly-added source works immediately for
// anything already configured to send it.
export interface LeadSourceRow { code: string; label: string; active: boolean }

export async function fetchLeadSources(): Promise<LeadSourceRow[]> {
  const { data, error } = await supabase.from("lead_sources").select("code, label, active").order("label");
  if (error) {
    console.error("fetchLeadSources failed:", error.message);
    // Never let a fetch failure block the Add-Lead form entirely — fall
    // back to the built-in set so staff can still add a lead.
    return LEAD_SOURCES.map((code) => ({ code, label: LEAD_SOURCE_LABELS[code], active: true }));
  }
  return data ?? [];
}

export async function addLeadSource(label: string): Promise<{ success: boolean; error: string | null; code?: string }> {
  const clean = label.trim();
  if (!clean) return { success: false, error: "Naam zaroori hai" };
  // Deterministic code from the label — "IndiaMART" -> "INDIAMART", "Just Dial 2" -> "JUST_DIAL_2".
  const code = clean.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
  if (!code) return { success: false, error: "Valid naam do (letters/numbers)" };
  const { error } = await supabase.from("lead_sources").insert({ code, label: clean });
  if (error) {
    if (error.code === "23505") return { success: false, error: "Ye source pehle se hai" };
    return { success: false, error: error.message };
  }
  return { success: true, error: null, code };
}

export async function setLeadSourceActive(code: string, active: boolean) {
  const { error } = await supabase.from("lead_sources").update({ active }).eq("code", code);
  return { success: !error, error: error?.message ?? null };
}

/**
 * Per-source counts, computed with COUNT queries (never from the capped
 * 500-row list) so the numbers stay honest at 30k+ leads.
 *
 * `leads` = enquiries received, `converted` = those that became patients,
 * `patients` = patients whose own lead_source says they came from there
 * (covers walk-ins that never existed as a lead row at all).
 */
export async function fetchLeadSourceStats(): Promise<
  { source: LeadSource; leads: number; converted: number; patients: number }[]
> {
  const results = await Promise.all(
    LEAD_SOURCES.map(async (source) => {
      const [leadsRes, convRes, patRes] = await Promise.all([
        supabase.from("leads").select("id", { count: "exact", head: true }).eq("lead_source", source),
        supabase
          .from("leads")
          .select("id", { count: "exact", head: true })
          .eq("lead_source", source)
          .eq("status", "CONVERTED"),
        supabase.from("patients").select("id", { count: "exact", head: true }).eq("lead_source", source),
      ]);
      return {
        source,
        leads: leadsRes.count ?? 0,
        converted: convRes.count ?? 0,
        patients: patRes.count ?? 0,
      };
    }),
  );
  // Busiest source first; hide the sources with literally nothing in them so
  // the reception screen doesn't show eight rows of zeros.
  return results
    .filter((r) => r.leads > 0 || r.patients > 0)
    .sort((a, b) => b.leads + b.patients - (a.leads + a.patients));
}

// Disease-category breakdown (16 Oct 2026, Dr. Yadav: "kaunsi category
// humare liye sabse jyada kaam kar rahi hai") — same idea as
// fetchLeadSourceStats above, but category isn't a real column (it's
// derived from disease_interest via classifyDiseaseCategory, same
// classifier the WhatsApp drafts use), so this can't just .eq() + count()
// per category. Scans disease_interest + status for every lead
// (paginated, narrow columns only) and classifies client-side — the same
// classifier everywhere means this breakdown, the WhatsApp draft picked
// for a lead, and the category filter below are always talking about the
// same thing.
export async function fetchLeadCategoryStats(): Promise<
  { category: DiseaseCategory; label: string; leads: number; converted: number; repeats: number; enquiries: number }[]
> {
  const counts = new Map<DiseaseCategory, { leads: number; converted: number }>();
  for (const cat of DISEASE_CATEGORIES) counts.set(cat, { leads: 0, converted: 0 });
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("leads")
      .select("disease_interest, status")
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw dataLoadError(error);
    if (!data || data.length === 0) break;
    for (const row of data as { disease_interest: string | null; status: string | null }[]) {
      const cat = classifyDiseaseCategory(row.disease_interest);
      const entry = counts.get(cat)!;
      entry.leads++;
      if (row.status === "CONVERTED") entry.converted++;
    }
    if (data.length < 1000) break;
  }
  const repeats = new Map<DiseaseCategory, number>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("lead_repeat_enquiries")
      .select("disease_interest")
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw dataLoadError(error);
    if (!data || data.length === 0) break;
    for (const row of data as { disease_interest: string | null }[]) {
      const cat = classifyDiseaseCategory(row.disease_interest);
      repeats.set(cat, (repeats.get(cat) ?? 0) + 1);
    }
    if (data.length < 1000) break;
  }
  return DISEASE_CATEGORIES
    .map((cat) => {
      const c = counts.get(cat)!;
      const rep = repeats.get(cat) ?? 0;
      return { category: cat, label: DISEASE_CATEGORY_LABELS[cat], ...c, repeats: rep, enquiries: c.leads + rep };
    })
    .filter((r) => r.enquiries > 0)
    .sort((a, b) => b.enquiries - a.enquiries);
}

// Actual lead rows for one category — used by the category filter (not
// just the stats total above). Same classify-while-scanning approach;
// capped at MAX so a huge category on a 31k+ table can't return
// everything — same spirit as fetchLeads' own 500-row display cap.
export async function fetchLeadsByCategory(category: DiseaseCategory): Promise<{ rows: any[]; truncated: boolean }> {
  const MAX = 500;
  const rows: any[] = [];
  let truncated = false;
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("leads")
      .select("*")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + 999);
    if (error) throw dataLoadError(error);
    if (!data || data.length === 0) break;
    for (const row of data) {
      if (classifyDiseaseCategory(row.disease_interest) !== category) continue;
      if (rows.length >= MAX) { truncated = true; break; }
      rows.push(row);
    }
    if (truncated || data.length < 1000) break;
  }
  return { rows, truncated };
}


// Phase 1 #8: fetches LIMIT+1 rows so it can tell whether the real table
// has more than LIMIT rows without a separate count() query. If it does,
// the extra row is dropped and truncated=true is returned so the UI can
// show a warning instead of silently looking "complete" while actually
// missing rows past the cap.
export async function fetchLeads(): Promise<{ rows: any[]; truncated: boolean }> {
  const LIMIT = 500;
  const { data, error } = await supabase
    .from("leads")
    .select("*")
    .order("last_enquired_at", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(LIMIT + 1);
  // RF-10: was `if (error) return { rows: [], truncated: false }` — swallowed
  // a real fetch failure into an indistinguishable empty-success result, so
  // the `ErrorBlock` already wired up in leads.tsx for this case was dead
  // code. Throwing lets it actually render instead of a silent empty list.
  if (error) throw dataLoadError(error);
  const rows = data ?? [];
  const truncated = rows.length > LIMIT;
  return { rows: truncated ? rows.slice(0, LIMIT) : rows, truncated };
}
// FIXED 05 Aug: renamed from updateLeadStatus (which wrote temperature
// values like "HOT" into the funnel-stage column). This one only touches
// `status` (leads_status_check: NEW/CONTACTED/NURTURING/APPOINTMENT_FIXED/
// CONVERTED/LOST).
export async function updateLeadStage(id: string, stage: LeadStage) {
  const { error } = await supabase.from("leads").update({ status: stage }).eq("id", id);
  if (error) throw error;
}

// New — separate control for temperature (leads_quality_check: HOT/WARM/COLD),
// which used to be conflated with stage and so had no working way to set it.
export async function setLeadQuality(id: string, quality: LeadQuality) {
  const { error } = await supabase.from("leads").update({ lead_quality: quality }).eq("id", id);
  if (error) throw error;
}

export async function setLeadDnd(id: string, dnd: boolean) {
  const { error } = await supabase.from("leads").update({ dnd }).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

// New — assignment (leads.assigned_to existed in the DB but was never
// wired to any UI/function before this).
export async function assignLead(id: string, userId: string | null) {
  const { error } = await supabase.from("leads").update({ assigned_to: userId }).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

// New — follow-up date (leads.next_followup existed but nothing wrote it).
export async function setLeadFollowup(id: string, date: string | null) {
  const { error } = await supabase.from("leads").update({ next_followup: date }).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

// New — call logging (leads.call_count/last_outcome existed but nothing
// wrote them). Increments the count and records the outcome in one call.
export const LEAD_CALL_OUTCOMES = ["No Answer", "Interested", "Not Interested", "Callback Requested", "Booked"] as const;
export async function logLeadCall(id: string, outcome: (typeof LEAD_CALL_OUTCOMES)[number]) {
  const { data: row } = await supabase.from("leads").select("call_count").eq("id", id).maybeSingle();
  const nextCount = (row?.call_count ?? 0) + 1;
  const { error } = await supabase.from("leads").update({ call_count: nextCount, last_outcome: outcome }).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

// ---------- Inventory ----------
export async function fetchInventory(): Promise<{ rows: any[]; truncated: boolean }> {
  const LIMIT = 2000;
  const { data, error } = await supabase
    .from("inventory")
    .select("*")
    .eq("is_deleted", false)
    .order("medicine_name", { ascending: true })
    .limit(LIMIT + 1);
  // RF-10: was `if (error) return { rows: [], truncated: false }` — see the
  // matching note on fetchLeads above; same silent-empty-success bug, same
  // fix.
  if (error) throw dataLoadError(error);
  const rows = data ?? [];
  const truncated = rows.length > LIMIT;
  return { rows: truncated ? rows.slice(0, LIMIT) : rows, truncated };
}

export interface StockEntryInput {
  medicine_name: string;
  // null for items with no potency (PL — non-medicated alcohol)
  potency: string | null;
  branch: string;
  quantity: number;
  type?: string;
  // RF-17 (master audit) — expiry-date-only tracking (no separate batch
  // number, per Owner's explicit scope choice). Optional: existing/older
  // stock-adds can keep omitting this. When two adds for the same
  // medicine+potency+branch both carry a date, increment_stock keeps
  // whichever is EARLIER — the column always reflects the soonest-
  // expiring stock on hand for that item.
  expiry_date?: string | null;
  // 0096 — stock is counted in bottles of a size (11ml/30ml/100ml/450ml).
  // Each size is its own stock line. Null for rows from before sizes.
  bottle_size?: string | null;
}

/** Adds stock: if a row for this medicine+potency+size+branch exists, increments it; else creates it. */
export async function addStockEntry(input: StockEntryInput) {
  // Was read-then-write (select stock_drams, add in JS, write back) —
  // two staff adding stock for the same medicine at the same moment
  // could clobber each other's update (audit finding, re-audit 29 Jul:
  // "lost update" — one entry silently vanishes). Now a row-locked RPC
  // does the read+increment inside one transaction. Falls back to the
  // old racy path only until that SQL is run.
  const { data, error: rpcError } = await supabase.rpc("increment_stock", {
    p_medicine_name: input.medicine_name,
    p_potency: input.potency,
    p_branch: input.branch,
    p_quantity: input.quantity,
    p_type: input.type ?? null,
    p_expiry_date: input.expiry_date ?? null,
    p_bottle_size: input.bottle_size ?? null,
  });
  if (!rpcError) return { success: true, error: null, id: (data as any)?.id };
  logDegradedModeAlert("increment_stock", { medicine_name: input.medicine_name, branch: input.branch });

  let existingQ = supabase
    .from("inventory")
    .select("id, stock_drams, expiry_date")
    .eq("medicine_name", input.medicine_name)
    .eq("branch", input.branch);
  existingQ = input.potency ? existingQ.eq("potency", input.potency) : existingQ.is("potency", null);
  existingQ = input.bottle_size ? existingQ.eq("bottle_size", input.bottle_size) : existingQ.is("bottle_size", null);
  const { data: existing } = await existingQ.maybeSingle();

  if (existing?.id) {
    const newStock = Number(existing.stock_drams ?? 0) + input.quantity;
    const update: Record<string, unknown> = { stock_drams: newStock };
    if (input.expiry_date) {
      const currentExpiry = (existing as any).expiry_date as string | null;
      if (!currentExpiry || input.expiry_date < currentExpiry) update.expiry_date = input.expiry_date;
    }
    const { error } = await supabase.from("inventory").update(update).eq("id", existing.id);
    if (error) return { success: false, error: error.message };
    return { success: true, error: null };
  }
  const { error } = await supabase.from("inventory").insert({
    medicine_name: input.medicine_name,
    potency: input.potency,
    branch: input.branch,
    stock_drams: input.quantity,
    type: input.type ?? null,
    expiry_date: input.expiry_date ?? null,
    bottle_size: input.bottle_size ?? null,
  });
  if (error) return { success: false, error: error.message };
  return { success: true, error: null };
}

/** Gives a size to a stock line entered before sizes existed (0098). If a
 * line of that size already exists for the same medicine/potency/branch,
 * the bottles are added to it and this line is retired. */
export async function setInventoryBottleSize(id: string, bottleSize: string) {
  const { data, error } = await supabase.rpc("set_inventory_bottle_size", { p_id: id, p_bottle_size: bottleSize });
  return { success: !error, error: error?.message ?? null, merged: !!(data as any)?.merged };
}

/** Corrects a stock line — name, potency, size, exact bottle count, expiry
 * (0099). If it now matches another line, the bottles move to that line. */
export async function editInventoryLine(input: {
  id: string;
  medicine_name: string;
  potency: string | null;
  bottle_size: string | null;
  count: number;
  expiry_date: string | null;
}) {
  const { data, error } = await supabase.rpc("edit_inventory_line", {
    p_id: input.id,
    p_medicine_name: input.medicine_name,
    p_potency: input.potency,
    p_bottle_size: input.bottle_size,
    p_count: input.count,
    p_expiry_date: input.expiry_date,
  });
  return { success: !error, error: error?.message ?? null, merged: !!(data as any)?.merged };
}

/** One bottle of this stock line is used up — Pharmacy taps this instead of
 * the old per-dispense dram subtraction (0096). Same row-locked RPC as
 * adding stock, with -1; it never goes below 0. */
export async function markBottleFinished(row: { medicine_name: string; potency: string | null; branch: string; bottle_size?: string | null }) {
  const { error } = await supabase.rpc("increment_stock", {
    p_medicine_name: row.medicine_name,
    p_potency: row.potency,
    p_branch: row.branch,
    p_quantity: -1,
    p_bottle_size: row.bottle_size ?? null,
  });
  return { success: !error, error: error?.message ?? null };
}

// ---------- Medicine Master (05 Aug 2026) ----------
// A real name-only catalog, decoupled from stock/potency/branch. Was
// previously just "whatever medicine_name values exist in inventory"
// (fetchMasterMedicines, removed) — that had two live bugs: it selected
// an `inventory.type` column that never existed in the DB (silently
// swallowed error, page always showed empty), and "adding a medicine"
// meant creating a phantom 0-stock inventory row rather than a real
// catalog entry. Migration 0028 fixed both and added this `medicines`
// table, seeded with 180 standard remedies so nobody has to type a name
// from scratch. Owner/Pharmacy can add more or rename/deactivate here;
// inventory (potency + stock + branch) is unchanged and unrelated.
export interface DBMedicine {
  id: string;
  name: string;
  is_active: boolean;
}

/** Bulk version of addStockEntry — one medicine, one branch, several
 * potencies in a single user action (05 Aug 2026, Dr. Yadav's request:
 * with 180+ medicines × several potencies × 2 branches, one-at-a-time
 * entry meant 500+ separate form submissions). Runs the potency rows in
 * parallel (each is already its own row-locked transaction server-side
 * via increment_stock) and reports which ones failed rather than
 * all-or-nothing, so a single bad row doesn't lose the rest of the batch. */
export async function addBulkStockEntries(
  medicine_name: string,
  branch: string,
  entries: { potency: string | null; quantity: number; bottle_size?: string | null }[],
  expiry_date?: string | null,
): Promise<{ succeeded: number; failed: { potency: string; error: string }[] }> {
  const results = await Promise.allSettled(
    entries.map((e) => addStockEntry({ medicine_name, potency: e.potency, branch, quantity: e.quantity, expiry_date, bottle_size: e.bottle_size })),
  );
  const failed: { potency: string; error: string }[] = [];
  let succeeded = 0;
  results.forEach((r, i) => {
    if (r.status === "fulfilled" && r.value.success) succeeded += 1;
    else failed.push({ potency: [entries[i].potency, entries[i].bottle_size].filter(Boolean).join(" "), error: r.status === "fulfilled" ? r.value.error ?? "Unknown error" : String(r.reason) });
  });
  return { succeeded, failed };
}

export async function fetchMedicinesCatalog(search?: string, includeInactive = true): Promise<DBMedicine[]> {
  let q = supabase.from("medicines").select("id, name, is_active").eq("is_deleted", false).order("name", { ascending: true }).limit(1000);
  if (!includeInactive) q = q.eq("is_active", true);
  const clean = search ? sanitizeIlikeTerm(search) : "";
  const { data, error } = clean ? await q.ilike("name", `%${clean}%`) : await q;
  if (error) throw dataLoadError(error);
  return (data ?? []) as DBMedicine[];
}

export async function addMedicineToCatalog(name: string): Promise<{ success: boolean; error: string | null; medicine?: DBMedicine }> {
  const clean = name.trim();
  if (!clean) return { success: false, error: "Medicine naam khaali nahi ho sakta" };
  const { data, error } = await supabase.from("medicines").insert({ name: clean }).select("id, name, is_active").maybeSingle();
  if (error) {
    // Unique-violation on the case-insensitive live-name index means it
    // already exists — treat that as success and hand back the existing row,
    // rather than erroring on something the user didn't do wrong.
    if (error.code === "23505") {
      const { data: existing } = await supabase.from("medicines").select("id, name, is_active").ilike("name", clean).eq("is_deleted", false).maybeSingle();
      if (existing) return { success: true, error: null, medicine: existing as DBMedicine };
    }
    return { success: false, error: error.message };
  }
  return { success: true, error: null, medicine: data as DBMedicine };
}

/** Renames a medicine in the master catalog, and cascades the new name onto
 * any current (live) inventory rows still filed under the old name — so
 * branch stock doesn't silently "disappear" under a name nobody can find
 * anymore. Two sequential updates, not one transaction: this is reference
 * data (not money), and at present data volume the risk of a partial
 * failure leaving things briefly inconsistent is low and self-evident
 * (Owner would immediately notice a mismatched name and can re-run it). */
export async function renameMedicineInCatalog(id: string, oldName: string, newName: string): Promise<{ success: boolean; error: string | null; warning?: string }> {
  const clean = newName.trim();
  if (!clean) return { success: false, error: "Naya naam khaali nahi ho sakta" };
  const { error } = await supabase.from("medicines").update({ name: clean, modified_at: new Date().toISOString() }).eq("id", id);
  if (error) return { success: false, error: error.code === "23505" ? "Ye naam pehle se kisi aur medicine ka hai" : error.message };
  if (oldName.trim() !== clean) {
    // Was fire-and-forget with the error completely unchecked — a failed
    // cascade left the catalog renamed but inventory rows still under the
    // stale name (stock summaries, Dispense's stock lookup, and the
    // "New Medicine" duplicate check would all silently split across two
    // names), while the caller still reported a clean "renamed" success.
    const { error: invErr } = await supabase.from("inventory").update({ medicine_name: clean, modified_at: new Date().toISOString() }).eq("medicine_name", oldName).eq("is_deleted", false);
    if (invErr) {
      return {
        success: true, error: null,
        warning: `Catalog mein naam badal gaya, lekin inventory rows purane naam "${oldName}" pe hi reh gayi (${invErr.message}) — Owner ko batao, manually theek karna padega.`,
      };
    }
  }
  return { success: true, error: null };
}

export async function setMedicineActive(id: string, isActive: boolean): Promise<{ success: boolean; error: string | null }> {
  const { error } = await supabase.from("medicines").update({ is_active: isActive, modified_at: new Date().toISOString() }).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

/** Per-medicine stock summary across both branches — powers the "Bajaj X ·
 * Jagatpura Y · Total Z" line on the Medicine Master screen. Reuses
 * fetchInventory() (already fetched for the Inventory tab in most sessions)
 * rather than a second round-trip; caller decides whether to pass it in. */
export interface MedicineStockSummary {
  potencies: Set<string>;
  byBranch: Record<string, number>;
  /** Bottles per size ("30ml"); stock entered before sizes existed is under "size nahi likha". */
  bySize: Record<string, number>;
  /** Total number of bottles across potencies, sizes and branches. */
  total: number;
}
export const NO_SIZE_LABEL = "size nahi likha";
export function summarizeStockByMedicine(inventoryRows: any[]): Map<string, MedicineStockSummary> {
  const map = new Map<string, MedicineStockSummary>();
  for (const r of inventoryRows) {
    if (r.is_deleted) continue;
    const cur = map.get(r.medicine_name) ?? { potencies: new Set<string>(), byBranch: {}, bySize: {}, total: 0 };
    if (r.potency) cur.potencies.add(r.potency);
    const stock = Number(r.stock_drams ?? 0);
    cur.byBranch[r.branch] = (cur.byBranch[r.branch] ?? 0) + stock;
    const size = r.bottle_size || NO_SIZE_LABEL;
    cur.bySize[size] = (cur.bySize[size] ?? 0) + stock;
    cur.total += stock;
    map.set(r.medicine_name, cur);
  }
  return map;
}

/** Doctor-facing Rx picker — unlike fetchInventorySearch (used by Pharmacy's
 * Add Stock autocomplete, which should show zero-stock rows too so staff
 * can find and top them up), this only returns potency/branch combos that
 * actually have stock right now, so a doctor can never select something
 * that isn't physically on the shelf. */
export async function fetchInStockMedicines(term: string, branch?: string): Promise<{ medicine_name: string }[]> {
  // RX-019 (QA 16 Dec 2026): was `select("*").limit(20)` in no order — one row
  // per potency and bottle size — so 20 look-alike rows ("Hepar sulphur 30",
  // "Acidum sulphuricum 200"…) pushed the exact remedy ("Sulphur") out of the
  // list. Now reads just the names (enough rows to cover every match) and
  // ranks exact > starts-with > word match before the UI shows the top 8.
  const clean = sanitizeIlikeTerm(term);
  let q = supabase.from("inventory").select("medicine_name").eq("is_deleted", false).gt("stock_drams", 0).limit(1000);
  if (branch) q = q.eq("branch", branch);
  const { data, error } = clean ? await q.ilike("medicine_name", `%${clean}%`) : await q;
  if (error) throw dataLoadError(error);
  const names = rankMedicineNames((data ?? []).map((r: any) => String(r.medicine_name ?? "")), clean);
  return names.map((medicine_name) => ({ medicine_name }));
}

// ---------- Dispense ----------
export async function fetchVisitPrescriptions(visitId: string) {
  // error was never even destructured — a load failure on Pharmacy's
  // dispense screen looked identical to "doctor hasn't written a
  // prescription yet," risking staff dispensing nothing (or improvising)
  // for a real prescription that simply failed to load.
  const { data, error } = await supabase
    .from("prescriptions")
    .select("*")
    .eq("visit_id", visitId)
    .order("created_at", { ascending: true });
  if (error) throw dataLoadError(error);
  return (data ?? []) as DBPrescription[];
}

// RF-17 (master audit) — shared expiry-status logic, used by both
// pharmacy.inventory.tsx (per-row badge) and pharmacy.dispense.$token.tsx
// (FEFO warning), so "what counts as expiring soon" can't drift between
// the two screens. 30 days is a fixed window, not Owner-configurable —
// kept simple, matching the "expiry date only" scope decision.
export const EXPIRY_WARNING_DAYS = 30;
export function daysUntilExpiry(expiryDate: string | null | undefined): number | null {
  if (!expiryDate) return null;
  const ms = new Date(expiryDate).getTime() - Date.now();
  return Math.floor(ms / 86_400_000);
}
export function expiryStatus(expiryDate: string | null | undefined): "expired" | "soon" | "ok" | "unknown" {
  const d = daysUntilExpiry(expiryDate);
  if (d === null) return "unknown";
  if (d < 0) return "expired";
  if (d <= EXPIRY_WARNING_DAYS) return "soon";
  return "ok";
}

// RF-17 (master audit) — FEFO warning support for the dispense screen.
// Keyed by "medicine_name__potency" so the caller can do a cheap lookup
// per prescription line without a query per line. Scoped to one branch
// (a dispense screen only ever cares about that visit's own branch stock).
export async function fetchInventoryExpiryForBranch(branch: string): Promise<Record<string, string>> {
  const { data, error } = await supabase
    .from("inventory")
    .select("medicine_name, potency, expiry_date")
    .eq("branch", branch)
    .not("expiry_date", "is", null);
  if (error) throw dataLoadError(error);
  const map: Record<string, string> = {};
  (data ?? []).forEach((r: any) => {
    map[`${r.medicine_name}__${r.potency ?? ""}`] = r.expiry_date;
  });
  return map;
}

export async function markDispensed(visitId: string) {
  // One atomic RPC (audit P0-5, Dr. Yadav's decision 29 Jul): the status
  // guard + status update (and, until 0096, an inventory decrement per
  // prescription line) happen in one transaction.
  // 0096: stock is now counted in bottles per size, so the RPC no longer
  // subtracts drams per Rx line (one bottle serves many patients) —
  // Pharmacy marks a finished bottle with markBottleFinished instead.
  //
  // Block 3: the old two-step fallback was REMOVED. It skipped the
  // inventory decrement entirely, so dispensing kept working while stock
  // silently drifted away from reality — the worst possible failure mode
  // for a pharmacy. Blocking the dispense is the safe choice.
  const { data, error } = await supabase.rpc("dispense_visit_atomic", { p_visit_id: visitId });
  if (!error) return data;

  const isMissingFunction = error?.code === "42883" || /function .* does not exist/i.test(error?.message ?? "");
  if (isMissingFunction) {
    logDegradedModeAlert("dispense_visit_atomic", { visit_id: visitId });
    throw new Error(
      "Dispense abhi possible nahi — database function `dispense_visit_atomic` missing hai. " +
        "Owner ko bolein pending SQL migration run karein (iske bina stock count galat ho jaata).",
    );
  }
  throw error;
}


// ---------- Case notes ----------

// Case-paper/tongue/reports photos come straight off a phone camera and can
// be 3-8 MB each. Uploading that raw over clinic wifi/mobile data is what was
// showing up as the case-taking page "hanging" — the spinner never resolves
// because the upload itself is crawling. We shrink to a sane max dimension
// and re-encode as JPEG client-side first, which typically takes a multi-MB
// photo down to 150-400 KB with no visible quality loss for reading a case
// paper. If compression fails for any reason we safely fall back to the
// original file rather than blocking the upload.
//
// `documentMode` additionally boosts contrast/brightness so a handwritten
// case paper or lab report photo reads like a flat scan instead of a dim,
// shadowy phone photo — this is deliberately NOT applied to tongue photos,
// where true color is clinically meaningful (coating/color assessment).
export function looksLikeHeic(file: File): boolean {
  const type = file.type.toLowerCase();
  const name = file.name.toLowerCase();
  return type.includes("heic") || type.includes("heif") || name.endsWith(".heic") || name.endsWith(".heif");
}

async function toBitmap(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file);
  } catch (err) {
    // createImageBitmap fails on HEIC/HEIF (default iPhone camera format)
    // in most non-Safari browsers. Convert to JPEG first — only pulls in
    // the ~1.3MB decoder when an actual HEIC file shows up (dynamic
    // import keeps it out of the main app bundle entirely otherwise).
    if (!looksLikeHeic(file)) throw err;
    const heic2any = (await import("heic2any")).default;
    const converted = await heic2any({ blob: file, toType: "image/jpeg", quality: 0.85 });
    const jpegBlob = Array.isArray(converted) ? converted[0] : converted;
    return createImageBitmap(jpegBlob as Blob);
  }
}

async function compressImageForUpload(
  file: File,
  opts: { maxDim?: number; quality?: number; documentMode?: boolean } = {},
): Promise<File> {
  const { maxDim = 1600, quality = 0.72, documentMode = false } = opts;
  if (typeof window === "undefined" || (!file.type.startsWith("image/") && !looksLikeHeic(file))) return file;
  // Pages from the in-app A4 camera (ScanCamera, "scan-*.jpg") are already
  // cleaned and sized; brightening them a second time here washed out light
  // ink (B-02-03, 19 Dec 2026) and shrinking them lost detail — upload as is.
  if (/^scan-\d+\.jpg$/.test(file.name) && file.type === "image/jpeg") return file;
  try {
    const bitmap = await toBitmap(file);
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    if (documentMode && "filter" in ctx) {
      // Flattens uneven lighting/shadows and lifts ink contrast — the same
      // idea document-scanner apps use, without full edge-detection/crop.
      (ctx as any).filter = "contrast(1.35) brightness(1.12) saturate(0.85)";
    }
    ctx.drawImage(bitmap, 0, 0, w, h);
    const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) return file;
    const newName = file.name.replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], newName, { type: "image/jpeg" });
  } catch {
    return file; // compression (and HEIC conversion) failed — upload the original rather than fail the whole flow
  }
}

// Clinic wifi can stall completely rather than error out. Without a hard
// timeout, "Uploading…" (and the whole submit flow behind it) can sit frozen
// indefinitely. This forces a clear failure the user can retry instead.
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out — check your connection and try again`)), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

// ---------- Signed URL resolver (buckets are private) ----------
// case_photo_url / tongue_photo_url / reports_photo_url / patient_documents.photo_url
// are just identifiers, never directly-usable links. Older rows (pre 04 Aug
// 2026) store the legacy "https://.../object/public/<bucket>/<path>" shape
// from a since-removed getPublicUrl() call; new uploads store the bare path
// directly (uploadCasePhoto / uploadPatientDocument). Either shape works
// here: if the marker isn't found we just treat the whole stored value as
// the path. From whichever shape, we mint a short-lived signed URL each
// time the document actually needs to be shown. Nothing is ever written
// back to the DB from this function; it's read-only resolution.
export async function resolveDocUrl(
  bucket: "patient-documents" | "case-photos",
  stored: string | null | undefined,
  expiresIn = 3600,
): Promise<string | null> {
  if (!stored) return null;
  const marker = `/${bucket}/`;
  const idx = stored.indexOf(marker);
  const path = idx >= 0 ? stored.slice(idx + marker.length) : stored;
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, expiresIn);
  if (error || !data) return null;
  return data.signedUrl;
}

export async function uploadCasePhoto(visitId: string, kind: "case" | "tongue" | "reports", file: File) {
  try {
    const compressed = await compressImageForUpload(file, { documentMode: kind !== "tongue" });
    const ext = compressed.name.split(".").pop() || "jpg";
    const path = `${visitId}/${kind}-${Date.now()}.${ext}`;
    const { error } = await withTimeout(
      supabase.storage.from("case-photos").upload(path, compressed, { upsert: true }),
      25_000,
      "Photo upload",
    );
    if (error) return { success: false, error: error.message, url: null };
    // Phase 1 #15 — queue this file for the Storage-to-Drive backup sync.
    // Best-effort: a queue-insert hiccup must never fail an upload that
    // already succeeded, so it's fire-and-forget like the other
    // secondary-effect writes in this file (follow-up scheduling, etc).
    supabase.from("storage_backup_queue").insert({ bucket: "case-photos", path }).then(({ error: qErr }) => {
      if (qErr) console.error("storage_backup_queue enqueue failed:", qErr.message);
    });
    // 04 Aug 2026 fix: used to call getPublicUrl() here and store that.
    // Bucket is Private, so that URL never actually worked as a public
    // link — but the shape implied one, which was fragile (a bucket ever
    // flipped to Public would have made it a real, unsigned leak). We
    // just return/store the raw path now; resolveDocUrl() below already
    // knows how to turn a bare path into a short-lived signed URL, and
    // every reader already goes through resolveDocUrl(), never the raw
    // stored value directly.
    return { success: true, error: null, url: path };
  } catch (e: any) {
    return { success: false, error: e?.message ?? "Upload failed", url: null };
  }
}

export interface CaseNotesInput {
  notes: string;
  draft?: boolean; // true = keep in CASE_TAKING status (not submitted yet)
  case_photo_url?: string | null;
  tongue_photo_url?: string | null;
  reports_photo_url?: string | null;
  case_photo_urls?: string[];
  tongue_photo_urls?: string[];
  reports_photo_urls?: string[];
}

// ---------- Physical case-register card number ----------
// Real structure, corrected 10 Aug 2026 per Dr. Yadav (the previous
// two-part card_number+card_register was built on a wrong assumption —
// card_register held a doctor's name, not the real system): a Series
// (one or two letters — A, B, K, AA, AB...), a Register number within
// that series (~100 registers per series), and a Card number within that
// register. Written together as e.g. "B-10-12". card_series is a new
// column; card_register is the same column as before but now holds the
// register NUMBER, not a doctor name; card_number is unchanged.
//
// The same card number can legitimately repeat across different
// series/register combinations, but the exact same (series, register,
// number) triple existing twice is almost always a data-entry mistake —
// scoping the uniqueness check to all three catches that without
// false-flagging genuinely different registers.
export function formatCardNumber(series: string | null | undefined, register: string | null | undefined, number: string | null | undefined): string | null {
  if (!series && !register && !number) return null;
  return [series, register, number].filter(Boolean).join("-");
}

// Dr. Yadav (25 Sep 2026): his own physical card-register numbering
// (Series-Register-Number, e.g. "B-10-12") IS the patient identifier he
// wants shown everywhere — not the auto-generated "YHC-XXXX" patient_code,
// which was still surfacing as "the patient's code" across the app.
// patient_code itself stays untouched (immutable, sequence-generated,
// still needed as a guaranteed fallback for the ~few patients whose card
// number isn't entered yet — see the Data Quality "Adhoora card number"
// tool) — this only changes what staff SEE as the ID, preferring the card
// number whenever one is set.
// The auto-generated app number ("YHC-13217") kept getting mixed up with the
// real card number (Dr. Yadav, 26 Oct 2026), so it is shown as "SYS-13217".
// Only the label changes — the stored value and old searches stay the same.
export function systemIdLabel(code: string | null | undefined): string {
  return code ? code.replace(/^YHC-/i, "SYS-") : "";
}

// The card series Dr. Yadav makes; registration always picks from these (or
// types a new one). 1T-5T have no register number.
export const CARD_SERIES = ["A", "AA", "AB", "B", "K", "S", "1T", "2T", "3T", "4T", "5T"];

export function displayPatientCode(p: { patient_code?: string | null; card_series?: string | null; card_register?: string | null; card_number?: string | null } | null | undefined): string {
  if (!p) return "—";
  return formatCardNumber(p.card_series, p.card_register, p.card_number) ?? (p.patient_code ? systemIdLabel(p.patient_code) : "—");
}

// Sorts patients the way the PHYSICAL card register books are organized
// (series letter, then register number, then card number, each numeric
// where it should be, not string-lexicographic — "9" must sort before
// "10") — so a bulk data-quality review can go book-by-book the same way
// the real books are worked through, instead of whatever order rows
// happened to come back in. Blank/no-card patients always sort last —
// there's no physical register to match them against, so mixing them in
// only interrupts the book-by-book pass. Dr. Yadav, 23 Sep 2026.
export function compareByCardNumber(
  a: { card_series?: string | null; card_register?: string | null; card_number?: string | null },
  b: { card_series?: string | null; card_register?: string | null; card_number?: string | null },
): number {
  const aCard = formatCardNumber(a.card_series, a.card_register, a.card_number);
  const bCard = formatCardNumber(b.card_series, b.card_register, b.card_number);
  if (!aCard && !bCard) return 0;
  if (!aCard) return 1;
  if (!bCard) return -1;
  const seriesCmp = (a.card_series ?? "").localeCompare(b.card_series ?? "");
  if (seriesCmp !== 0) return seriesCmp;
  const registerCmp = Number(a.card_register) - Number(b.card_register);
  if (registerCmp !== 0 && !Number.isNaN(registerCmp)) return registerCmp;
  return Number(a.card_number) - Number(b.card_number);
}

export function compareByName(a: { name?: string | null }, b: { name?: string | null }): number {
  return (a.name ?? "").localeCompare(b.name ?? "");
}

export async function isDuplicateCardNumber(
  cardSeries: string,
  cardRegister: string,
  cardNumber: string,
  excludePatientId?: string,
): Promise<boolean> {
  const c = normalizeCardParts(cardSeries, cardRegister, cardNumber);
  if (!c.series || !c.number) return false;
  let q = supabase
    .from("patients")
    .select("id", { count: "exact", head: true })
    .eq("is_deleted", false)
    .eq("card_series", c.series)
    .eq("card_number", c.number);
  // 1T-5T cards have no register — those rows hold "" (or null).
  q = c.register ? q.eq("card_register", c.register) : q.or("card_register.is.null,card_register.eq.");
  if (excludePatientId) q = q.neq("id", excludePatientId);
  const { count } = await q;
  return (count ?? 0) > 0;
}

export async function savePatientCardNumber(
  patientId: string,
  cardSeries: string,
  cardRegister: string,
  cardNumber: string,
  // true when the patient was given a NEW card (records re-numbered every
  // 7-8 years): the card being replaced is kept in old_cards and stays
  // searchable. false when the old one was just written wrong.
  opts: { keepOld?: boolean } = {},
) {
  // Same 2-digit format as every imported card ("7" -> "07").
  const c = normalizeCardParts(cardSeries, cardRegister, cardNumber);
  const update: Record<string, unknown> = {
    card_series: c.series || null,
    card_register: c.register || null,
    card_number: c.number || null,
  };
  if (opts.keepOld) {
    const { data: cur, error: curErr } = await supabase
      .from("patients")
      .select("card_series,card_register,card_number,old_cards")
      .eq("id", patientId)
      .maybeSingle();
    if (curErr) return { success: false, error: curErr.message };
    const prev = formatCardNumber(cur?.card_series, cur?.card_register, cur?.card_number);
    const next = formatCardNumber(c.series, c.register, c.number);
    const old = ((cur as { old_cards?: string[] | null } | null)?.old_cards ?? []).filter((x) => x !== next);
    if (prev && prev !== next && !old.includes(prev)) old.push(prev);
    update.old_cards = old;
  }
  const { error } = await supabase.from("patients").update(update).eq("id", patientId);
  return { success: !error, error: error?.message ?? null };
}

// Earlier card numbers typed by hand on the profile ("A-57-39"), stored in
// the same padded format as the card columns.
export async function savePatientOldCards(patientId: string, oldCards: string[]) {
  const clean = Array.from(new Set(oldCards.map((x) => x.trim().toUpperCase()).filter(Boolean)));
  const { error } = await supabase.from("patients").update({ old_cards: clean }).eq("id", patientId);
  return { success: !error, error: error?.message ?? null };
}

// Writes into `case_notes`, NOT `doctor_notes` (migration 0055) — see the
// comment on DBVisit.case_notes for why these must be separate columns.
export async function saveCaseNotes(visitId: string, input: string | CaseNotesInput) {
  const payload: Record<string, any> =
    typeof input === "string" ? { case_notes: input } : { case_notes: input.notes };
  if (typeof input !== "string") {
    if (input.case_photo_url !== undefined) payload.case_photo_url = input.case_photo_url;
    if (input.tongue_photo_url !== undefined) payload.tongue_photo_url = input.tongue_photo_url;
    if (input.reports_photo_url !== undefined) payload.reports_photo_url = input.reports_photo_url;
    // A list wins over the single value: the single column becomes its first photo.
    for (const k of ["case", "tongue", "reports"] as const) {
      const list = input[`${k}_photo_urls`];
      if (list !== undefined) {
        payload[`${k}_photo_urls`] = list;
        payload[`${k}_photo_url`] = list[0] ?? null;
      }
    }
  }
  const isDraft = typeof input !== "string" && input.draft;
  if (!isDraft) {
    // Guard: a stale case-taking tab submitting after the visit has
    // already reached Pharmacy/Payment/Done must not drag it back to
    // WAITING_DOCTOR — that would re-open a visit the doctor, pharmacy,
    // or reception already moved past. Notes/photos still save either
    // way (harmless), only the status regression is blocked.
    const { data: existing, error: exErr } = await supabase
      .from("visits")
      .select("visit_status")
      .eq("id", visitId)
      .maybeSingle();
    if (exErr) throw exErr;
    if (existing && !["PHARMACY", "PAYMENT", "DONE"].includes(existing.visit_status)) {
      payload.visit_status = "WAITING_DOCTOR";
    } else if (!existing) {
      throw new Error("Visit not found");
    }
    // else: visit already past this stage — notes save, status untouched.
  }
  const { error } = await supabase.from("visits").update(payload).eq("id", visitId);
  if (error) throw error; // caller (submit/saveDraft) shows this — was silently "succeeding" before
}

// ---------- Recase (18 Sep 2026) ----------
// "Recase Now" — the doctor isn't happy with how this visit's case was
// taken (or the patient isn't responding), so it goes straight back to the
// Case Board as a fresh REGISTERED case instead of being prescribed today.
// case_notes/photos are deliberately left untouched: whoever picks it up
// next overwrites them the normal way (saveCaseNotes already does a plain
// UPDATE), so nothing is lost if the recase sits unpicked for a while.
export async function recaseVisitNow(visitId: string, reason: string) {
  const { error } = await supabase
    .from("visits")
    .update({
      visit_status: "REGISTERED",
      recased_at: new Date().toISOString(),
      recase_reason: reason.trim() || null,
    })
    .eq("id", visitId)
    .not("visit_status", "in", "(PHARMACY,PAYMENT,DONE)");
  return { success: !error, error: error?.message ?? null };
}

// "Recase Next Time" — today's visit carries on as normal (Rx still gets
// written), but the PATIENT is flagged so their next check-in is born
// needing case-taking again (check_in_existing_patient_atomic reads this
// flag and consumes it — see migration 0060).
export async function flagRecaseNextTime(patientId: string, note: string) {
  const { error } = await supabase
    .from("patients")
    .update({ pending_recase: true, recase_note: note.trim() || null })
    .eq("id", patientId);
  return { success: !error, error: error?.message ?? null };
}

// ---------- Doctor dashboard ----------
// Clinic-wide numbers (visits don't carry a doctor_id column, so per-doctor
// scoping isn't possible here — reporting the whole clinic is accurate,
// not fabricated). Top-complaint bucketing is a plain frequency count over
// this month's chief_complaint strings; nothing is normalized/synonyms-merged.
// ---------- Report aggregation (migration 0045) ----------
// These four functions used to pull raw payment/visit rows into the browser
// and sum them with .reduce(). PostgREST caps a response at its max-rows
// setting, so once a period held more rows than that cap the browser summed
// a TRUNCATED set — the total looked perfectly normal and was silently LOW.
// The arithmetic now happens in Postgres, where all the rows are.
//
// The old client-side path stays as a fallback for exactly one case: the
// 0045 migration not being applied yet. That's the same degraded-mode
// pattern as 0024/0025 — the clinic keeps working, and Owner Health gets a
// loud alert instead of nobody noticing for months.
function isMissingRpc(error: any): boolean {
  const code = error?.code ?? "";
  const msg = String(error?.message ?? "");
  return (
    code === "42883" ||
    code === "PGRST202" ||
    /could not find the function|does not exist/i.test(msg)
  );
}

// Turns the RPC's raw [{mode, amount}] into the same labelled shape
// fetchModeBreakdown returns, so callers/UI don't have to care which path
// produced it. Active modes still appear at ₹0, and a deactivated mode with
// real history in the period keeps showing so old money is never dropped.
async function labelModeBreakdown(raw: any): Promise<ModeBreakdown[]> {
  const modes = await fetchPaymentModes();
  const byMode = new Map<string, number>();
  for (const r of (Array.isArray(raw) ? raw : []) as any[]) {
    byMode.set(String(r.mode), (byMode.get(String(r.mode)) ?? 0) + Number(r.amount ?? 0));
  }
  const known = modes
    .filter((m) => m.is_active || (byMode.get(m.code) ?? 0) > 0)
    .map((m) => ({ mode: m.code, label: m.label, amount: byMode.get(m.code) ?? 0 }));
  const extra = [...byMode.keys()]
    .filter((c) => !modes.some((m) => m.code === c))
    .map((c) => ({ mode: c, label: c, amount: byMode.get(c) ?? 0 }));
  return [...known, ...extra];
}

export async function fetchDoctorDashboard() {
  const t = today();
  const monthStart = t.slice(0, 8) + "01";

  const { data: agg, error: aggErr } = await supabase.rpc("doctor_totals", {
    p_date: t,
    p_month_start: monthStart,
    p_since: thirtyDaysAgo(),
  });
  if (!aggErr && agg) {
    const a = agg as any;
    return {
      todaySeen: Number(a.today_seen ?? 0),
      todayNew: Number(a.today_new ?? 0),
      todayFollowupsDone: Number(a.today_followups_done ?? 0),
      monthPatients: Number(a.month_patients ?? 0),
      monthRevenue: Number(a.month_revenue ?? 0),
      topComplaints: ((a.top_complaints ?? []) as any[]).map(
        (c) => [
          String(c.label ?? "").charAt(0).toUpperCase() + String(c.label ?? "").slice(1),
          Number(c.count ?? 0),
        ] as [string, number],
      ),
      awaitingRx: Number(a.awaiting_rx ?? 0),
    };
  }
  if (!isMissingRpc(aggErr)) throw dataLoadError(aggErr);
  void logDegradedModeAlert("doctor_totals", { note: "Run 0045_report_aggregates.sql — dashboard totals may be truncated" });

  const [
    todaySeen,
    todayVisitPatients,
    todayFollowupsDone,
    monthPatientsVisits,
    monthPay,
    monthComplaints,
    awaitingRx,
  ] = await Promise.all([
    supabase.from("visits").select("id", { count: "exact", head: true }).eq("visit_date", t).eq("visit_status", "DONE"),
    supabase.from("visits").select("patient_id").eq("visit_date", t),
    supabase.from("followups").select("id", { count: "exact", head: true }).eq("status", "DONE").gte("updated_at", istDayStart(t)),
    supabase.from("visits").select("patient_id").gte("visit_date", monthStart),
    supabase.from("payments").select("amount_received,visits!inner(visit_date)").gte("visits.visit_date", monthStart),
    supabase.from("visits").select("chief_complaint").gte("visit_date", monthStart).not("chief_complaint", "is", null),
    supabase.from("visits").select("id", { count: "exact", head: true })
      .in("visit_status", ["WAITING_DOCTOR", "CASE_TAKING", "REGISTERED"])
      .gte("visit_date", thirtyDaysAgo()),
  ]);

  const monthPatients = new Set((monthPatientsVisits.data ?? []).map((v: any) => v.patient_id)).size;
  const monthRevenue = (monthPay.data ?? []).reduce((s: number, r: any) => s + Number(r.amount_received ?? 0), 0);

  // "New today" = today is this patient's EARLIEST visit, not
  // patients.created_at (a bulk-imported patient's created_at is
  // "whenever the import ran," not their real first-visit date) — scoped
  // to just today's patients so this stays cheap even on a large visits
  // table, unlike scanning the whole table for a first_visit CTE.
  const todayPatientIds = Array.from(new Set((todayVisitPatients.data ?? []).map((v: any) => v.patient_id).filter(Boolean)));
  let todayNewCount = 0;
  if (todayPatientIds.length) {
    const { data: earlierVisits, error: evErr } = await supabase
      .from("visits")
      .select("patient_id")
      .in("patient_id", todayPatientIds)
      .lt("visit_date", t);
    if (evErr) throw dataLoadError(evErr);
    const hasEarlier = new Set((earlierVisits ?? []).map((v: any) => v.patient_id));
    todayNewCount = todayPatientIds.filter((pid) => !hasEarlier.has(pid)).length;
  }

  const bucket = new Map<string, number>();
  for (const r of (monthComplaints.data ?? []) as any[]) {
    const raw = String(r.chief_complaint ?? "").trim();
    if (!raw) continue;
    const key = raw.toLowerCase();
    bucket.set(key, (bucket.get(key) ?? 0) + 1);
  }
  const topComplaints = Array.from(bucket.entries())
    .map(([k, v]) => [k.charAt(0).toUpperCase() + k.slice(1), v] as [string, number])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  return {
    todaySeen: todaySeen.count ?? 0,
    todayNew: todayNewCount,
    todayFollowupsDone: todayFollowupsDone.count ?? 0,
    monthPatients,
    monthRevenue,
    topComplaints,
    awaitingRx: awaitingRx.count ?? 0,
  };
}


// ---------- Owner ----------

async function countFollowupsDueOn(date: string): Promise<number> {
  const { count, error } = await supabase
    .from("followups")
    .select("id", { count: "exact", head: true })
    .eq("status", "PENDING")
    .eq("due_date", date);
  if (error) throw dataLoadError(error);
  return count ?? 0;
}

export async function fetchOwnerStats() {
  const t = today();
  const monthStart = t.slice(0, 8) + "01";

  const { data: agg, error: aggErr } = await supabase.rpc("owner_totals", {
    p_date: t,
    p_month_start: monthStart,
  });
  if (!aggErr && agg) {
    const a = agg as any;
    return {
      todayVisits: Number(a.today_visits_bajaj ?? 0) + Number(a.today_visits_jagatpura ?? 0),
      todayVisitsBajaj: Number(a.today_visits_bajaj ?? 0),
      todayVisitsJagatpura: Number(a.today_visits_jagatpura ?? 0),
      todayRevenue: Number(a.today_revenue ?? 0),
      todayRevenueBajaj: Number(a.today_revenue_bajaj ?? 0),
      todayRevenueJagatpura: Number(a.today_revenue_jagatpura ?? 0),
      monthRevenue: Number(a.month_revenue ?? 0),
      monthByMode: await labelModeBreakdown(a.by_mode),
      newToday: Number(a.new_today ?? 0),
      // owner_totals counts every PENDING follow-up due today OR EARLIER
      // (all the overdue ones too). Kept as-is for anything else reading
      // it, but the dashboard tile now shows today's alone (QA DASH-017).
      followupsToday: Number(a.followups_today ?? 0),
      followupsDueToday: await countFollowupsDueOn(t),
    };
  }
  if (!isMissingRpc(aggErr)) throw dataLoadError(aggErr);
  void logDegradedModeAlert("owner_totals", { note: "Run 0045_report_aggregates.sql — owner totals may be truncated" });

  const [todayVisitsBajaj, todayVisitsJagatpura, todayPay, monthPay, todayVisitPatients, followupsToday] =

    await Promise.all([
      supabase.from("visits").select("id", { count: "exact", head: true }).eq("visit_date", t).eq("branch", "BAJAJ_NAGAR"),
      supabase.from("visits").select("id", { count: "exact", head: true }).eq("visit_date", t).eq("branch", "JAGATPURA"),
      supabase.from("payments").select("amount_received,payment_mode,branch,visits!inner(visit_date)").eq("visits.visit_date", t),
      supabase.from("payments").select("id,amount_received,payment_mode,branch,visits!inner(visit_date)").gte("visits.visit_date", monthStart).lte("visits.visit_date", t),
      supabase.from("visits").select("patient_id").eq("visit_date", t),
      supabase.from("followups").select("id", { count: "exact", head: true }).eq("status", "PENDING").lte("due_date", t),
    ]);
  const sum = (rows: any[] | null, filt?: (r: any) => boolean) =>
    (rows ?? []).filter((r) => (filt ? filt(r) : true)).reduce((s, r) => s + Number(r.amount_received ?? 0), 0);
  const monthByMode = await fetchModeBreakdown((monthPay.data ?? []).map((r: any) => r.id));
  // "New today" = today is this patient's EARLIEST visit, not
  // patients.created_at — see the identical fix/comment in
  // fetchDoctorDashboard's fallback just above.
  const todayPatientIds = Array.from(new Set((todayVisitPatients.data ?? []).map((v: any) => v.patient_id).filter(Boolean)));
  let newTodayCount = 0;
  if (todayPatientIds.length) {
    const { data: earlierVisits, error: evErr } = await supabase
      .from("visits")
      .select("patient_id")
      .in("patient_id", todayPatientIds)
      .lt("visit_date", t);
    if (evErr) throw dataLoadError(evErr);
    const hasEarlier = new Set((earlierVisits ?? []).map((v: any) => v.patient_id));
    newTodayCount = todayPatientIds.filter((pid) => !hasEarlier.has(pid)).length;
  }
  return {
    todayVisits: (todayVisitsBajaj.count ?? 0) + (todayVisitsJagatpura.count ?? 0),
    todayVisitsBajaj: todayVisitsBajaj.count ?? 0,
    todayVisitsJagatpura: todayVisitsJagatpura.count ?? 0,
    todayRevenue: sum(todayPay.data),
    todayRevenueBajaj: sum(todayPay.data, (r) => r.branch === "BAJAJ_NAGAR"),
    todayRevenueJagatpura: sum(todayPay.data, (r) => r.branch === "JAGATPURA"),
    monthRevenue: sum(monthPay.data),
    // Was fixed monthCash/monthUpi/monthCard/monthOther fields — replaced
    // 10 Aug 2026 with a dynamic per-mode breakdown so a newly-added
    // Owner payment mode shows up here without another code change.
    monthByMode,
    newToday: newTodayCount,
    followupsToday: followupsToday.count ?? 0,
    followupsDueToday: await countFollowupsDueOn(t),
  };
}

// IST is UTC+5:30. Comparing a timestamptz column (created_at) against a
// plain "YYYY-MM-DD" string makes Postgres treat it as UTC midnight —
// about 5.5 hours off from actual IST midnight. In practice this only
// bites during roughly 12:00am-5:30am IST (a payment/registration then
// would land in "yesterday" instead of "today" in day/week/month
// totals) — outside clinic hours, but real if anyone logs something late
// or a clock is off. These explicit-offset literals make Postgres compare
// correctly regardless of the exact time of day.
// Exported so the IST boundary suite can assert on them directly — these
// four decide which calendar day every payment, visit and report row lands
// in, so they are the highest-value thing in this file to have under test.
export function istDayStart(dateStr: string): string {
  return `${dateStr}T00:00:00+05:30`;
}
export function istDayEnd(dateStr: string): string {
  return `${dateStr}T23:59:59.999+05:30`;
}
// For client-side re-bucketing of already-fetched rows by IST calendar
// day (used where we can't push the boundary into the SQL query itself).
export function istDateOf(isoTimestamp: string | null | undefined): string {
  if (!isoTimestamp) return "";
  return new Date(new Date(isoTimestamp).getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// Reads the weekday out of an IST calendar-date string safely — parsing
// at UTC noon avoids any boundary edge case near midnight.
export function istWeekday(dateStr: string): number {
  return new Date(`${dateStr}T12:00:00Z`).getUTCDay();
}

export async function fetchWeekRevenue() {
  const days: { d: string; label: string }[] = [];
  const now = istNow();
  const labels = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  for (let i = 6; i >= 0; i--) {
    const dt = new Date(now);
    dt.setUTCDate(now.getUTCDate() - i);
    const d = dt.toISOString().slice(0, 10);
    days.push({ d, label: labels[istWeekday(d)] });
  }
  const start = days[0].d;
  const end = days[days.length - 1].d;

  const { data: agg, error: aggErr } = await supabase.rpc("week_revenue", {
    p_start: start,
    p_end: end,
  });
  if (!aggErr && agg) {
    const byDay = new Map<string, number>();
    for (const r of (agg ?? []) as any[]) {
      byDay.set(String(r.day).slice(0, 10), Number(r.total ?? 0));
    }
    return days.map((day) => [day.label, byDay.get(day.d) ?? 0] as [string, number]);
  }
  if (!isMissingRpc(aggErr)) throw dataLoadError(aggErr);
  void logDegradedModeAlert("week_revenue", { note: "Run 0045_report_aggregates.sql — week chart may be truncated" });

  const { data } = await supabase
    .from("payments")
    .select("amount_received,visits!inner(visit_date)")
    .gte("visits.visit_date", start)
    .lte("visits.visit_date", end);
  return days.map((day) => {
    const total = (data ?? [])
      .filter((r: any) => r.visits?.visit_date === day.d)
      .reduce((s: number, r: any) => s + Number(r.amount_received ?? 0), 0);
    return [day.label, total] as [string, number];
  });
}


export type ReportPeriod = "today" | "week" | "month" | "lastMonth" | "year" | "custom";

// Extracted (25 Sep 2026) so the date-wise token breakdown below computes
// the exact same start/end as the aggregate totals — a hand-rolled second
// copy of this logic would risk the breakdown and the totals silently
// disagreeing on what "this month"/"last month" means.
function resolveReportPeriodRange(period: ReportPeriod, range?: { from: string; to: string }): { start: string; end: string } {
  const now = istNow();
  let start: string;
  let end: string | null = null;
  if (period === "custom") {
    // Date-wise access: any explicit IST calendar range (single day too,
    // when from === to). Falls back to today if the caller passes nothing.
    start = range?.from || now.toISOString().slice(0, 10);
    end = range?.to || start;
  } else if (period === "today") {
    start = now.toISOString().slice(0, 10);
    end = start;
  } else if (period === "week") {
    const d = new Date(now); d.setUTCDate(now.getUTCDate() - 6);
    start = d.toISOString().slice(0, 10);
  } else if (period === "month") {
    start = now.toISOString().slice(0, 8) + "01";
  } else if (period === "lastMonth") {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const e = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
    start = d.toISOString().slice(0, 10);
    end = e.toISOString().slice(0, 10);
  } else {
    start = now.getUTCFullYear() + "-01-01";
  }
  // Open-ended periods (week/month/year) have no explicit end date —
  // "no end" means "up to today".
  return { start, end: end ?? now.toISOString().slice(0, 10) };
}

export async function fetchReports(
  period: ReportPeriod,
  branch?: string,
  range?: { from: string; to: string },
) {
  const { start, end: rpcEnd } = resolveReportPeriodRange(period, range);
  const { data: agg, error: aggErr } = await supabase.rpc("report_totals", {
    p_start: start,
    p_end: rpcEnd,
    p_branch: branch ?? null,
  });
  if (!aggErr && agg) {
    const a = agg as any;
    const totalRev = Number(a.total_revenue ?? 0);
    const totalPatients = Number(a.total_patients ?? 0);
    const avg = totalPatients ? Math.round(totalRev / totalPatients) : 0;
    const byMode = await labelModeBreakdown(a.by_mode);
    return {
      rows: [
        ["Total Revenue", `₹${totalRev.toLocaleString("en-IN")}`],
        ["Total Patients", String(totalPatients)],
        ["New Patients", String(Number(a.new_patients ?? 0))],
        ["Avg per Patient", `₹${avg.toLocaleString("en-IN")}`],
        ...byMode.map((m) => [`${m.label} Collection`, `₹${m.amount.toLocaleString("en-IN")}`] as [string, string]),
        ["Outstanding", `₹${Number(a.outstanding ?? 0).toLocaleString("en-IN")}`],
        ["Leads Converted", String(Number(a.leads_converted ?? 0))],
      ] as [string, string][],
    };
  }
  if (!isMissingRpc(aggErr)) throw dataLoadError(aggErr);
  void logDegradedModeAlert("report_totals", { note: "Run 0045_report_aggregates.sql — report totals may be truncated" });

  let payQ = supabase.from("payments").select("id,amount_received,amount_charged,balance_due,payment_mode,visits!inner(visit_date)").gte("visits.visit_date", start);

  let visQ = supabase.from("visits").select("id,patient_id").gte("visit_date", start);
  // "New patients" = a patient whose visit in this period is their
  // EARLIEST visit ever, not patients.created_at (bulk-imported
  // patients' created_at is "whenever the import ran," not their real
  // first-visit date) — same bug class as owner_totals/report_totals,
  // fixed there in 0066 but missed here in the RPC-missing fallback.
  // "Leads converted" now uses leads.converted_at (migration 0072),
  // not created_at (the lead's row-creation time, unrelated to when it
  // actually converted).
  let leadQ = supabase.from("leads").select("id", { count: "exact", head: true }).eq("status", "CONVERTED").gte("converted_at", istDayStart(start));
  if (branch) {
    payQ = payQ.eq("branch", branch);
    visQ = visQ.eq("branch", branch);
  }
  payQ = payQ.lte("visits.visit_date", rpcEnd);
  visQ = visQ.lte("visit_date", rpcEnd);
  leadQ = leadQ.lte("converted_at", istDayEnd(rpcEnd));
  const [pay, vis, lead] = await Promise.all([payQ, visQ, leadQ]);
  const rows = pay.data ?? [];
  const sum = (f: (r: any) => number) => rows.reduce((s, r) => s + f(r), 0);
  const totalRev = sum((r) => Number(r.amount_received ?? 0));
  const outstanding = sum((r) => Number(r.balance_due ?? 0));
  const periodPatientIds = Array.from(new Set((vis.data ?? []).map((v: any) => v.patient_id).filter(Boolean)));
  const totalPatients = periodPatientIds.length;
  let newPatients = 0;
  if (periodPatientIds.length) {
    const { data: earlierVisits, error: evErr } = await supabase
      .from("visits")
      .select("patient_id")
      .in("patient_id", periodPatientIds)
      .lt("visit_date", start);
    if (evErr) throw dataLoadError(evErr);
    const hasEarlier = new Set((earlierVisits ?? []).map((v: any) => v.patient_id));
    newPatients = periodPatientIds.filter((pid) => !hasEarlier.has(pid)).length;
  }
  const avg = totalPatients ? Math.round(totalRev / totalPatients) : 0;
  // Was fixed Cash/UPI/Card rows — 10 Aug 2026, replaced with one row per
  // active payment mode (plus any deactivated mode with real history in
  // this period) so a new Owner-added mode shows up here automatically.
  const byMode = await fetchModeBreakdown(rows.map((r: any) => r.id));
  const modeRows: [string, string][] = byMode.map((m) => [`${m.label} Collection`, `₹${m.amount.toLocaleString("en-IN")}`]);
  return {
    rows: [
      ["Total Revenue", `₹${totalRev.toLocaleString("en-IN")}`],
      ["Total Patients", String(totalPatients)],
      ["New Patients", String(newPatients)],
      ["Avg per Patient", `₹${avg.toLocaleString("en-IN")}`],
      ...modeRows,
      ["Outstanding", `₹${outstanding.toLocaleString("en-IN")}`],
      ["Leads Converted", String(lead.count ?? 0)],
    ] as [string, string][],
  };
}

// Date-wise token breakdown (25 Sep 2026, Dr. Yadav: "token generation
// date ke hisab se dikhaye kis din kitne hue hai") — Reports only ever
// collapsed a period into ONE set of totals; this is the per-day table
// underneath it. Shares resolveReportPeriodRange with fetchReports above
// so the two can never silently disagree on what a period's date range
// is. Plain client-side aggregation (same style as fetchDaySummary) —
// no RPC needed, the row count for any reasonable report period is small
// enough to group in JS.
export interface DailyTokenCount {
  date: string;
  total: number;
  newCount: number;
  followupCount: number;
  walkIn: number;
  online: number;
}

export async function fetchDailyTokenCounts(
  period: ReportPeriod,
  branch?: string,
  range?: { from: string; to: string },
): Promise<DailyTokenCount[]> {
  const { start, end } = resolveReportPeriodRange(period, range);
  // .limit(N) does NOT override PostgREST's own server-side max-rows cap —
  // found live testing this exact function (25 Sep 2026): a "year" period
  // with ~4,500+ real visits still came back as exactly 1,000 rows despite
  // an explicit .limit(100000) (itself a prior same-day fix for an
  // original, smaller .limit(10000) — neither actually worked, both sat
  // above the real server-side cap without knowing it). fetchCardIndex()
  // already solved this correctly with .range() pagination; same pattern
  // here instead of a third broken "ask for more rows" attempt.
  const PAGE = 1000;
  const visits: { patient_id: string; visit_date: string; visit_type: string | null }[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = supabase
      .from("visits")
      .select("patient_id, visit_date, visit_type")
      .gte("visit_date", start)
      .lte("visit_date", end)
      .range(from, from + PAGE - 1);
    if (branch) q = q.eq("branch", branch);
    const { data, error } = await q;
    if (error) throw dataLoadError(error);
    if (!data || data.length === 0) break;
    visits.push(...(data as any[]));
    if (data.length < PAGE) break;
  }

  // "New" = this visit is the patient's EARLIEST ever, not just earliest
  // within the selected range — same rule as fetchDaySummary/fetchReports,
  // so a patient's first visit ever still counts as New even when the
  // report range starts partway through their history.
  const patientIds = Array.from(new Set(visits.map((v: any) => v.patient_id).filter(Boolean)));
  const firstVisitByPatient = new Map<string, string>();
  // Chunked by ID list (PostgREST request-size limit, same 300 as
  // findExistingMobiles) AND range-paginated per chunk (the same
  // server-side row cap fixed above) — a "year" period's patient set can
  // easily be 1,000+ people whose COMBINED lifetime visit history is
  // several thousand rows, well past both limits at once.
  const ID_CHUNK = 300;
  for (let i = 0; i < patientIds.length; i += ID_CHUNK) {
    const idChunk = patientIds.slice(i, i + ID_CHUNK);
    for (let from = 0; ; from += 1000) {
      const { data: allVisits, error: avErr } = await supabase
        .from("visits")
        .select("patient_id, visit_date")
        .in("patient_id", idChunk)
        .range(from, from + 999);
      if (avErr) throw dataLoadError(avErr);
      for (const v of (allVisits ?? []) as any[]) {
        const existing = firstVisitByPatient.get(v.patient_id);
        if (!existing || v.visit_date < existing) firstVisitByPatient.set(v.patient_id, v.visit_date);
      }
      if (!allVisits || allVisits.length < 1000) break;
    }
  }

  const byDate = new Map<string, DailyTokenCount>();
  for (const v of visits as any[]) {
    const d = v.visit_date;
    if (!byDate.has(d)) byDate.set(d, { date: d, total: 0, newCount: 0, followupCount: 0, walkIn: 0, online: 0 });
    const row = byDate.get(d)!;
    row.total++;
    if (firstVisitByPatient.get(v.patient_id) === d) row.newCount++;
    else row.followupCount++;
    if ((v.visit_type ?? "").toUpperCase() === "VIDEO") row.online++;
    else row.walkIn++;
  }
  // Newest date first (Dr. Yadav, same convention as the Queue sort fix:
  // "decending order me ho date naye sabse upar baaki niche").
  return Array.from(byDate.values()).sort((a, b) => b.date.localeCompare(a.date));
}

// ---------- Appointments ----------
export interface NewAppointmentInput {
  patient_name: string;
  mobile?: string;
  appointment_date: string; // YYYY-MM-DD
  appointment_time?: string;
  slot_minutes?: number;
  appointment_type?: ApptType;
  doctor?: string;
  reason?: string;
  branch?: string;
  patient_id?: string;
}

export async function fetchAppointments(date?: string): Promise<{ rows: any[]; truncated: boolean }> {
  // Re-audit finding: ascending order + limit(500) with no date meant
  // that once the table crossed 500 total rows, the oldest appointments
  // would always win the limit and new ones would never appear. The one
  // live call site always passes a date so this wasn't actively biting,
  // but the function itself wasn't safe by construction — a future
  // caller that forgot to pass date would hit it silently. Now floors
  // to today() whenever no specific date is given, so "no date" means
  // "upcoming", never "the oldest 500 ever created".
  const LIMIT = 500;
  let q = supabase.from("appointments").select("*").order("appointment_time", { ascending: true }).limit(LIMIT + 1);
  if (date) q = q.eq("appointment_date", date);
  else q = q.gte("appointment_date", today());
  const { data, error } = await q;
  // RF-10: was `if (error) return { rows: [], truncated: false }` — same
  // silent-empty-success bug as fetchLeads/fetchInventory above, same fix.
  if (error) throw dataLoadError(error);
  const rows = data ?? [];
  const truncated = rows.length > LIMIT;
  return { rows: truncated ? rows.slice(0, LIMIT) : rows, truncated };
}

// ── Kanha (AI) appointment requests (15 Dec 2026, migration 0116) ──
// The AiSensy bot takes a patient's details and a PREFERRED time; the
// ai-bot-lead-webhook edge function writes one row per chat. Staff call,
// fix the real time ("Pakka karo" creates a NEW appointment), move it
// later, or cancel. Nothing here sends a WhatsApp.
export interface AiBotRequest {
  id: string;
  received_at: string;
  updated_at: string;
  wa_phone: string | null;
  patient_name: string | null;
  patient_mobile: string | null;
  health_concern: string | null;
  patient_for: string | null;
  since_when: string | null;
  treatment_tried: string | null;
  visit_mode: string | null;
  city: string | null;
  preferred_slot: string | null;
  summary: string | null;
  lead_id: string | null;
  patient_id: string | null;
  status: "NEW" | "CONFIRMED" | "CANCELLED" | "DONE";
  appointment_id: string | null;
  staff_note: string | null;
  handled_by: string | null;
  handled_at: string | null;
}

const AI_REQ_COLS =
  "id, received_at, updated_at, wa_phone, patient_name, patient_mobile, health_concern, patient_for, since_when, treatment_tried, visit_mode, city, preferred_slot, summary, lead_id, patient_id, status, appointment_id, staff_note, handled_by, handled_at";

/** Open requests first (oldest waiting on top), then the last 7 days of handled ones. */
export async function fetchAiBotRequests(): Promise<AiBotRequest[]> {
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const [open, done] = await Promise.all([
    supabase.from("ai_bot_requests").select(AI_REQ_COLS).eq("status", "NEW").order("received_at", { ascending: true }).limit(200),
    supabase.from("ai_bot_requests").select(AI_REQ_COLS).neq("status", "NEW").gte("handled_at", weekAgo).order("handled_at", { ascending: false }).limit(50),
  ]);
  if (open.error) throw new Error(open.error.message);
  if (done.error) throw new Error(done.error.message);
  return [...(open.data ?? []), ...(done.data ?? [])] as AiBotRequest[];
}

/** The number staff should call: the one the patient gave, else the WhatsApp number. */
export function aiRequestCallMobile(r: Pick<AiBotRequest, "patient_mobile" | "wa_phone">): string | null {
  const d = (r.patient_mobile ?? "").replace(/\D/g, "");
  if (d.length >= 10) return d.slice(-10);
  return r.wa_phone;
}

export async function confirmAiBotRequest(
  req: Pick<AiBotRequest, "id" | "lead_id">,
  input: { appointmentId: string; staffName?: string | null; note?: string | null },
) {
  const nowIso = new Date().toISOString();
  const { error } = await supabase.from("ai_bot_requests").update({
    status: "CONFIRMED",
    appointment_id: input.appointmentId,
    staff_note: input.note?.trim() || null,
    handled_by: input.staffName ?? null,
    handled_at: nowIso,
    updated_at: nowIso,
  }).eq("id", req.id);
  if (error) return { success: false, error: error.message };
  if (req.lead_id) {
    await supabase.from("leads").update({ status: "APPOINTMENT_FIXED", inbound_flag: null }).eq("id", req.lead_id);
  }
  return { success: true, error: null };
}

export async function cancelAiBotRequest(id: string, input: { staffName?: string | null; note?: string | null }) {
  const nowIso = new Date().toISOString();
  const { error } = await supabase.from("ai_bot_requests").update({
    status: "CANCELLED",
    staff_note: input.note?.trim() || null,
    handled_by: input.staffName ?? null,
    handled_at: nowIso,
    updated_at: nowIso,
  }).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

/** "Ho gaya": staff handled a Kanha request that is not an appointment
 * (staff needed, follow-up, payment check). 0118, 17 Dec 2026. */
export async function doneAiBotRequest(id: string, input: { staffName?: string | null; note?: string | null }) {
  const nowIso = new Date().toISOString();
  const { error } = await supabase.from("ai_bot_requests").update({
    status: "DONE",
    staff_note: input.note?.trim() || null,
    handled_by: input.staffName ?? null,
    handled_at: nowIso,
    updated_at: nowIso,
  }).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

/** How many Kanha requests still wait for staff (for banners outside Leads). */
export async function countOpenAiBotRequests(): Promise<number> {
  const { count, error } = await supabase.from("ai_bot_requests").select("id", { count: "exact", head: true }).eq("status", "NEW");
  if (error) throw new Error(error.message);
  return count ?? 0;
}

export async function fetchAppointmentById(id: string) {
  const { data, error } = await supabase.from("appointments").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

export async function createAppointment(input: NewAppointmentInput) {
  // Clinic band / half day (18 Dec 2026): never book into a closure.
  const date = (input as any).appointment_date as string | undefined;
  const branch = (input as any).branch as string | undefined;
  if (date && branch) {
    try {
      const c = closureFor(await fetchClinicClosures(date, date), branch, date);
      if (c && closureBlocksTime(c, (input as any).appointment_time)) {
        return { success: false, error: c.kind === "FULL" ? "Is din clinic band hai" : `Is din half day hai: sirf ${c.open_from}–${c.open_to} khula`, data: null };
      }
    } catch { /* closure list unreadable: do not block booking */ }
  }
  const { data, error } = await supabase
    .from("appointments")
    .insert({ ...input, status: "Confirmed" })
    .select()
    .single();
  if (error) return { success: false, error: error.message, data: null };
  return { success: true, error: null, data };
}

// Statuses an appointment moves through: Confirmed/Tentative -> Arrived
// (entered the clinic) -> Started (consultation / call has begun) ->
// Completed. An online follow-up has no clinic step: Confirmed -> Started.
export const ACTIVE_APPT_STATUSES = ["Confirmed", "Tentative", "Arrived", "Started"];

// Each patient's next live appointment (today or later, not cancelled or
// completed), for the Appointment / Reschedule buttons shown next to a
// patient in Queue, Search and the profile.
export async function fetchUpcomingAppointmentsByPatient(patientIds: string[]): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  const ids = Array.from(new Set(patientIds.filter(Boolean)));
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from("appointments")
      .select("*")
      .in("patient_id", ids.slice(i, i + 200))
      .in("status", ACTIVE_APPT_STATUSES)
      .gte("appointment_date", today())
      .order("appointment_date", { ascending: true })
      .order("appointment_time", { ascending: true });
    if (error) throw dataLoadError(error);
    for (const a of data ?? []) {
      const pid = (a as any).patient_id;
      const first = out.get(pid);
      if (!first) out.set(pid, a);
      // the one after it, so a patient in today's appointment also shows
      // their next booked day (21 Nov 2026)
      else if (!first.next_after) first.next_after = a;
    }
  }
  return out;
}

// Whether the patient already has a live visit today (so "Clinic aaya"
// must not create a second token).
export async function fetchTodayVisitForPatient(patientId: string) {
  const { data, error } = await supabase
    .from("visits")
    .select("id, token_number, visit_status")
    .eq("patient_id", patientId)
    .eq("visit_date", today())
    .eq("is_deleted", false)
    .limit(1)
    .maybeSingle();
  if (error) throw dataLoadError(error);
  return data as { id: string; token_number: string | null; visit_status: string } | null;
}

// An appointment booked for someone not yet registered: once registration
// (or check-in) is done, tie it to the patient and mark them Arrived — so the
// queue can show the token and stage against the appointment.
export async function linkAppointmentArrived(appointmentId: string, patientId: string) {
  const { error } = await supabase
    .from("appointments")
    .update({ patient_id: patientId, status: "Arrived" })
    .eq("id", appointmentId);
  if (!error) await markTodayVisitArrived(patientId);
  return { success: !error, error: error?.message ?? null };
}

// An appointment's Arrived also counts as the visit's arrival (Live Flow
// "Arrived" stage): stamps today's not-yet-arrived visit of this patient.
export async function markTodayVisitArrived(patientId: string) {
  const { error } = await supabase
    .from("visits")
    .update({ arrived_at: new Date().toISOString() })
    .eq("patient_id", patientId)
    .eq("visit_date", today())
    .eq("is_deleted", false)
    .is("arrived_at", null);
  return { success: !error, error: error?.message ?? null };
}

// Queue actions on a visit (0102). Cancel takes the patient out of the queue
// (refused when a payment was taken); reschedule moves the patient to another
// day; arrived just records that reception saw the patient arrive.
export async function cancelVisit(visitId: string, reason?: string) {
  const { error } = await supabase.rpc("cancel_visit", { p_visit_id: visitId, p_reason: reason ?? null });
  return { success: !error, error: error?.message ?? null };
}
export async function rescheduleVisit(visitId: string, newDate: string) {
  const { data, error } = await supabase.rpc("reschedule_visit", { p_visit_id: visitId, p_new_date: newDate });
  return { success: !error, error: error?.message ?? null, moved: !!(data as any)?.moved, token: ((data as any)?.token as string | undefined) ?? null };
}
export async function markVisitArrived(visitId: string, arrived = true) {
  const { error } = await supabase.from("visits").update({ arrived_at: arrived ? new Date().toISOString() : null }).eq("id", visitId);
  return { success: !error, error: error?.message ?? null };
}

export async function updateAppointmentStatus(id: string, status: string) {
  const { error } = await supabase.from("appointments").update({ status }).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

// Reschedule (24 Sep 2026) — moves an existing appointment to a new
// date/time/branch/type instead of cancel-and-recreate, which would have
// lost the original patient_id link and any WhatsApp-consent context
// already captured on the row. Status is deliberately left untouched —
// a rescheduled Tentative stays Tentative, a Confirmed stays Confirmed.
export async function rescheduleAppointment(
  id: string,
  patch: { appointment_date: string; appointment_time: string; slot_minutes?: number; branch?: string; appointment_type?: ApptType },
) {
  const { error } = await supabase.from("appointments").update(patch).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

// ---------- Appointment slot config + VIP reserved slots ----------
// Deliberately built on the existing `settings` key-value table (already
// used for backup-doctor config, reception permissions, Case-DR levels) —
// no new table/column needed, so this needs no SQL step to turn on.

export type ApptBranch = "BAJAJ_NAGAR" | "JAGATPURA";

// New Case vs Follow-up (10 Aug 2026, Dr. Yadav's decision): new cases run
// 30-60 min and are handled by Junior Doctors, follow-ups are much shorter.
// Each type gets its own slot duration and an optional daily cap per
// branch, so reception can book either quickly without the two competing
// for the same undifferentiated slot grid. Deliberately NOT tied to a
// specific Junior Doctor yet — that's a time-block only for now, doctor
// assignment can be added later without reshaping this.
// CALL_BACK (25 Sep 2026) — a scheduled time for an Online Follow-up call
// or a Complaint callback, booked from the new Call Desk. Dr. Yadav will
// define the real hour-windows (when he takes online patients vs when
// complaints get answered) later; for now it shares the same branch-level
// `hours` every type already uses, with its own slotMinutes/dailyCap.
export type ApptType = "NEW" | "FOLLOWUP" | "CALL_BACK";
export const APPT_TYPES: ApptType[] = ["NEW", "FOLLOWUP", "CALL_BACK"];
// Labels as Dr. Yadav names them (23 Oct 2026): a clinic follow-up is
// "Offline", the call/online one "Online". The stored codes are unchanged.
export const apptTypeLabel = (t: ApptType) => (t === "NEW" ? "New Case" : t === "FOLLOWUP" ? "Offline Follow-up" : "Online Follow-up");

export interface TypeSlotConfig {
  slotMinutes: number;
  // null/undefined = unlimited. Simple daily total per branch, not a
  // per-hour or per-doctor cap — Owner can tighten this later if needed.
  dailyCap: Record<ApptBranch, number | null>;
}

export interface SlotConfig {
  /** @deprecated kept only so old saved settings still parse; superseded by typeConfig[type].slotMinutes */
  slotMinutes: number;
  capacityPerSlot: number;
  hours: Record<ApptBranch, { start: string; end: string }>;
  /** Weekdays a branch takes appointments, 0 = Sunday … 6 = Saturday
   * (APPT-016, 17 Dec 2026). */
  days: Record<ApptBranch, number[]>;
  typeConfig: Record<ApptType, TypeSlotConfig>;
}

// Real clinic timings (website, confirmed 25 Nov 2026): Bajaj Nagar
// Mon–Sat 11 AM–8 PM, Jagatpura Sunday only 11 AM–2 PM. Owner decision
// 16 Dec 2026: Bajaj Nagar Sunday slots stay OPEN (exception / same-day
// cases), so Bajaj Nagar has all 7 days. Owner can change both in
// Appointments → Slot Settings.
export const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
export const WEEKDAY_SHORT = ["Ravi", "Som", "Mangal", "Budh", "Guru", "Shukra", "Shani"];

/** Weekday (0 = Sunday) of a "YYYY-MM-DD" date, independent of the device timezone. */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function branchOpenOn(cfg: Pick<SlotConfig, "days">, branch: ApptBranch, date: string): boolean {
  const days = cfg.days?.[branch] ?? ALL_WEEKDAYS;
  return days.includes(weekdayOf(date));
}

export const DEFAULT_SLOT_CONFIG: SlotConfig = {
  slotMinutes: 15,
  capacityPerSlot: 2,
  hours: {
    "BAJAJ_NAGAR": { start: "11:00", end: "20:00" },
    "JAGATPURA": { start: "11:00", end: "14:00" },
  },
  days: {
    "BAJAJ_NAGAR": ALL_WEEKDAYS,
    "JAGATPURA": [0],
  },
  typeConfig: {
    NEW: {
      slotMinutes: 45,
      dailyCap: { BAJAJ_NAGAR: null, JAGATPURA: null },
    },
    FOLLOWUP: {
      slotMinutes: 15,
      dailyCap: { BAJAJ_NAGAR: null, JAGATPURA: null },
    },
    CALL_BACK: {
      slotMinutes: 15,
      dailyCap: { BAJAJ_NAGAR: null, JAGATPURA: null },
    },
  },
};

export async function fetchSlotConfig(): Promise<SlotConfig> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "appointment_slot_config").maybeSingle();
  if (error) console.error("fetchSlotConfig failed:", error.message);
  if (!data?.value) return DEFAULT_SLOT_CONFIG;
  try {
    const parsed = JSON.parse(data.value);
    return {
      slotMinutes: parsed.slotMinutes ?? DEFAULT_SLOT_CONFIG.slotMinutes,
      capacityPerSlot: parsed.capacityPerSlot ?? DEFAULT_SLOT_CONFIG.capacityPerSlot,
      hours: { ...DEFAULT_SLOT_CONFIG.hours, ...(parsed.hours ?? {}) },
      days: { ...DEFAULT_SLOT_CONFIG.days, ...(parsed.days ?? {}) },
      // Settings saved before 10 Aug 2026 won't have typeConfig at all —
      // fall back to defaults per type rather than crashing on a missing key.
      typeConfig: {
        NEW: { ...DEFAULT_SLOT_CONFIG.typeConfig.NEW, ...(parsed.typeConfig?.NEW ?? {}) },
        FOLLOWUP: { ...DEFAULT_SLOT_CONFIG.typeConfig.FOLLOWUP, ...(parsed.typeConfig?.FOLLOWUP ?? {}) },
        CALL_BACK: { ...DEFAULT_SLOT_CONFIG.typeConfig.CALL_BACK, ...(parsed.typeConfig?.CALL_BACK ?? {}) },
      },
    };
  } catch {
    return DEFAULT_SLOT_CONFIG;
  }
}

export async function saveSlotConfig(cfg: SlotConfig) {
  await upsertSetting("appointment_slot_config", JSON.stringify(cfg));
}

// Generates "HH:MM" strings from start (inclusive) to end (exclusive) at the given interval.
export function generateSlots(start: string, end: string, minutes: number): string[] {
  const slots: string[] = [];
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  let h = sh, m = sm;
  let guard = 0; // safety valve against a bad config (e.g. end before start) looping forever
  while ((h < eh || (h === eh && m < em)) && guard < 500) {
    slots.push(`${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`);
    m += minutes;
    while (m >= 60) { m -= 60; h += 1; }
    guard++;
  }
  return slots;
}

export interface VipSlot { id: string; branch: ApptBranch; date: string; time: string; note?: string }

export async function fetchVipSlots(): Promise<VipSlot[]> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "vip_reserved_slots").maybeSingle();
  if (error) console.error("fetchVipSlots failed:", error.message);
  try { return data?.value ? JSON.parse(data.value) : []; } catch { return []; }
}

export async function addVipSlot(slot: Omit<VipSlot, "id">) {
  const list = await fetchVipSlots();
  const withId: VipSlot = { ...slot, id: `VIP_${Date.now()}` };
  list.push(withId);
  await upsertSetting("vip_reserved_slots", JSON.stringify(list));
  return withId;
}

export async function removeVipSlot(id: string) {
  const list = await fetchVipSlots();
  await upsertSetting("vip_reserved_slots", JSON.stringify(list.filter((s) => s.id !== id)));
}

// ---------- Clinic band / half day (18 Dec 2026, table clinic_closures, 0125) ----------
export type { ClinicClosure } from "./clinicClosures";

export async function fetchClinicClosures(fromDate: string = today(), toDate?: string): Promise<ClinicClosure[]> {
  let q = supabase
    .from("clinic_closures")
    .select("id, closure_date, branch, kind, open_from, open_to, reason, created_by_name, created_at")
    .eq("is_deleted", false)
    .gte("closure_date", fromDate)
    .order("closure_date", { ascending: true })
    .limit(200);
  if (toDate) q = q.lte("closure_date", toDate);
  const { data, error } = await q;
  if (error) throw dataLoadError(error);
  return (data ?? []) as ClinicClosure[];
}

export async function saveClinicClosure(input: {
  closure_date: string; branch: "BAJAJ_NAGAR" | "JAGATPURA" | "BOTH"; kind: "FULL" | "HALF";
  open_from?: string | null; open_to?: string | null; reason?: string | null; created_by_name?: string | null;
}): Promise<{ success: boolean; error: string | null }> {
  const { error } = await supabase.from("clinic_closures").insert({
    closure_date: input.closure_date,
    branch: input.branch,
    kind: input.kind,
    open_from: input.kind === "HALF" ? input.open_from : null,
    open_to: input.kind === "HALF" ? input.open_to : null,
    reason: input.reason?.trim() || null,
    created_by_name: input.created_by_name ?? null,
  });
  return { success: !error, error: error?.message ?? null };
}

export async function removeClinicClosure(id: string): Promise<{ success: boolean; error: string | null }> {
  const { error } = await supabase.from("clinic_closures").update({ is_deleted: true }).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

export interface ClosureCall {
  closure: ClinicClosure;
  appointment: { id: string; patient_id: string | null; patient_name: string | null; mobile: string | null; appointment_date: string; appointment_time: string | null; branch: string | null; appointment_type: string | null; status: string };
}

/** Booked appointments that fall in an upcoming closure and whose patient has not been told yet. */
export async function fetchClosureCallList(): Promise<ClosureCall[]> {
  const closures = await fetchClinicClosures(today());
  if (closures.length === 0) return [];
  const dates = Array.from(new Set(closures.map((c) => c.closure_date)));
  const { data, error } = await supabase
    .from("appointments")
    .select("id, patient_id, patient_name, mobile, appointment_date, appointment_time, branch, appointment_type, status, closure_informed_at")
    .in("appointment_date", dates)
    .in("status", ACTIVE_APPT_STATUSES)
    .is("closure_informed_at", null)
    .order("appointment_date", { ascending: true })
    .order("appointment_time", { ascending: true })
    .limit(500);
  if (error) throw dataLoadError(error);
  const out: ClosureCall[] = [];
  for (const a of (data ?? []) as any[]) {
    const c = closureFor(closures, a.branch ?? "", a.appointment_date);
    if (c && closureBlocksTime(c, a.appointment_time)) out.push({ closure: c, appointment: a });
  }
  return out;
}

export async function markClosureInformed(appointmentId: string, staffName?: string | null): Promise<{ success: boolean; error: string | null }> {
  const { error } = await supabase
    .from("appointments")
    .update({ closure_informed_at: new Date().toISOString(), closure_informed_by: staffName ?? null })
    .eq("id", appointmentId);
  return { success: !error, error: error?.message ?? null };
}

export interface SlotInfo { time: string; booked: number; capacity: number; vip: boolean; vipNote?: string; full: boolean; capReached: boolean }

// Combines slot config + today's actual bookings + any VIP holds for this
// exact date/branch/type into one list the New Appointment picker can
// render directly. `type` picks which duration generates the slot grid
// (New Case slots are longer, so there are fewer of them across the same
// operating hours) and whether the type's daily cap has already been hit —
// once hit, every slot for that type/date/branch shows full, on top of the
// existing per-slot capacity check.
export async function fetchSlotAvailability(date: string, branch: ApptBranch, type: ApptType = "FOLLOWUP"): Promise<SlotInfo[]> {
  const [cfg, vip, appts, closures] = await Promise.all([
    fetchSlotConfig(),
    fetchVipSlots(),
    fetchAppointments(date),
    fetchClinicClosures(date, date),
  ]);
  // APPT-016: no slots on a day the branch is closed.
  if (!branchOpenOn(cfg, branch, date)) return [];
  const hours = cfg.hours[branch] ?? DEFAULT_SLOT_CONFIG.hours[branch];
  const typeCfg = cfg.typeConfig[type] ?? DEFAULT_SLOT_CONFIG.typeConfig[type];
  // Clinic band / half day (18 Dec 2026): none on a closed day, only the
  // open window on a half day.
  const times = filterTimesForClosure(generateSlots(hours.start, hours.end, typeCfg.slotMinutes), closureFor(closures, branch, date));
  const activeAppts = appts.rows.filter((a) => a.branch === branch && a.status !== "Cancelled");
  const activeOfType = activeAppts.filter((a) => (a.appointment_type ?? "FOLLOWUP") === type);
  const dailyCap = typeCfg.dailyCap[branch];
  const capReached = dailyCap != null && activeOfType.length >= dailyCap;
  const vipForThis = vip.filter((v) => v.date === date && v.branch === branch);
  return times.map((t) => {
    const booked = activeOfType.filter((a) => (a.appointment_time ?? "").slice(0, 5) === t).length;
    const vipMatch = vipForThis.find((v) => v.time === t);
    return {
      time: t,
      booked,
      capacity: cfg.capacityPerSlot,
      vip: !!vipMatch,
      vipNote: vipMatch?.note,
      full: capReached || booked >= cfg.capacityPerSlot,
      capReached,
    };
  });
}

// ---------- Deliveries ----------
export const DELIVERY_STEPS = ["Packed", "Dispatched", "Out for Delivery", "Delivered"] as const;

export interface NewDeliveryInput {
  patient_id?: string;
  visit_id?: string;
  patient_name?: string;
  token?: string;
  area?: string;
  partner: string;
  address?: string;
  advance_amount_paid: number;
  branch?: string;
  // Family courier consolidation (25 Sep 2026) — set when this delivery is
  // sharing a physical parcel with a linked family member's order at the
  // same address (see findCombinableFamilyDelivery). Purely a display/
  // packing grouping hint for Pharmacy — each row still tracks its own
  // advance/status independently.
  combined_with_delivery_id?: string;
}

export async function fetchDeliveries() {
  const { data, error } = await supabase
    .from("deliveries")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) throw dataLoadError(error);
  return data ?? [];
}

export async function createDelivery(input: NewDeliveryInput) {
  if (!input.advance_amount_paid || input.advance_amount_paid <= 0) {
    return { success: false, error: "Advance payment is required before creating a delivery", data: null };
  }
  const { data, error } = await supabase
    .from("deliveries")
    .insert({ ...input, status: "Packed" })
    .select()
    .single();
  if (error) return { success: false, error: error.message, data: null };
  return { success: true, error: null, data };
}

export async function updateDelivery(id: string, patch: { status?: string; note?: string }) {
  const { error } = await supabase.from("deliveries").update(patch).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

// 18 Sep 2026 — courier/delivery matters a lot more now that online
// consultation is live: a patient who never comes to the clinic in person
// has no way to know their medicine order is even moving unless WhatsApp
// tells them. This used to update `deliveries.status` with zero patient
// communication at every stage. Needs an approved AiSensy campaign named
// exactly "delivery_update" (lowercase — AiSensy's campaign-creation form
// only accepts lowercase names) with a template shaped like:
// "Namaste {{1}} ji! Aapke order ka update: {{2}}. {{3}} — YHC Jaipur"
// where {{2}} is the human status line below and {{3}} is the tracking
// note (AWB/driver) if one was entered, blank otherwise. Fire-and-forget:
// a WhatsApp hiccup must never block the status update itself.
const DELIVERY_STATUS_MESSAGE: Record<string, string> = {
  Packed: "Aapka order pack ho gaya hai, jaldi hi bheja jayega",
  Dispatched: "Aapka order nikal gaya hai",
  "Out for Delivery": "Aapka order aaj delivery ke liye nikal chuka hai",
  Delivered: "Aapka order deliver ho gaya — dhanyavaad!",
  Issue: "Aapke order mein thodi dikkat aa gayi hai, clinic se jald hi call aayega",
};
export async function notifyDeliveryUpdate(patientId: string | null | undefined, patientName: string, status: string, note?: string | null) {
  if (!patientId) return;
  const message = DELIVERY_STATUS_MESSAGE[status];
  if (!message) return;
  await sendWhatsApp({
    campaignName: "delivery_update",
    destination: "",
    userName: patientName,
    patientId,
    templateParams: [patientName, message, note?.trim() ? `Tracking: ${note.trim()}` : ""],
  });
}

export async function fetchStockIssues(limit = 10) {
  const { data, error } = await supabase
    .from("audit_log")
    .select("*")
    .eq("action", "STOCK_ISSUE")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw dataLoadError(error);
  return data ?? [];
}

export async function reportStockIssue(visitId: string, note: string) {
  const { error } = await supabase.from("audit_log").insert({
    action: "STOCK_ISSUE",
    table_name: "visits",
    record_id: visitId,
    new_value: note,
  });
  return { success: !error, error: error?.message ?? null };
}

// Was a flat .limit(500) with no way to tell staff "there's more" — unlike
// fetchLeads/fetchInventory/fetchAppointments, which all use this same
// LIMIT+1 pattern and expose `truncated` to their screens. Outstanding
// Dues is the one screen whose entire purpose is "don't let a due slip
// through," so silently hiding the smaller dues past #500 was the most
// consequential instance of this gap.
export async function fetchOutstandingPatients(): Promise<{ rows: any[]; truncated: boolean }> {
  const LIMIT = 500;
  const { data, error } = await supabase
    .from("patients")
    .select("id, name, mobile, patient_code, card_series, card_register, card_number, current_balance, last_visit_date, branch")
    .gt("current_balance", 0)
    .order("current_balance", { ascending: false })
    .limit(LIMIT + 1);
  if (error) throw dataLoadError(error);
  const rows = data ?? [];
  const truncated = rows.length > LIMIT;
  return { rows: truncated ? rows.slice(0, LIMIT) : rows, truncated };
}

export async function fetchStaff() {
  const { data, error } = await supabase
    .from("users")
    .select("*")
    .eq("is_deleted", false)
    .order("role", { ascending: true })
    .limit(200);
  if (error) throw dataLoadError(error);
  return data ?? [];
}

export interface NewStaffInput {
  name: string;
  mobile: string;
  role: string;
  branch: string | null;
}

/**
 * Adds a staff PROFILE row to the "users" table only. This does NOT create
 * their login (Supabase Auth requires an email+password account, which
 * needs a service-role key and can't be done from the browser). After
 * running this, the login account must be created once via the
 * create-staff-login Edge Function (see supabase/functions/create-staff-login)
 * or manually in the Supabase dashboard, matching mobile@yhcos.in + PIN.
 *
 * Routes through upsert_staff_profile_atomic (0054) rather than a direct
 * insert — `users` deliberately has no INSERT/UPDATE RLS policy for
 * authenticated (it's read-sensitive: PINs, roles), so a direct write here
 * used to throw an RLS violation for every caller, including the real
 * Owner. The RPC checks the caller's real role server-side and writes as
 * its SECURITY DEFINER owner, the same pattern already used for
 * merge_patients_atomic/resolve_payment_adjustment/restore_trashed_row.
 */
export async function addStaffProfile(input: NewStaffInput) {
  const { data, error } = await supabase.rpc("upsert_staff_profile_atomic", {
    p_id: null,
    p_name: input.name,
    p_mobile: input.mobile,
    p_role: input.role,
    p_branch: input.branch,
  });
  if (error) return { success: false, error: error.message, data: null };
  return { success: true, error: null, data };
}

export interface UpdateStaffInput {
  id: string;
  name: string;
  mobile: string;
  role: string;
  branch: string | null;
}

// Profile-field edit only (name/mobile/role/branch) — does not touch login
// email or PIN, that stays on the create-staff-login Edge Function path
// (EditEmailModal in owner.staff.tsx) since changing a login email needs
// the service-role key.
//
// Same RPC as addStaffProfile above, same reason: the old direct
// `.update()` had no matching RLS policy either, so it silently affected 0
// rows (Postgres doesn't error on a 0-row UPDATE) and this function never
// checked the row count — Owner saw a false "success" while nothing
// actually changed. The RPC raises an explicit error if the id doesn't
// resolve to a real, updated row, so a failure can no longer look like success.
export async function updateStaffProfile(input: UpdateStaffInput) {
  const { error } = await supabase.rpc("upsert_staff_profile_atomic", {
    p_id: input.id,
    p_name: input.name,
    p_mobile: input.mobile,
    p_role: input.role,
    p_branch: input.branch,
  });
  return { success: !error, error: error?.message ?? null };
}

// Visits older than the 30-day queue floor that are still not DONE are
// exactly the ones that stopped showing up in every staff queue (see
// fetchTodayQueue/fetchTodayQueueCaseDR). Hiding genuinely stuck/forgotten
// cases from EVERYONE isn't the goal — this gives the Owner a way to see
// them, since staff queues intentionally no longer will.
export async function fetchStaleOpenVisits() {
  const { data, error } = await supabase
    .from("visits")
    .select("id,visit_date,visit_status,token_number,branch,patient:patients(name,mobile,patient_code,card_series,card_register,card_number)")
    .neq("visit_status", "DONE")
    .lt("visit_date", thirtyDaysAgo())
    .order("visit_date", { ascending: true })
    .limit(200);
  if (error) throw dataLoadError(error);
  return data ?? [];
}

// ---------- Patient delivery addresses (24 Sep 2026, migration 0080) ----------
// Separate from patients.address/city/pincode (the single general
// profile address, still used at registration/profile display) — this
// is a one-to-many list specifically for courier: online-bundle
// patients often want medicine sent to a different place each time
// (home vs office vs native village).
export interface PatientAddress {
  id: string;
  patient_id: string;
  label: string;
  address: string;
  city: string | null;
  pincode: string | null;
  is_default: boolean;
  created_at: string;
}

export async function fetchPatientAddresses(patientId: string): Promise<PatientAddress[]> {
  const { data, error } = await supabase
    .from("patient_addresses")
    .select("*")
    .eq("patient_id", patientId)
    .order("is_default", { ascending: false })
    .order("created_at", { ascending: true });
  if (error) throw dataLoadError(error);
  return data ?? [];
}

export async function addPatientAddress(patientId: string, input: { label: string; address: string; city?: string; pincode?: string; is_default?: boolean }) {
  const { data, error } = await supabase
    .from("patient_addresses")
    .insert({
      patient_id: patientId,
      label: input.label.trim() || "Ghar",
      address: input.address.trim(),
      city: input.city?.trim() || null,
      pincode: input.pincode?.trim() || null,
      is_default: !!input.is_default,
    })
    .select()
    .single();
  if (error) return { success: false, error: error.message, data: null };
  return { success: true, error: null, data: data as PatientAddress };
}

export async function updatePatientAddress(id: string, patch: { label?: string; address?: string; city?: string | null; pincode?: string | null; is_default?: boolean }) {
  const { error } = await supabase.from("patient_addresses").update(patch).eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

export async function deletePatientAddress(id: string) {
  const { error } = await supabase.from("patient_addresses").delete().eq("id", id);
  return { success: !error, error: error?.message ?? null };
}

// ---------- Online Follow-up requests (25 Sep 2026, migration 0081) ----------
// Payment-gated online follow-up: reception logs what the patient wants,
// nothing reaches the doctor until a payment screenshot is uploaded and
// confirmed — confirm_online_followup_request_atomic() creates the real
// visits/payments/deliveries rows in one transaction at that moment, dated
// today, so the existing (visit_date-keyed) day-summary/report counts land
// on the right day without any changes to them. Never used for a walk-in —
// walk-in check-in/payment stays exactly as it was (see register.tsx).
export type OnlineFollowupDeliveryMethod = "SELF_PICKUP" | "JAIPUR_COURIER" | "COURIER";
export type OnlineFollowupStatus = "AWAITING_PAYMENT" | "CONFIRMED" | "CANCELLED";

export interface OnlineFollowupRequest {
  id: string;
  patient_id: string;
  branch: string;
  note: string;
  days_requested: number | null;
  delivery_method: OnlineFollowupDeliveryMethod;
  delivery_address_id: string | null;
  delivery_address_text: string | null;
  amount_expected: number;
  status: OnlineFollowupStatus;
  payment_screenshot_doc_id: string | null;
  amount_confirmed: number | null;
  visit_id: string | null;
  delivery_id: string | null;
  created_by: string | null;
  created_at: string;
  confirmed_by: string | null;
  confirmed_at: string | null;
  patient?: { name: string; mobile: string; patient_code: string | null; card_series?: string | null; card_register?: string | null; card_number?: string | null } | null;
}

// Owner-editable, same settings-key pattern as appointment_slot_config —
// "agle saal fees badhana/ghatana" should always be a settings edit, never
// a code change. "upto 2 month medicine" per Dr. Yadav's spec — a flat
// rate regardless of days within that window, not a per-day rate.
export interface OnlineFollowupPricing {
  selfPickup: number;
  jaipurCourier: number;
  courier: number;
}
export const DEFAULT_ONLINE_FOLLOWUP_PRICING: OnlineFollowupPricing = {
  selfPickup: 2500,
  jaipurCourier: 2600,
  courier: 2700,
};

export async function fetchOnlineFollowupPricing(): Promise<OnlineFollowupPricing> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "online_followup_pricing").maybeSingle();
  if (error) console.error("fetchOnlineFollowupPricing failed:", error.message);
  if (!data?.value) return DEFAULT_ONLINE_FOLLOWUP_PRICING;
  try {
    return { ...DEFAULT_ONLINE_FOLLOWUP_PRICING, ...JSON.parse(data.value) };
  } catch {
    return DEFAULT_ONLINE_FOLLOWUP_PRICING;
  }
}

export async function saveOnlineFollowupPricing(pricing: OnlineFollowupPricing) {
  await upsertSetting("online_followup_pricing", JSON.stringify(pricing));
}

export function onlineFollowupAmountFor(method: OnlineFollowupDeliveryMethod, pricing: OnlineFollowupPricing, combining: boolean): number {
  // Dr. Yadav: 2 family members combining into one parcel pay "2500 + 2500
  // + 200" total — the courier surcharge is charged once per combined
  // group, not once per person. Whichever request is joining an existing
  // delivery (combining=true) is priced at the base/self-pickup rate; the
  // surcharge already sits on the first request in the group.
  if (combining) return pricing.selfPickup;
  if (method === "JAIPUR_COURIER") return pricing.jaipurCourier;
  if (method === "COURIER") return pricing.courier;
  return pricing.selfPickup;
}

export async function fetchOnlineFollowupRequests(status?: OnlineFollowupStatus): Promise<OnlineFollowupRequest[]> {
  let q = supabase
    .from("online_followup_requests")
    .select("*, patient:patients(name, mobile, patient_code, card_series, card_register, card_number)")
    .order("created_at", { ascending: true });
  if (status) q = q.eq("status", status);
  const { data, error } = await q.limit(200);
  if (error) throw dataLoadError(error);
  return (data ?? []) as OnlineFollowupRequest[];
}

export async function createOnlineFollowupRequest(input: {
  patient_id: string;
  branch: string;
  note: string;
  days_requested?: number;
  delivery_method: OnlineFollowupDeliveryMethod;
  delivery_address_id?: string;
  delivery_address_text?: string;
  amount_expected: number;
  created_by?: string;
}) {
  const { data, error } = await supabase
    .from("online_followup_requests")
    .insert({
      patient_id: input.patient_id,
      branch: input.branch,
      note: input.note.trim(),
      days_requested: input.days_requested ?? null,
      delivery_method: input.delivery_method,
      delivery_address_id: input.delivery_address_id ?? null,
      delivery_address_text: input.delivery_address_text ?? null,
      amount_expected: input.amount_expected,
      created_by: input.created_by ?? null,
    })
    .select()
    .single();
  if (error) return { success: false, error: error.message, data: null };
  return { success: true, error: null, data: data as OnlineFollowupRequest };
}

export async function cancelOnlineFollowupRequest(id: string) {
  const { error } = await supabase
    .from("online_followup_requests")
    .update({ status: "CANCELLED" })
    .eq("id", id)
    .eq("status", "AWAITING_PAYMENT");
  return { success: !error, error: error?.message ?? null };
}

// 25 Sep 2026 — amount_charged/amount_received split (advance/partial
// payment support): Dr. Yadav found the confirm step had no way to record
// "patient paid an advance now, rest is due" — every other payment path in
// this app already separates the two. See migration 0082.
export async function confirmOnlineFollowupRequest(input: {
  request_id: string;
  amount_charged: number;
  amount_received: number;
  payment_mode: string;
  doc_id: string;
  confirmed_by?: string;
}): Promise<{ success: boolean; error: string | null; visit_id?: string; token_number?: string; delivery_id?: string; balance?: number }> {
  const { data, error } = await supabase.rpc("confirm_online_followup_request_atomic", {
    p_request_id: input.request_id,
    p_amount_charged: input.amount_charged,
    p_amount_received: input.amount_received,
    p_payment_mode: input.payment_mode,
    p_doc_id: input.doc_id,
    p_confirmed_by: input.confirmed_by ?? null,
  });
  if (error) return { success: false, error: error.message };
  return { success: true, error: null, visit_id: data?.visit_id, token_number: data?.token_number, delivery_id: data?.delivery_id, balance: data?.balance };
}

// Family courier combine (Part B) — given a patient and the resolved
// address text they're shipping to, finds a linked family member's still-
// open (non-Delivered) delivery at the same address, so staff can offer
// "combine with [Name]'s order?" instead of creating a separate parcel.
// Address matching is a plain trimmed/case-insensitive string compare —
// deliberately simple, no geocoding — this is a packing hint, not a hard
// guarantee.
export async function findCombinableFamilyDelivery(
  patientId: string,
  addressText: string,
): Promise<{ delivery_id: string; patient_name: string } | null> {
  const normalized = addressText.trim().toLowerCase();
  if (!normalized) return null;
  const family = await fetchFamilyMembers(patientId);
  if (family.length === 0) return null;
  const { data, error } = await supabase
    .from("deliveries")
    .select("id, address, patient_name, status")
    .in("patient_id", family.map((f) => f.id))
    .neq("status", "Delivered");
  if (error) {
    console.error("findCombinableFamilyDelivery failed:", error.message);
    return null;
  }
  const match = (data ?? []).find((d: any) => (d.address ?? "").trim().toLowerCase() === normalized);
  return match ? { delivery_id: match.id, patient_name: match.patient_name } : null;
}

// ---------- Schema version lock (#15, 17 Sep 2026) ----------
// The latest migration THIS deployed app code depends on. Bump this in
// the same change that adds a new supabase/sql-manual/00XX_*.sql file
// (and make sure that file ends with an insert into schema_migrations,
// same convention as 0053_schema_version_lock.sql) — the Owner Health
// page compares this against what's actually been applied live and warns
// loudly if they don't match, instead of the gap staying invisible until
// someone happens to check by hand (the exact way 0043 and 0045 were
// found unapplied earlier this session).
export const EXPECTED_SCHEMA_VERSION = "0113_payment_mode_any_code";

export interface SchemaMigrationRow {
  filename: string;
  applied_at: string;
  notes: string | null;
}

export async function fetchSchemaMigrations(): Promise<SchemaMigrationRow[]> {
  const { data, error } = await supabase.from("schema_migrations").select("*").order("filename", { ascending: true });
  if (error) throw dataLoadError(error);
  return (data ?? []) as SchemaMigrationRow[];
}

export interface SchemaVersionStatus {
  upToDate: boolean;
  expected: string;
  latestApplied: string | null;
  totalApplied: number;
}

export async function fetchSchemaVersionStatus(): Promise<SchemaVersionStatus> {
  const rows = await fetchSchemaMigrations();
  const applied = new Set(rows.map((r) => r.filename));
  const latestApplied = rows.length > 0 ? rows[rows.length - 1].filename : null;
  return {
    upToDate: applied.has(EXPECTED_SCHEMA_VERSION),
    expected: EXPECTED_SCHEMA_VERSION,
    latestApplied,
    totalApplied: rows.length,
  };
}

export async function runHealthChecks() {
  const results: { label: string; ok: boolean; detail: string }[] = [];

  try {
    const { error } = await supabase.from("settings").select("id").limit(1);
    results.push({ label: "Supabase connectivity", ok: !error, detail: error ? error.message : "Connected" });
  } catch (e: any) {
    results.push({ label: "Supabase connectivity", ok: false, detail: String(e?.message ?? e) });
  }

  const tables = ["patients", "visits", "prescriptions", "payments", "users", "inventory"];
  for (const t of tables) {
    try {
      const { count, error } = await supabase.from(t).select("*", { count: "exact", head: true });
      results.push({
        label: `Table: ${t}`,
        ok: !error,
        detail: error ? error.message : `${count ?? 0} rows`,
      });
    } catch (e: any) {
      results.push({ label: `Table: ${t}`, ok: false, detail: String(e?.message ?? e) });
    }
  }

  return results;
}

// ---------- Settings ----------
// Phase 1 #9: settings is a small, bounded config table (roughly 50 fixed
// keys total across the whole app -- case_dr_levels, incentive_splits,
// backup_doctor_config, appointment_slot_config, recp_perm:<role>:<screen>
// for each role/screen combo, etc). Unlike the transactional tables
// elsewhere (leads/patients/visits), it does NOT grow per-patient or
// per-visit, so there's no realistic path to it ever approaching 1000
// rows. The old .limit(1000) was already ~20x headroom over any real
// count -- removed rather than bumped further, since an arbitrary cap on
// a table that structurally can't grow large serves no purpose.
export async function fetchSettings() {
  const { data } = await supabase.from("settings").select("*");
  return data ?? [];
}

// "Purani Tareekh Se Entry" — Owner-gated backfill mode (Owner → Control
// Centre). Register.tsx checks this before showing the Auto/Manual date
// toggle at all, so it stays invisible to staff during normal daily use.
export async function fetchManualDateEntryEnabled(): Promise<boolean> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "manual_date_entry_enabled").maybeSingle();
  if (error) throw dataLoadError(error);
  return data?.value === "true";
}

/** Manual incentive split: { [userId]: percentageWeight }. Stored as one JSON blob in settings. */
export async function fetchIncentiveSplits(): Promise<Record<string, number>> {
  // A real read failure here used to log-and-return {} — indistinguishable
  // from "Owner never configured a split" — which silently zeroes out
  // every staff member's incentive share on a transient DB hiccup. Throw
  // instead, matching every other read in this file; {} is still the
  // right answer, just only when the row genuinely doesn't exist.
  const { data, error } = await supabase.from("settings").select("value").eq("key", "incentive_splits").maybeSingle();
  if (error) throw dataLoadError(error);
  if (!data?.value) return {};
  try {
    return JSON.parse(data.value);
  } catch {
    return {};
  }
}

export async function saveIncentiveSplits(splits: Record<string, number>) {
  await upsertSetting("incentive_splits", JSON.stringify(splits));
}

export interface IncentiveConfig { baseline: number; poolPercent: number }
const DEFAULT_INCENTIVE_CONFIG: IncentiveConfig = { baseline: 100000, poolPercent: 4 };

// Was hardcoded (baseline=100000, pool=4%) directly in owner.incentives.tsx
// — Owner couldn't change either without a code redeploy. Defaults here
// match those exact old hardcoded values, so nothing changes for anyone
// until the Owner actually edits it.
export async function fetchIncentiveConfig(): Promise<IncentiveConfig> {
  // Same reasoning as fetchIncentiveSplits — a real error must not look
  // identical to "Owner hasn't configured this yet."
  const { data, error } = await supabase.from("settings").select("value").eq("key", "incentive_config").maybeSingle();
  if (error) throw dataLoadError(error);
  if (!data?.value) return DEFAULT_INCENTIVE_CONFIG;
  try {
    const parsed = JSON.parse(data.value);
    return {
      baseline: Number(parsed.baseline) || DEFAULT_INCENTIVE_CONFIG.baseline,
      poolPercent: Number(parsed.poolPercent) || DEFAULT_INCENTIVE_CONFIG.poolPercent,
    };
  } catch {
    return DEFAULT_INCENTIVE_CONFIG;
  }
}

export async function saveIncentiveConfig(cfg: IncentiveConfig) {
  await upsertSetting("incentive_config", JSON.stringify(cfg));
}

// Atomic single-statement upsert (migration 0018 adds the UNIQUE constraint
// on settings.key that makes onConflict work). Previously this was a
// check-then-write: two concurrent calls for the SAME key (Owner saving
// Control Centre from two tabs) could both see "no existing row" and both
// INSERT, leaving two rows with the same key -- after which every
// .maybeSingle() reader in this file (fetchIncentiveSplits,
// fetchCaseDrLevels, ...) would start throwing outright.
//
// If 0018 hasn't been run yet, Postgres answers 42P10 ("no unique or
// exclusion constraint matching the ON CONFLICT specification") and we fall
// back to the old two-step path, same not-hard-fail pattern used for the
// atomic RPCs elsewhere -- saving settings must never break just because a
// migration is pending.
export async function upsertSetting(key: string, value: string) {
  const { error } = await supabase.from("settings").upsert({ key, value }, { onConflict: "key" });
  if (!error) return;

  const noConstraint = error.code === "42P10" || /no unique or exclusion constraint/i.test(error.message ?? "");
  if (!noConstraint) throw error;
  logDegradedModeAlert("settings_key_unique", { key });

  const { data, error: selErr } = await supabase.from("settings").select("id").eq("key", key).maybeSingle();
  if (selErr) console.error(`upsertSetting(${key}) existence check failed:`, selErr.message);
  const { error: writeErr } = data?.id
    ? await supabase.from("settings").update({ value }).eq("id", data.id)
    : await supabase.from("settings").insert({ key, value });
  if (writeErr) throw writeErr;
}

// Removes a setting row, so the default (or the role's switch) applies
// again. Settings writes are owner-only (RLS).
export async function deleteSetting(key: string) {
  const { error } = await supabase.from("settings").delete().eq("key", key);
  if (error) throw error;
}

// ---------- Fee Master (TASK 4) ----------
// Consultation fees live in the settings table so the Owner can change them
// without a deploy, but they ALWAYS have a hard-coded default so the Payment
// screen can prefill even if settings hasn't been touched yet / fails to load.
// REGISTRATION (16 Sep 2026) — the real walk-in flow is two SEPARATE
// payments: ₹1000 registration collected up front, then the ₹2500 "New
// case" consultation fee collected separately once the patient actually
// arrives and is seen (or more, if they take a multi-month medicine
// package -- decided and paid then, not at registration). The inline
// payment step on the registration form was defaulting to the full NEW
// fee (₹3500), silently collecting the consultation fee before any
// consultation happened. ONLINE stays a single upfront bundle (registration
// + consultation + courier) since that's genuinely paid all at once.
export type FeeMaster = { REGISTRATION: number; NEW: number; FOLLOWUP: number; ONLINE: number };

// NEW = the consultation fee only. Registration already takes ₹1,000 on its
// own (see register.tsx, 16 Sep 2026: "₹1000 registration here, then the
// ₹2500 consultation fee"), so ₹1,000 + ₹2,500 = ₹3,500 for the first visit.
// It was ₹3,500 here, so every new walk-in was charged ₹4,500 (QA PAY-021).
export const DEFAULT_FEE_MASTER: FeeMaster = { REGISTRATION: 1000, NEW: 2500, FOLLOWUP: 2500, ONLINE: 3700 };

export const FEE_LABELS: Record<keyof FeeMaster, string> = {
  REGISTRATION: "Registration (walk-in, upfront)",
  NEW: "New case: pehle mahine ki consultation (₹1,000 registration alag)",
  FOLLOWUP: "Follow-up",
  ONLINE: "Online case (full bundle)",
};

export async function fetchFeeMaster(): Promise<FeeMaster> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "fee_master").maybeSingle();
  // Deliberately does NOT throw here (unlike every other settings read in
  // this file) — the whole point of always having a hardcoded default is
  // that registration must never be blocked by a settings read failure.
  // But silently falling back used to leave zero trace that Reception is
  // about to charge the hardcoded default instead of whatever the Owner
  // actually configured — raise a real alert so it's visible on Health
  // instead of just a console line nobody in the clinic sees.
  if (error) {
    supabase.from("system_alerts").insert({
      type: "SETTINGS_READ_FAILED",
      message: `fee_master settings read fail hui — Registration/Payment screens abhi hardcoded default fees use kar rahe hain, Owner-configured fees nahi.`,
      context: { key: "fee_master", error: error.message },
    }).then(({ error: alertErr }) => {
      if (alertErr) console.error("fee_master failure alert insert failed:", alertErr.message);
    });
  }
  if (!data?.value) return { ...DEFAULT_FEE_MASTER };
  try {
    const parsed = JSON.parse(data.value) as Partial<FeeMaster>;
    // Merge over defaults so a partially-saved blob can never yield ₹0/NaN.
    return {
      REGISTRATION: Number(parsed.REGISTRATION) > 0 ? Number(parsed.REGISTRATION) : DEFAULT_FEE_MASTER.REGISTRATION,
      NEW: Number(parsed.NEW) > 0 ? Number(parsed.NEW) : DEFAULT_FEE_MASTER.NEW,
      FOLLOWUP: Number(parsed.FOLLOWUP) > 0 ? Number(parsed.FOLLOWUP) : DEFAULT_FEE_MASTER.FOLLOWUP,
      ONLINE: Number(parsed.ONLINE) > 0 ? Number(parsed.ONLINE) : DEFAULT_FEE_MASTER.ONLINE,
    };
  } catch {
    return { ...DEFAULT_FEE_MASTER };
  }
}

export async function saveFeeMaster(fees: FeeMaster) {
  await upsertSetting("fee_master", JSON.stringify(fees));
}

/**
 * Which fee bucket a visit falls into.
 * ONLINE wins over everything (it's a different service, priced separately),
 * otherwise the patient's very first visit is a new case and the rest are
 * follow-ups. lifetime_visits is set to 1 at registration and bumped on each
 * check-in, so <= 1 means "this is their first".
 */
export function feeKindForVisit(visit: { visit_type?: string | null; patient?: { lifetime_visits?: number | null } | null }): keyof FeeMaster {
  // FIXED 06 Aug: was checking for "ONLINE", but visits.visit_type can
  // only ever be OPD/FOLLOWUP/VIDEO/DELIVERY (visits_visit_type_check) —
  // it was never actually "ONLINE" in the DB, so this always fell through
  // to NEW/FOLLOWUP and every video consultation got billed the wrong fee.
  // "ONLINE" stays the FeeMaster/FeeRuleAppliesTo key name (that's just
  // this app's own naming for the fee bucket) — only the DB-value check changes.
  if ((visit.visit_type ?? "").toUpperCase() === "VIDEO") return "ONLINE";
  return Number(visit.patient?.lifetime_visits ?? 1) <= 1 ? "NEW" : "FOLLOWUP";
}

// ---------- Extra Fee Rules (owner-managed, add/remove) ----------
// Request (03 Aug 2026): Fee Master above only has 3 fixed amounts, no way
// to see/edit the re-case surcharge (it was a hidden hard-coded constant)
// or add a genuinely new rule. This is the dynamic list that fixes both --
// stored as a JSON array in settings (same pattern as incentive_splits
// below: an open list, not a fixed-shape object), each rule has a
// dropdown "applies to" (which of the 3 base fee kinds it stacks on top
// of, or ALL) instead of free-text, so the Payment screen can still apply
// it automatically instead of it being a label with no behaviour behind
// it. Amount can be negative -- a discount rule, not just a surcharge.
export type FeeRuleAppliesTo = "NEW" | "FOLLOWUP" | "ONLINE" | "ALL";

export interface FeeRule {
  id: string;
  // "RECASE" is special: it only actually applies when
  // needsRecaseSurcharge() (the 1-year-gap check) is also true, in
  // addition to matching appliesTo -- see the filter in pay.$id.tsx.
  // "CUSTOM" rules apply purely based on appliesTo, no extra condition.
  key: "RECASE" | "CUSTOM";
  label: string;
  amount: number;
  appliesTo: FeeRuleAppliesTo;
}

// Seeded on first load (nothing saved yet) so the re-case surcharge that
// already existed as a hard-coded constant (RECASE_SURCHARGE, still
// defined below as the historical value this seed matches) shows up
// pre-populated here instead of the list just starting empty and
// silently losing it.
export const DEFAULT_FEE_RULES: FeeRule[] = [
  { id: "recase-default", key: "RECASE", label: "Re-case Surcharge (1 saal se follow-up nahi)", amount: 1000, appliesTo: "FOLLOWUP" },
];

export async function fetchFeeRules(): Promise<FeeRule[]> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "fee_rules").maybeSingle();
  if (error) console.error("fetchFeeRules failed:", error.message);
  if (!data?.value) return [...DEFAULT_FEE_RULES];
  try {
    const parsed = JSON.parse(data.value);
    if (!Array.isArray(parsed)) return [...DEFAULT_FEE_RULES];
    return parsed;
  } catch {
    return [...DEFAULT_FEE_RULES];
  }
}

export async function saveFeeRules(rules: FeeRule[]) {
  await upsertSetting("fee_rules", JSON.stringify(rules));
}

/** Sum of every extra rule that's actually active for this visit right now. */
export function activeFeeRulesTotal(
  rules: FeeRule[],
  feeKind: keyof FeeMaster,
  recaseApplies: boolean,
): { total: number; applied: FeeRule[] } {
  const applied = rules.filter((r) => {
    if (r.appliesTo !== "ALL" && r.appliesTo !== feeKind) return false;
    if (r.key === "RECASE" && !recaseApplies) return false;
    return true;
  });
  return { total: applied.reduce((sum, r) => sum + (Number(r.amount) || 0), 0), applied };
}

// ---------- Next Visit Options (Rx improvements item F, 03 Aug 2026) ----------
// Was 3 hardcoded quick-buttons (30/60/90 days) baked into the Rx screen.
// Same open-list-in-settings pattern as fee_rules above -- Owner can
// add/remove/reorder without a redeploy. Always has a hard-coded default
// so the Rx screen still works even if settings hasn't been touched.
export interface NextVisitOption {
  id: string;
  label: string;
  days: number;
}

export const DEFAULT_NEXT_VISIT_OPTIONS: NextVisitOption[] = [
  { id: "nv-1w", label: "1 Week", days: 7 },
  { id: "nv-2w", label: "2 Weeks", days: 14 },
  { id: "nv-1m", label: "1 Month", days: 30 },
  { id: "nv-6w", label: "6 Weeks", days: 45 },
  { id: "nv-2m", label: "2 Months", days: 60 },
  { id: "nv-3m", label: "3 Months", days: 90 },
  { id: "nv-6m", label: "6 Months", days: 180 },
];

export async function fetchNextVisitOptions(): Promise<NextVisitOption[]> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "next_visit_options").maybeSingle();
  if (error) console.error("fetchNextVisitOptions failed:", error.message);
  if (!data?.value) return [...DEFAULT_NEXT_VISIT_OPTIONS];
  try {
    const parsed = JSON.parse(data.value);
    if (!Array.isArray(parsed) || parsed.length === 0) return [...DEFAULT_NEXT_VISIT_OPTIONS];
    return parsed;
  } catch {
    return [...DEFAULT_NEXT_VISIT_OPTIONS];
  }
}

export async function saveNextVisitOptions(options: NextVisitOption[]) {
  await upsertSetting("next_visit_options", JSON.stringify(options));
}

// ---------- Payment Quick Fill amounts (25 Sep 2026) ----------
// Was a hardcoded [200, 300, 500, 700] baked into pay.$id.tsx — Dr. Yadav:
// "collect payment ki jagah quick fill add ya edit karne ka option banao."
// Same owner-editable-list-in-settings pattern as Next Visit Options above.
export interface QuickFillAmount {
  id: string;
  amount: number;
}

export const DEFAULT_QUICK_FILL_AMOUNTS: QuickFillAmount[] = [
  { id: "qf-200", amount: 200 },
  { id: "qf-300", amount: 300 },
  { id: "qf-500", amount: 500 },
  { id: "qf-700", amount: 700 },
];

export async function fetchQuickFillAmounts(): Promise<QuickFillAmount[]> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "payment_quick_fill_amounts").maybeSingle();
  if (error) console.error("fetchQuickFillAmounts failed:", error.message);
  if (!data?.value) return [...DEFAULT_QUICK_FILL_AMOUNTS];
  try {
    const parsed = JSON.parse(data.value);
    if (!Array.isArray(parsed) || parsed.length === 0) return [...DEFAULT_QUICK_FILL_AMOUNTS];
    return parsed;
  } catch {
    return [...DEFAULT_QUICK_FILL_AMOUNTS];
  }
}

export async function saveQuickFillAmounts(amounts: QuickFillAmount[]) {
  await upsertSetting("payment_quick_fill_amounts", JSON.stringify(amounts));
}

// ---------- SLX Instructions (Rx improvements item E, 03 Aug 2026) ----------
// The "lene ka tarika" (how-to-take) text for SLX/placebo globules --
// previously hardcoded into the PDF ("+ Placebo (SLX) globules as
// instructed") with no screen to change it. One plain-text settings key,
// same upsertSetting() plumbing as everywhere else.
export const DEFAULT_SLX_INSTRUCTIONS =
  "SLX subah-shaam khana khane ke 30 minute baad lein, asal dawai se alag time par.";

export async function fetchSlxInstructions(): Promise<string> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "slx_instructions").maybeSingle();
  if (error) console.error("fetchSlxInstructions failed:", error.message);
  return data?.value?.trim() ? data.value : DEFAULT_SLX_INSTRUCTIONS;
}

export async function saveSlxInstructions(text: string) {
  await upsertSetting("slx_instructions", text);
}

// ---------- Case-Taking Reference Performa (04 Aug 2026, Manual Part 4B) ----------
// Was a hardcoded array of 5 rubric/remedy pairs baked directly into
// doctor.case.reference.tsx -- Owner (a homeopath himself) had no way to
// add or correct entries without a code change. Same open-list-in-
// settings pattern as next_visit_options/fee_rules above.
export interface ReferenceRubric {
  id: string;
  rubric: string;
  remedies: string;
}

export const DEFAULT_REFERENCE_RUBRICS: ReferenceRubric[] = [
  { id: "rr-1", rubric: "Anxiety, health about", remedies: "Ars, Phos, Calc, Nit-ac" },
  { id: "rr-2", rubric: "Fear, dark", remedies: "Stram, Phos, Puls, Calc" },
  { id: "rr-3", rubric: "Irritability", remedies: "Nux-v, Cham, Bry, Staph" },
  { id: "rr-4", rubric: "Weeping, consolation agg", remedies: "Nat-m, Sil, Ign" },
  { id: "rr-5", rubric: "Chilly patient", remedies: "Sil, Calc, Ars, Nux-v" },
];

export async function fetchReferenceRubrics(): Promise<ReferenceRubric[]> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "reference_rubrics").maybeSingle();
  if (error) console.error("fetchReferenceRubrics failed:", error.message);
  if (!data?.value) return [...DEFAULT_REFERENCE_RUBRICS];
  try {
    const parsed = JSON.parse(data.value);
    if (!Array.isArray(parsed) || parsed.length === 0) return [...DEFAULT_REFERENCE_RUBRICS];
    return parsed;
  } catch {
    return [...DEFAULT_REFERENCE_RUBRICS];
  }
}

export async function saveReferenceRubrics(rubrics: ReferenceRubric[]) {
  await upsertSetting("reference_rubrics", JSON.stringify(rubrics));
}


// Phase 3 decision: "Re-case-taking = ₹1000 extra, only if the patient
// hasn't had a single follow-up in the last 1 year."
//
// Deliberately NOT using patient.last_visit_date for the gap check: by the
// time a visit reaches the Payment screen, submitPrescription() has already
// stamped last_visit_date = today() for THIS SAME visit (see above), so the
// gap would always read as zero. What we actually need is the date of the
// visit BEFORE this one, which means asking the visits table directly.
export const RECASE_SURCHARGE = 1000;
const RECASE_GAP_DAYS = 365;

export async function fetchPreviousVisitDate(patientId: string, excludeVisitId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("visits")
    .select("visit_date")
    .eq("patient_id", patientId)
    .neq("id", excludeVisitId)
    .order("visit_date", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("fetchPreviousVisitDate failed:", error.message);
    return null;
  }
  return data?.visit_date ?? null;
}

/**
 * lifetimeVisits <= 1 means there's no prior visit at all — that's a NEW
 * case, not a "re"-case, so no surcharge regardless of dates. A missing
 * previousVisitDate (data gap) also means "don't guess" — no surcharge.
 */
export function needsRecaseSurcharge(lifetimeVisits: number | null | undefined, previousVisitDate: string | null): boolean {
  if (Number(lifetimeVisits ?? 0) <= 1) return false;
  if (!previousVisitDate) return false;
  const daysSince = (Date.now() - new Date(previousVisitDate).getTime()) / 86_400_000;
  return daysSince > RECASE_GAP_DAYS;
}


// ---------- Bulk Import (Leads / Patients / Visit-Revenue History) ----------
// Design principles (matching the safety rules this project runs on):
//  - Dry-run preview ALWAYS before writing anything (valid/duplicate/invalid counts)
//  - Every inserted row tagged with an imported_batch ID so a bad import can
//    be undone in one tap without touching anything that was already there
//  - Dedup by normalized mobile number throughout
//  - Batched writes (200 rows/request) so large files don't time out

export function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field); field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      rows.push(row); row = [];
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

export function normalizeMobile(raw: string | number | null | undefined): string {
  const digits = String(raw ?? "").replace(/\D/g, "");
  return digits.length > 10 ? digits.slice(-10) : digits;
}

// Comma/parens break PostgREST's .or() filter syntax outright. % and _
// are ILIKE wildcards — a literal one in the search box (e.g. "50%" or
// "type_A") would silently widen the match instead of erroring, giving
// confusingly broad results rather than the expected ones.
export function sanitizeOrFilterTerm(term: string): string {
  return term.trim().replace(/[,()%_\\]/g, " ").replace(/\s+/g, " ").trim();
}

// Lighter version for a single .ilike() call (no .or(), so comma/parens
// aren't structurally dangerous there — only the wildcard chars are).
export function sanitizeIlikeTerm(term: string): string {
  return term.replace(/[%_\\]/g, " ").trim();
}

export function newImportBatchId(): string {
  return `IMPORT_${Date.now()}`;
}

export async function recordImportBatch(entry: { batchId: string; type: string; count: number }) {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "import_batches").maybeSingle();
  // Used to log-and-continue on a real read failure, defaulting `list` to
  // [] the same as a genuinely-empty first-ever batch — the write below
  // then overwrote the ENTIRE import_batches history with just this one
  // new entry, silently erasing every prior batch's Undo button. A real
  // import already succeeded by the time this runs, so this now throws
  // instead — the caller shows a distinct warning rather than folding it
  // into "import failed" (see owner.import.tsx).
  if (error) throw dataLoadError(error);
  let list: any[] = [];
  try { list = data?.value ? JSON.parse(data.value) : []; } catch { list = []; }
  list.unshift({ ...entry, date: new Date().toISOString() });
  await upsertSetting("import_batches", JSON.stringify(list.slice(0, 30)));
}

export async function fetchImportBatches(): Promise<
  { batchId: string; type: string; count: number; date: string }[]
> {
  // Was log-and-return-[] on a real read failure — indistinguishable from
  // "no imports yet." rollbackImportBatch() below calls this to rewrite
  // import_batches after a successful delete; an empty [] from a hiccup
  // here would have silently wiped every OTHER past import's Undo button
  // (the exact SF-13 bug recordImportBatch's own comment describes —
  // that one was fixed, this one, which feeds the same footgun, wasn't).
  const { data, error } = await supabase.from("settings").select("value").eq("key", "import_batches").maybeSingle();
  if (error) throw dataLoadError(error);
  try { return data?.value ? JSON.parse(data.value) : []; } catch { return []; }
}

// Deletes every row tagged with this batch across all four tables — children
// (payments, visits) before parents (patients) so FK constraints never block it.
//
// Used to never check each delete's error — a failed delete on any table
// (RLS, network, an FK block from something outside this list) silently
// continued to the next table, then unconditionally removed the batch
// from import_batches anyway, reporting a plain "rollback complete"
// success with per-table counts that could just be wrong/zero. The Owner
// had no way to know it partially failed, and once the batch entry was
// gone, no Undo button was left to retry. Now: the first table that
// actually fails to delete stops the loop and throws, and the batch stays
// in import_batches (so Undo can be tried again) unless every table's
// delete genuinely succeeded.
export async function rollbackImportBatch(batchId: string) {
  const results: Record<string, number> = {};
  for (const table of ["payments", "visits", "leads", "patients"] as const) {
    const { data, error } = await supabase.from(table).delete().eq("imported_batch", batchId).select("id");
    if (error) {
      throw new Error(
        `${table} se delete karte waqt error aaya (${error.message}) — is batch ka rollback poora nahi hua, "Undo" dobara try kar sakte ho.`,
      );
    }
    results[table] = data?.length ?? 0;
  }
  const batches = await fetchImportBatches();
  await upsertSetting("import_batches", JSON.stringify(batches.filter((b) => b.batchId !== batchId)));
  return results;
}

// ----- Leads -----
export interface ImportLeadRow { name: string; mobile: string; source?: string; note?: string }

// Phase 1 #12 — manual single-lead entry. "Bulk Import" already exists for
// CSV files, but there was no way to add ONE lead by hand (e.g. a walk-in
// enquiry, or a call that doesn't fit the JustDial/import path). Reuses
// the exact same normalization + dedup rules as bulk import so a manually
// typed lead can't create a duplicate against either an existing lead or
// an already-registered patient.
//
// FIXED 05 Aug: was writing lead_source="Manual" and status="Cold" — neither
// value is in the live CHECK constraints (leads_lead_source_check,
// leads_status_check), so this insert has been failing on every single
// call. Now writes the DB's real vocabulary, and also carries the "top
// level" criteria fields per source (see LEAD_SOURCE_CRITERIA): disease
// interest, who referred them (required for REFERRAL), who it's assigned
// to, and which branch it belongs to.
export async function createLead(input: {
  name: string;
  mobile: string;
  source?: string; // built-in LeadSource OR any Owner-added lead_sources.code (migration 0033)
  note?: string;
  diseaseInterest?: string;
  referredByPatientId?: string;
  assignedTo?: string;
  branch?: string;
}): Promise<{ success: boolean; error: string | null }> {
  const name = input.name.trim();
  const mobile = normalizeMobile(input.mobile);
  const source = input.source ?? "OTHER";
  if (!name) return { success: false, error: "Naam zaroori hai" };
  if (mobile.length !== 10) return { success: false, error: "10-digit mobile zaroori hai" };
  if (source === "REFERRAL" && !input.referredByPatientId) {
    return { success: false, error: "Referral ke liye 'Referred By' patient select karna zaroori hai" };
  }

  const [existingLeads, existingPatients] = await Promise.all([
    findExistingMobiles("leads", [mobile]),
    findExistingMobiles("patients", [mobile]),
  ]);
  if (existingLeads.has(mobile)) return { success: false, error: "Yeh mobile already lead list mein hai" };
  if (existingPatients.has(mobile)) return { success: false, error: "Yeh mobile already registered patient hai" };

  const { error } = await supabase.from("leads").insert({
    name,
    mobile,
    lead_source: source,
    status: "NEW",
    lead_quality: source === "JUSTDIAL" ? "HOT" : "WARM",
    notes: input.note?.trim() || null,
    disease_interest: input.diseaseInterest?.trim() || null,
    referred_by_patient_id: input.referredByPatientId || null,
    assigned_to: input.assignedTo || null,
    branch: input.branch || undefined, // omit → DB default (BAJAJ_NAGAR)
    // auto_touch_count: 1 — found live 15 Oct 2026 while Dr. Yadav was
    // testing: this manual path (Add Lead button / Call Desk's Inquiry
    // tile) was the one lead-creation route NOT updated when the 5-touch
    // sequence (migration 0086) was wired into the 4 automated webhooks —
    // a lead added here never entered the sequence at all. LEAD_WELCOME
    // itself isn't sent from here (no AiSensy call in this function, this
    // is a plain insert) but the clock should still start now, same as
    // every other creation path, not later from whenever someone notices.
    auto_touch_count: 1,
  });
  if (error) return { success: false, error: error.message };
  return { success: true, error: null };
}

// Checks which of the given mobile numbers already exist in a table, in
// chunks (avoids PostgREST's request-size limits with very long lists).
// This scales correctly to any existing table size — a plain
// .select("mobile") with no filter would get silently capped at ~1000
// rows by Supabase's default, which meant duplicate-checking against a
// patients/leads table bigger than that would miss everything beyond
// row 1000. Critical once real volume (tens of thousands of leads/
// patients) is being imported.
async function findExistingMobiles(table: "patients" | "leads", mobiles: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  const CHUNK = 300;
  const uniqueMobiles = Array.from(new Set(mobiles.filter((m) => m.length === 10)));
  for (let i = 0; i < uniqueMobiles.length; i += CHUNK) {
    const chunk = uniqueMobiles.slice(i, i + CHUNK);
    const { data } = await supabase.from(table).select("mobile").in("mobile", chunk);
    (data ?? []).forEach((r: any) => found.add(normalizeMobile(r.mobile)));
  }
  return found;
}

// Same chunking as findExistingMobiles, but keeps each existing patient's
// card key too (25 Sep 2026, master-sheet reconciliation) — a shared
// mobile alone isn't proof of a duplicate patient (households commonly
// share one phone across parents/kids), so previewPatientsImport needs to
// know WHICH card(s) already own a mobile, not just whether it's taken.
async function findExistingPatientsByMobile(mobiles: string[]): Promise<
  Map<string, { id: string; name: string; cardKey: string }[]>
> {
  const result = new Map<string, { id: string; name: string; cardKey: string }[]>();
  const CHUNK = 300;
  const uniqueMobiles = Array.from(new Set(mobiles.filter((m) => m.length === 10)));
  for (let i = 0; i < uniqueMobiles.length; i += CHUNK) {
    const chunk = uniqueMobiles.slice(i, i + CHUNK);
    const { data } = await supabase.from("patients").select("id, name, mobile, card_series, card_register, card_number").in("mobile", chunk);
    (data ?? []).forEach((r: any) => {
      const mobile = normalizeMobile(r.mobile);
      const cardKey = r.card_series && r.card_register && r.card_number ? `${r.card_series}-${r.card_register}-${r.card_number}` : "";
      const list = result.get(mobile) ?? [];
      list.push({ id: r.id, name: r.name ?? "", cardKey });
      result.set(mobile, list);
    });
  }
  return result;
}

export async function previewLeadsImport(rows: ImportLeadRow[]) {
  const candidateMobiles = rows.map((r) => normalizeMobile(r.mobile));
  const [existingLeads, existingPatients] = await Promise.all([
    findExistingMobiles("leads", candidateMobiles),
    findExistingMobiles("patients", candidateMobiles),
  ]);
  const known = new Set([...existingLeads, ...existingPatients]);
  const seen = new Set<string>();
  const valid: ImportLeadRow[] = [];
  let duplicates = 0, invalid = 0;
  const invalidSamples: string[] = [];
  for (const r of rows) {
    const mobile = normalizeMobile(r.mobile);
    if (!r.name.trim() || mobile.length !== 10) {
      invalid++;
      if (invalidSamples.length < 5) invalidSamples.push(`${r.name || "(no name)"} — ${r.mobile || "(no mobile)"}`);
      continue;
    }
    if (known.has(mobile) || seen.has(mobile)) { duplicates++; continue; }
    seen.add(mobile);
    valid.push({ ...r, mobile });
  }
  return { valid, duplicates, invalid, invalidSamples, total: rows.length };
}

export async function commitLeadsImport(
  rows: ImportLeadRow[],
  batchId: string,
  onProgress?: (done: number, total: number) => void,
) {
  const BATCH = 500; // bumped for 30k+ scale imports — fewer round trips
  let imported = 0;
  try {
    for (let i = 0; i < rows.length; i += BATCH) {
      const chunk = rows.slice(i, i + BATCH).map((r) => {
        const source = normalizeLeadSource(r.source);
        return {
          name: r.name.trim(),
          mobile: r.mobile,
          lead_source: source, // FIXED 05 Aug: free-text/"Bulk Import" isn't in leads_lead_source_check — must be normalized
          status: "NEW",
          lead_quality: source === "JUSTDIAL" ? "HOT" : "WARM",
          notes: r.note?.trim() || null,
          imported_batch: batchId,
        };
      });
      const { error } = await supabase.from("leads").insert(chunk);
      if (error) throw error;
      imported += chunk.length;
      onProgress?.(imported, rows.length);
    }
  } catch (e: any) {
    // At scale (thousands of rows), a failure partway through has
    // already committed everything before it — the error must say so,
    // instead of implying the whole import did nothing.
    throw new Error(`${imported} of ${rows.length} leads import ho chuke the jab error aaya: ${e?.message ?? e}`);
  }
  return imported;
}

// Parses a physical card number into series/register/number. Started as
// "B-01-01" (10 Aug 2026), then grew to handle every real variant found
// across the various sheets Dr. Yadav has sent since — see the dated
// notes below. Deliberately token-based (split on "-"/space, then
// classify what's left) rather than one giant regex, since the sheets
// mix several genuinely different conventions and a single regex kept
// silently rejecting whichever one it wasn't written for.
//
// Twin-card suffix (25 Sep 2026, master-sheet reconciliation) — Dr.
// Yadav: "human error tha jab case le rahe the, baad me A/B karke alag
// kiya tha" — two family members were mistakenly given ONE physical card
// slot, later disambiguated with a trailing letter: "B-01-07A"/
// "B-01-07B", "B-01-06(B)", or (found in a later sheet) space-separated
// as its own token, "B 30-33 B". The suffix letter folds onto the end of
// `number` (e.g. "07A") — preserves the physical distinction without a
// schema change.
//
// Register glued to series, no separator (25 Sep 2026, "master LIST
// 1T-a99" sheet) — that sheet writes most A-series cards as "A48-12"
// instead of "A-48-12" (letters immediately followed by the register
// digits, one dash before the number only). Detected by the first token
// being letters-then-digits with nothing else.
//
// Standalone series, no register at all (25 Sep 2026, same sheet,
// confirmed with Dr. Yadav) — an older numbering scheme predating the
// current one: "1T-1", "3T-37", "5T-61" are complete series names on
// their own (like "B" or "AA" elsewhere), immediately followed by a
// plain number — there is no register segment to find. Falls out as the
// case where the first token is NOT letters-then-digits (so the "glued
// register" reading above doesn't apply) but is still a short
// alphanumeric token.
export function parseCardNumber(raw: string | undefined): { series: string; register: string; number: string } | null {
  let s = (raw ?? "").trim().toUpperCase();
  if (!s) return null;

  // A trailing bracketed annotation that ISN'T a single letter — e.g.
  // "A82-70 (YHC 759)", a stray note referencing the internal
  // patient_code, not part of the physical card at all — is stripped
  // from the whole string up front (it can span more than one space-
  // separated token, e.g. "(YHC" + "759)"). A single-letter bracket
  // ("(B)", "{A}") is left in place; that's the real twin-card suffix,
  // handled below.
  const annotation = s.match(/\s*[(\{]([^)}]*)[)\}]\s*$/);
  if (annotation && !/^[A-Z]$/.test(annotation[1].trim())) {
    s = s.slice(0, s.length - annotation[0].length);
  }

  let parts = s.split(/[-\s]+/).filter(Boolean);
  if (parts.length < 2) return null;

  // Trailing twin-card suffix, as its own separate token ("B 30-33 B") —
  // only when there's still a register+number (or series+number) left
  // underneath once it's removed. Bare, in parens, or in curly braces
  // (found across different sheets: "(B)", "{A}").
  let suffix = "";
  const lastRaw = parts[parts.length - 1].replace(/[(){}]/g, "");
  if (parts.length >= 3 && /^[A-Z]$/.test(lastRaw)) {
    suffix = lastRaw;
    parts = parts.slice(0, -1);
  } else {
    // Twin-card suffix glued onto the number itself, bare or bracketed
    // ("07A", "06(B)", "18{A}").
    const m = parts[parts.length - 1].match(/^(\d+)[({]?([A-Z])?[)}]?$/);
    if (m) {
      parts[parts.length - 1] = m[1];
      if (m[2]) suffix = m[2];
    }
  }

  // Zero-pad register/number to a MINIMUM of 2 digits (25 Sep 2026,
  // found before running a real import) — different sheets write the
  // same physical card differently ("B-1-6" here, "B-01-06" there,
  // matching real live DB rows). Without this, the exact-same card
  // would silently compare as two different card_key strings and the
  // dedup checks throughout this file (previewPatientsImport/
  // previewCardBackfill/previewNoMobilePatientsImport, all keyed on this
  // function's output) would treat an existing patient's card as brand
  // new — importing a genuine duplicate patient instead of catching it.
  // A number 100+ is left as-is; this only ever ADDS leading zeros, so
  // it can't collide two genuinely different numbers into one.
  const pad2 = (d: string) => (d.length < 2 ? d.padStart(2, "0") : d);

  if (parts.length === 3) {
    const [series, register, number] = parts;
    if (/^[A-Z]{1,3}$/.test(series) && /^\d+$/.test(register) && /^\d+$/.test(number)) {
      return { series, register: pad2(register), number: pad2(number) + suffix };
    }
    return null;
  }

  if (parts.length === 2) {
    const [first, number] = parts;
    if (!/^\d+$/.test(number)) return null;
    const glued = first.match(/^([A-Z]{1,2})(\d+)$/);
    if (glued) {
      return { series: glued[1], register: pad2(glued[2]), number: pad2(number) + suffix };
    }
    if (/^[A-Z0-9]{1,4}$/.test(first)) {
      return { series: first, register: "", number: pad2(number) + suffix };
    }
    return null;
  }

  return null;
}

// ----- Patients -----
export interface ImportPatientRow {
  name: string; mobile: string; age?: string; gender?: string; city?: string;
  primary_disease?: string; branch?: string;
  // Added 10 Aug 2026 to match Dr. Yadav's real master-sheet columns.
  address?: string; card_no?: string; referred_by?: string; email?: string;
  category?: string; patient_type?: string; patient_status?: string;
  foreign_patient_info?: string;
}

// Card-aware dedup (25 Sep 2026, master-sheet reconciliation pass) — was
// pure mobile-based: ANY row whose mobile already existed (in DB, or
// earlier in this same file) was silently skipped as a "duplicate," even
// when it was a genuinely different family member sharing one household
// phone with a different physical card. Found live: a master sheet with
// 5998 real patients had 5154 import correctly and ~840 silently vanish
// this way (Dr. Yadav: "Shubham" B-72-35, sharing a mobile with an
// already-imported "Indra Raj" B-60-19, never made it in at all).
//
// Card number is now checked GLOBALLY, not just within the matching
// mobile (25 Sep 2026, found on a careful recheck before Dr. Yadav sends
// more/older sheets) — the physical card is the real unique identity
// (Dr. Yadav's own standing rule), so a row whose card already exists
// ANYWHERE in the DB/this batch is a duplicate regardless of which
// mobile it's typed under this time.
//
// A SECOND check found on that same recheck, and just as important: this
// function only ever INSERTs (never updates — see commitPatientsImport).
// The ~130 patients whose card came out NULL before parseCardNumber's
// twin-card-suffix fix (above) already exist with a matching mobile but
// a blank card — re-running THIS tool against the same sheet would see
// their now-correctly-parsed card as "new" (it's not in existingCardKeys,
// because the DB row's card is still null) and INSERT a genuine duplicate
// patient instead of the intended Card Backfill UPDATE. So: a row whose
// mobile AND name already belongs to an existing patient with a BLANK
// card is treated as a duplicate here too, even if its own card is new —
// that patient needs Card Backfill, not a second row from this tool.
// Name-matched (not just mobile) so a genuinely different family member
// sharing that mobile — with their own real card — still gets inserted.
export async function previewPatientsImport(rows: ImportPatientRow[], defaultBranch: string) {
  const candidateMobiles = rows.map((r) => normalizeMobile(r.mobile));
  const [existingByMobile, existingCardKeys] = await Promise.all([
    findExistingPatientsByMobile(candidateMobiles),
    findExistingCardKeys(),
  ]);
  const seenCardKeys = new Set<string>();
  const seenMobilesNoCard = new Set<string>();
  const valid: (ImportPatientRow & { mobile: string; branch: string })[] = [];
  let duplicates = 0, invalid = 0;
  const invalidSamples: string[] = [];
  for (const r of rows) {
    const mobile = normalizeMobile(r.mobile);
    if (!r.name.trim() || mobile.length !== 10) {
      invalid++;
      if (invalidSamples.length < 5) invalidSamples.push(`${r.name || "(no name)"} — ${r.mobile || "(no mobile)"}`);
      continue;
    }
    const card = parseCardNumber(r.card_no);
    const cardKey = card ? `${card.series}-${card.register}-${card.number}` : "";
    const existingForMobile = existingByMobile.get(mobile) ?? [];
    // Name-matched, not just mobile-matched — two DIFFERENT family
    // members can share a mobile where one already exists with a blank
    // card; only skip THIS row as a backfill-candidate-in-disguise when
    // it's actually the same person (same name too), so a genuinely new
    // sibling with their own real card still gets inserted.
    const blankCardSamePerson = existingForMobile.some(
      (p) => !p.cardKey && p.name.trim().toLowerCase() === r.name.trim().toLowerCase(),
    );
    let isDuplicate: boolean;
    if (cardKey) {
      isDuplicate = existingCardKeys.has(cardKey) || seenCardKeys.has(cardKey) || blankCardSamePerson;
    } else {
      // No card to disambiguate + mobile already claimed by someone
      // (in DB, or earlier in this batch) → assume same person, the
      // safe default.
      isDuplicate = existingForMobile.length > 0 || seenMobilesNoCard.has(mobile);
    }
    if (isDuplicate) { duplicates++; continue; }
    if (cardKey) seenCardKeys.add(cardKey); else seenMobilesNoCard.add(mobile);
    const branch = (r.branch?.trim().toUpperCase().replace(/\s+/g, "_") || defaultBranch) as string;
    valid.push({ ...r, mobile, branch: branch === "BAJAJ_NAGAR" || branch === "JAGATPURA" ? branch : defaultBranch });
  }
  return { valid, duplicates, invalid, invalidSamples, total: rows.length };
}

export async function commitPatientsImport(
  rows: (ImportPatientRow & { mobile: string; branch: string })[],
  batchId: string,
  onProgress?: (done: number, total: number) => void,
) {
  // Reserve all codes for this batch up front from the atomic sequence
  // (audit P0-3 remainder) instead of guessing sequential numbers from a
  // single count() read, which could collide with a live registration
  // happening on the floor at the same time as an owner-run import.
  let codes: string[];
  const { data: reserved, error: seqErr } = await supabase.rpc("next_patient_codes", { p_count: rows.length });
  if (!seqErr && Array.isArray(reserved) && reserved.length === rows.length) {
    codes = reserved as string[];
  } else {
    const { count } = await supabase.from("patients").select("id", { count: "exact", head: true });
    let seq = 1000 + (count ?? 0) + 1;
    codes = rows.map(() => `YHC-${seq++}`);
  }

  const BATCH = 500; // bumped for 30k+ scale imports — fewer round trips
  let imported = 0;
  const failedRows: { name: string; mobile: string; reason: string }[] = [];

  const buildRow = (r: (typeof rows)[number], code: string) => {
    const card = parseCardNumber(r.card_no);
    return {
      patient_code: code,
      name: r.name.trim(),
      mobile: r.mobile,
      // Was `r.age ? Number(r.age) || null : null` — age "0" (a
      // newborn) is falsy in JS, so that silently dropped every
      // infant's age to null. parseInt + isNaN check treats "0" as a
      // real value while still rejecting blank/non-numeric cells.
      age: r.age?.trim() && !isNaN(parseInt(r.age, 10)) ? parseInt(r.age, 10) : null,
      gender: normalizeGender(r.gender),
      city: r.city?.trim() || null,
      address: r.address?.trim() || null,
      primary_disease: r.primary_disease?.trim() || null,
      card_series: card?.series ?? null,
      card_register: card?.register ?? null,
      card_number: card?.number ?? null,
      referred_by: r.referred_by?.trim() || null,
      email: r.email?.trim() || null,
      category: r.category?.trim() || null,
      patient_type: r.patient_type?.trim() || null,
      patient_status: normalizePatientStatus(r.patient_status),
      foreign_patient_info: r.foreign_patient_info?.trim() || null,
      wa_consent: false, // legacy records — no fresh consent captured, deliberately safe default
      branch: r.branch,
      lifetime_visits: 0,
      lifetime_revenue: 0,
      current_balance: 0,
      imported_batch: batchId,
    };
  };

  for (let i = 0; i < rows.length; i += BATCH) {
    const slice = rows.slice(i, i + BATCH);
    const chunk = slice.map((r, j) => buildRow(r, codes[i + j]));
    const { error } = await supabase.from("patients").insert(chunk);
    if (!error) {
      imported += chunk.length;
      onProgress?.(imported, rows.length);
      continue;
    }
    // A real 5000+ row master sheet is guaranteed to have SOME genuine
    // data-entry mistakes (duplicate card number, etc.) — one bad row used
    // to throw and abandon this entire 500-row chunk (and the rest of the
    // import), silently losing hundreds of otherwise-good rows behind it.
    // Found live 21 Sep 2026 on Dr. Yadav's real import. Now: on a chunk
    // failure, fall back to inserting that chunk one row at a time so a
    // single bad row only costs itself, not its neighbours.
    for (let j = 0; j < slice.length; j++) {
      const row = buildRow(slice[j], codes[i + j]);
      const { error: rowError } = await supabase.from("patients").insert(row);
      if (rowError) {
        failedRows.push({ name: slice[j].name, mobile: slice[j].mobile, reason: rowError.message });
      } else {
        imported++;
      }
      onProgress?.(imported, rows.length);
    }
  }

  if (failedRows.length > 0) {
    await logImportFailureAlert("Patients import", failedRows.map((r) => ({ name: r.name, mobile: r.mobile, reason: r.reason })));
  }
  return { imported, failed: failedRows };
}

// ----- Card number backfill (25 Sep 2026, master-sheet reconciliation) -----
// A separate, narrower repair pass for patients who already exist in the
// app but whose card_series/register/number are all NULL — found live: the
// old parseCardNumber (before the twin-card-suffix fix above) couldn't
// parse formats like "B-01-07A"/"B-01-06(B)" (two family members sharing
// one physical card slot), so those rows imported fine as patients but
// with no card recorded at all — permanently invisible to card-number
// search. commitPatientsImport only ever INSERTs; this is the UPDATE
// counterpart, run against the SAME master-sheet CSV, that fills in just
// the 3 card columns for an already-existing, still-blank-card patient.
// Deliberately never touches a patient who already has a card (a repeat
// run of this tool is always safe — nothing left to backfill twice).
export interface CardBackfillCandidate {
  patient_id: string;
  name: string;
  mobile: string;
  card_series: string;
  card_register: string;
  card_number: string;
}

export interface CardBackfillPreview {
  valid: CardBackfillCandidate[];
  alreadyHasCard: number;
  noMatch: number;
  invalid: number;
  ambiguous: number;
  // Found on a careful recheck (25 Sep 2026) before Dr. Yadav sends more
  // sheets — the original version only checked the target patient's OWN
  // card was blank, never that the CSV's card number wasn't already
  // sitting on some completely different patient. Without this, a typo'd
  // card in the sheet could silently create a duplicate-card situation
  // (two patients, same physical card) via the backfill path.
  cardConflict: number;
  ambiguousSamples: string[];
  cardConflictSamples: string[];
  total: number;
}

export async function previewCardBackfill(rows: ImportPatientRow[]): Promise<CardBackfillPreview> {
  const candidateMobiles = rows.map((r) => normalizeMobile(r.mobile));
  const [existingByMobile, existingCardKeys] = await Promise.all([
    findExistingPatientsByMobile(candidateMobiles),
    findExistingCardKeys(),
  ]);
  let alreadyHasCard = 0, noMatch = 0, invalid = 0, ambiguous = 0, cardConflict = 0;
  const ambiguousSamples: string[] = [];
  const cardConflictSamples: string[] = [];
  const valid: CardBackfillCandidate[] = [];
  const usedIds = new Set<string>();
  const usedCardKeys = new Set<string>();
  for (const r of rows) {
    const mobile = normalizeMobile(r.mobile);
    const card = parseCardNumber(r.card_no);
    if (!card || mobile.length !== 10) { invalid++; continue; }
    const cardKey = `${card.series}-${card.register}-${card.number}`;
    if (existingCardKeys.has(cardKey) || usedCardKeys.has(cardKey)) {
      cardConflict++;
      if (cardConflictSamples.length < 5) cardConflictSamples.push(`${r.name || "(no name)"} — card ${r.card_no} kisi aur patient ke paas already hai`);
      continue;
    }
    const atThisMobile = existingByMobile.get(mobile) ?? [];
    if (atThisMobile.length === 0) { noMatch++; continue; }
    const blankCardCandidates = atThisMobile.filter((p) => !p.cardKey && !usedIds.has(p.id));
    if (blankCardCandidates.length === 0) { alreadyHasCard++; continue; }
    let target = blankCardCandidates[0];
    if (blankCardCandidates.length > 1) {
      // 2+ blank-card patients share this mobile — only backfill the one
      // whose name actually matches this CSV row; otherwise we'd be
      // guessing which sibling owns which card.
      const nameMatch = blankCardCandidates.find((p) => p.name.trim().toLowerCase() === r.name.trim().toLowerCase());
      if (!nameMatch) {
        ambiguous++;
        if (ambiguousSamples.length < 5) {
          ambiguousSamples.push(`${r.name || "(no name)"} — ${r.mobile} (${blankCardCandidates.length} blank-card patients share this mobile, naam se match nahi mila)`);
        }
        continue;
      }
      target = nameMatch;
    }
    usedIds.add(target.id);
    usedCardKeys.add(cardKey);
    valid.push({ patient_id: target.id, name: target.name, mobile, card_series: card.series, card_register: card.register, card_number: card.number });
  }
  return { valid, alreadyHasCard, noMatch, invalid, ambiguous, cardConflict, ambiguousSamples, cardConflictSamples, total: rows.length };
}

export async function commitCardBackfill(
  rows: CardBackfillCandidate[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ updated: number; failed: { name: string; mobile: string; reason: string }[] }> {
  let updated = 0;
  const failed: { name: string; mobile: string; reason: string }[] = [];
  for (const r of rows) {
    // .is("card_series", null) is a last-line safety check, not just the
    // preview's own filter — guards against this same patient's card
    // having been filled in by someone else between preview and commit.
    const { data, error } = await supabase
      .from("patients")
      .update({ card_series: r.card_series, card_register: r.card_register, card_number: r.card_number })
      .eq("id", r.patient_id)
      .is("card_series", null)
      .select("id");
    if (error) failed.push({ name: r.name, mobile: r.mobile, reason: error.message });
    else if (!data || data.length === 0) failed.push({ name: r.name, mobile: r.mobile, reason: "Patient ka card ab blank nahi hai (kisi aur ne beech mein bhar diya)" });
    else updated++;
    onProgress?.(updated + failed.length, rows.length);
  }
  if (failed.length > 0) {
    await logImportFailureAlert("Card backfill", failed.map((r) => ({ name: r.name, mobile: r.mobile, reason: r.reason })));
  }
  return { updated, failed };
}

// ----- No-mobile patients (25 Sep 2026, master-sheet reconciliation) -----
// A genuinely separate third path — Dr. Yadav: "skip mat karo... jab tak
// details na bhari jaaye add kuch bhi na ho, taaki jab patient aaye clinic
// ya call kare, atleast naam/card number se pata chale ki iski detail
// poori nahi hai." For the master-sheet rows where NO mobile could be
// found anywhere (not on the sheet, not in the daily visit history sheet
// either — see the "UNKNOWN" phone-number rows), the card number becomes
// the primary identity key instead of mobile. These insert with
// mobile = "" (patients.mobile is NOT NULL but has no format constraint,
// so an empty string is valid) — searchable by name/card immediately,
// automatically caught by data_quality_report()'s existing invalid_mobile
// category AND the per-patient DataQualityBanner (missingMobile flag,
// above) until someone fills in a real number, at which point it's just
// an ordinary complete patient record — no separate "graduation" step.
// A single .select().limit(N) does NOT override PostgREST's own server-
// side max-rows cap — found live testing this exact function: a request
// for up to 10,000 rows against ~5,228 real card-bearing patients still
// came back missing the newest one, silently capped well under 10,000.
// fetchCardIndex() already solved this correctly with .range() pagination
// (25 Sep 2026) — reusing it here instead of a second, broken "fetch
// everything in one shot" attempt.
async function findExistingCardKeys(): Promise<Set<string>> {
  const found = new Set<string>();
  const bySeries = await fetchCardIndex();
  for (const series of Object.keys(bySeries)) {
    for (const p of bySeries[series]) {
      found.add(`${series}-${p.card_register}-${p.card_number}`);
    }
  }
  return found;
}

export interface NoMobilePatientPreview {
  valid: (ImportPatientRow & { branch: string })[];
  duplicateCard: number;
  invalid: number;
  invalidSamples: string[];
  // Found running this for real (25 Sep 2026) — this tool only ever
  // looked at name+card, never mobile, so uploading the SAME sheet here
  // before running it through the Patients tab would have created a
  // mobile="" patient for someone who actually has a perfectly good
  // phone number in the data. Safe by luck the first time (Patients ran
  // first, so every real-mobile row was already a card-key duplicate by
  // the time this ran) — now safe by construction: any row with a real
  // 10-digit mobile is rejected here outright, regardless of run order.
  hasMobileSkipped: number;
  hasMobileSamples: string[];
  total: number;
}

export async function previewNoMobilePatientsImport(rows: ImportPatientRow[], defaultBranch: string): Promise<NoMobilePatientPreview> {
  const existingCardKeys = await findExistingCardKeys();
  const seenCardKeys = new Set<string>();
  const valid: (ImportPatientRow & { branch: string })[] = [];
  let duplicateCard = 0, invalid = 0, hasMobileSkipped = 0;
  const invalidSamples: string[] = [];
  const hasMobileSamples: string[] = [];
  for (const r of rows) {
    if (normalizeMobile(r.mobile).length === 10) {
      hasMobileSkipped++;
      if (hasMobileSamples.length < 5) hasMobileSamples.push(`${r.name || "(no name)"} — ${r.mobile} (Patients tab se import karo, wahi mobile ka ghar hai)`);
      continue;
    }
    const card = parseCardNumber(r.card_no);
    if (!r.name.trim() || !card) {
      invalid++;
      if (invalidSamples.length < 5) invalidSamples.push(`${r.name || "(no name)"} — ${r.card_no || "(no card)"}`);
      continue;
    }
    const cardKey = `${card.series}-${card.register}-${card.number}`;
    if (existingCardKeys.has(cardKey) || seenCardKeys.has(cardKey)) { duplicateCard++; continue; }
    seenCardKeys.add(cardKey);
    const branch = (r.branch?.trim().toUpperCase().replace(/\s+/g, "_") || defaultBranch) as string;
    valid.push({ ...r, branch: branch === "BAJAJ_NAGAR" || branch === "JAGATPURA" ? branch : defaultBranch });
  }
  return { valid, duplicateCard, invalid, invalidSamples, hasMobileSkipped, hasMobileSamples, total: rows.length };
}

export async function commitNoMobilePatientsImport(
  rows: (ImportPatientRow & { branch: string })[],
  batchId: string,
  onProgress?: (done: number, total: number) => void,
): Promise<{ imported: number; failed: { name: string; card_no: string; reason: string }[] }> {
  let imported = 0;
  const failedRows: { name: string; card_no: string; reason: string }[] = [];
  for (const r of rows) {
    const card = parseCardNumber(r.card_no)!;
    const row = {
      name: r.name.trim(),
      mobile: "",
      mobile_confirmed: false,
      age: r.age?.trim() && !isNaN(parseInt(r.age, 10)) ? parseInt(r.age, 10) : null,
      city: r.city?.trim() || null,
      address: r.address?.trim() || null,
      primary_disease: r.primary_disease?.trim() || null,
      card_series: card.series,
      card_register: card.register,
      card_number: card.number,
      referred_by: r.referred_by?.trim() || null,
      email: r.email?.trim() || null,
      category: r.category?.trim() || null,
      patient_type: r.patient_type?.trim() || null,
      foreign_patient_info: r.foreign_patient_info?.trim() || null,
      wa_consent: false,
      branch: r.branch,
      lifetime_visits: 0,
      lifetime_revenue: 0,
      current_balance: 0,
      imported_batch: batchId,
    };
    const { error } = await supabase.from("patients").insert(row);
    if (error) failedRows.push({ name: r.name, card_no: r.card_no ?? "", reason: error.message });
    else imported++;
    onProgress?.(imported + failedRows.length, rows.length);
  }
  if (failedRows.length > 0) {
    await logImportFailureAlert("No-mobile patients import", failedRows.map((r) => ({ name: r.name, card_no: r.card_no, reason: r.reason })));
  }
  return { imported, failed: failedRows };
}

// ----- Visit / Revenue history (run AFTER patients exist — matches by mobile) -----
export interface ImportVisitRow {
  mobile: string; visit_date: string; chief_complaint?: string;
  amount_charged?: string; amount_received?: string; payment_mode?: string;
  // Added 10 Aug 2026 to match Dr. Yadav's real daily-entry sheet columns.
  branch?: string; // "CLINIC" column — per-row override, falls back to the matched patient's branch
  medicine?: string; duration?: string; slip_no?: string; due_date?: string;
  details?: string; reminder_call?: string;
  // Added 22 Sep 2026 — a real daily-entry sheet's mobile column often
  // doesn't match the Patients master sheet's mobile for the same person
  // (re-written by hand at each visit, sometimes a different family
  // member's phone that day). Name and card_no are fallback match keys
  // when mobile fails, NOT the primary one — see previewVisitHistoryImport.
  name?: string;
  // The daily sheet's own physical card-number column (e.g. "K-04-39") —
  // 5044 of 5185 real patients have one recorded, making it a much
  // stronger fallback than name (a first name repeats across patients
  // far more than a physical card number does).
  card_no?: string;
}

// Folds the historical-record-only columns (medicine/duration/slip no./
// due date/details/reminder call) into one readable note, instead of five
// narrow structured columns nothing else in the app reads. due_date is
// ALSO kept here as plain text regardless of whether it's future or past
// (for the visit's own record), but commitVisitHistoryImport separately
// creates a real follow-up row for it when it parses to a genuine future
// date — see the followupCandidates logic there. A past due_date is NOT
// turned into a live reminder (long since resolved, would just be noise);
// this text note is its only record.
function buildVisitImportNotes(r: ImportVisitRow): string | null {
  const parts: string[] = [];
  if (r.medicine?.trim()) parts.push(`Medicine: ${r.medicine.trim()}`);
  if (r.duration?.trim()) parts.push(`Duration: ${r.duration.trim()}`);
  if (r.slip_no?.trim()) parts.push(`Slip No.: ${r.slip_no.trim()}`);
  if (r.due_date?.trim()) parts.push(`Due Date: ${r.due_date.trim()}`);
  if (r.details?.trim()) parts.push(`Details: ${r.details.trim()}`);
  if (r.reminder_call?.trim()) parts.push(`Reminder Call: ${r.reminder_call.trim()}`);
  return parts.length ? parts.join(" | ") : null;
}

// Real sheets are Indian-format DD/MM/YYYY (e.g. "13/05/2025"), and Excel
// exports sometimes leave a date cell as a raw serial number instead of
// text. Postgres's `date` column was getting DD/MM/YYYY handed to it
// as-is — that only failed loudly ("date/time field value out of range")
// when the day exceeded 12 and couldn't possibly be a month; for day<=12
// it would have silently swapped day/month instead (e.g. "05/06/2025"
// read as 5 June instead of 6 May), which is worse: wrong data, no error.
// Found live 21 Sep 2026 on Dr. Yadav's real 10274-row visit sheet.
export function parseImportDate(raw: string | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(s + "T00:00:00Z");
    return Number.isNaN(d.getTime()) ? null : s;
  }
  const dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]), month = Number(dmy[2]), year = Number(dmy[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const d = new Date(Date.UTC(year, month - 1, day));
    // Catches e.g. day=31 in a 30-day month — Date silently rolls over to
    // the next month instead of erroring, so round-trip the parts back out.
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }
  // Excel serial date (days since 1899-12-30) — shows up when a date
  // column got exported without its date formatting.
  if (/^\d{4,6}$/.test(s)) {
    const serial = Number(s);
    if (serial < 1000 || serial > 100000) return null; // outside any plausible clinic date range
    const epoch = Date.UTC(1899, 11, 30);
    const d = new Date(epoch + serial * 86400000);
    return d.toISOString().slice(0, 10);
  }
  return null;
}

function normalizeNameKey(s: string | undefined | null): string {
  return (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

// Same "SERIES-REGISTER-NUMBER" key isDuplicateCardNumber uses, just for
// map lookups instead of a DB query.
function cardKey(series: string | null | undefined, register: string | null | undefined, number: string | null | undefined): string | null {
  if (!series || !register || !number) return null;
  return `${series.trim().toUpperCase()}|${register.trim()}|${number.trim()}`;
}

export async function previewVisitHistoryImport(rows: ImportVisitRow[]) {
  // Fetches every patient once (id/name/mobile/branch only) instead of
  // chunked mobile-only lookups — needed now because a real daily-entry
  // sheet's mobile per visit often doesn't match the Patients master
  // sheet's mobile for the same person (re-written by hand at each visit,
  // sometimes a different family member's phone that day), so matching
  // needs name/card-number fallbacks too, not just mobile. .range() pages
  // past PostgREST's ~1000-row default cap.
  // Built as candidate LISTS first, not a single last-wins Map — a real
  // messy sheet sometimes has 2+ patients sharing an obviously-fake
  // placeholder mobile (e.g. "0000000000", "9999999999", "1234567890" for
  // "number not recorded"). A last-wins Map would silently attach a later
  // visit row with that placeholder to whichever patient happened to load
  // last, misattaching real visit history to the wrong person with no
  // conflict ever flagged. Found live 23 Sep 2026 (audit round 2, §2.2) —
  // same "ambiguous → leave unmatched for manual review" rule the name and
  // card fallbacks already use below.
  const byMobileCandidates = new Map<string, { id: string; mobile: string; branch: string }[]>();
  const byName = new Map<string, { id: string; mobile: string; branch: string; name: string }[]>();
  const byCard = new Map<string, { id: string; mobile: string; branch: string; name: string }[]>();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data } = await supabase.from("patients").select("id,name,mobile,branch,card_series,card_register,card_number").range(from, from + PAGE - 1);
    if (!data || data.length === 0) break;
    for (const p of data as any[]) {
      const mk = normalizeMobile(p.mobile);
      const mList = byMobileCandidates.get(mk) ?? [];
      mList.push(p);
      byMobileCandidates.set(mk, mList);
      const nameKey = normalizeNameKey(p.name);
      if (nameKey) {
        const list = byName.get(nameKey) ?? [];
        list.push(p);
        byName.set(nameKey, list);
      }
      const ck = cardKey(p.card_series, p.card_register, p.card_number);
      if (ck) {
        const list = byCard.get(ck) ?? [];
        list.push(p);
        byCard.set(ck, list);
      }
    }
    if (data.length < PAGE) break;
  }
  const byMobile = new Map<string, { id: string; mobile: string; branch: string }>();
  let sharedPlaceholderMobiles = 0;
  for (const [mk, list] of byMobileCandidates) {
    if (list.length === 1) byMobile.set(mk, list[0]);
    else sharedPlaceholderMobiles++;
  }

  // Re-running the SAME sheet (e.g. after a partial import, or to pick up
  // rows recovered by a later matching improvement) used to have no way to
  // tell "already imported" from "new" — every row that matched a patient
  // went straight into `valid` again, which would have re-inserted
  // thousands of duplicate visits+payments for rows imported in an earlier
  // run. Keyed on (patient_id, visit_date) — not perfect (a patient with
  // two genuine visits on the same historical date would look like a
  // dup), but that's rare, and safe-by-default matters more here than
  // completeness: better to under-import a same-day repeat than silently
  // double a whole prior batch.
  const existingVisitKeys = new Set<string>();
  for (let from = 0; ; from += PAGE) {
    const { data } = await supabase.from("visits").select("patient_id,visit_date").range(from, from + PAGE - 1);
    if (!data || data.length === 0) break;
    for (const v of data as any[]) existingVisitKeys.add(`${v.patient_id}|${v.visit_date}`);
    if (data.length < PAGE) break;
  }

  // New-patient-via-card tier: a real physical card (e.g. B-81-02) issued
  // to a genuinely new patient who was never added to the Patients master
  // sheet — mobile/name/card all miss against existing patients because
  // the patient doesn't exist yet, not because of a data-entry mismatch.
  // Pre-grouped by card key (not decided per-row) so 5 visit rows for the
  // same new person create exactly ONE patient, not five. Deliberately
  // conservative: only auto-created when every row sharing that card
  // agrees on the name (a genuine name mismatch on the same "new" card
  // means two different people may share a card, or one is a data-entry
  // slip — either way, guessing would risk creating one wrong merged
  // patient, so it's left unmatched for manual review instead), AND the
  // row has a real 10-digit mobile (patients.mobile is NOT NULL — no
  // placeholder/fake number is ever invented), AND the row's own branch
  // column is an explicit, valid branch (no existing patient to inherit
  // a branch from, and guessing one risks the exact branch-key mismatch
  // bug found live 22 Sep 2026).
  const newPatientGroups = new Map<
    string,
    { series: string; register: string; number: string; name: string; mobile: string; branch: string; conflict: boolean }
  >();
  for (const r of rows) {
    const parsedCard = parseCardNumber(r.card_no);
    if (!parsedCard) continue;
    const ck = cardKey(parsedCard.series, parsedCard.register, parsedCard.number);
    if (!ck || byCard.has(ck)) continue; // only genuinely new cards, not existing ones
    const nameKey = normalizeNameKey(r.name);
    const mobile = normalizeMobile(r.mobile);
    const rowBranch = r.branch?.trim().toUpperCase().replace(/\s+/g, "_");
    const branch = rowBranch === "BAJAJ_NAGAR" || rowBranch === "JAGATPURA" ? rowBranch : null;
    if (!nameKey || mobile.length !== 10 || !branch) continue;
    const existing = newPatientGroups.get(ck);
    if (!existing) {
      newPatientGroups.set(ck, { series: parsedCard.series, register: parsedCard.register, number: parsedCard.number, name: r.name!.trim(), mobile, branch, conflict: false });
    } else if (normalizeNameKey(existing.name) !== nameKey) {
      existing.conflict = true;
    }
  }
  // Same real person, inconsistently-written card across different rows (a
  // dropped/extra letter in the series, a transposed register digit, a
  // stray extra digit in the number) is a DIFFERENT failure mode than the
  // "one card, two names" conflict above — same-or-near-same NAME sharing
  // the SAME mobile but landing in two DIFFERENT new-card groups. Found
  // live 23 Sep 2026: a 2018-row real import created 187 new patients, and
  // 6 of them were exactly this — e.g. "Rajveer"/9-digit-mobile once as
  // A-85-24 (14 visits) and again as B-85-24 (1 visit), a dropped/added
  // letter on one row out of many. Left unmatched instead of guessed, same
  // as the single-card conflict case — a human can tell from visit
  // history which card is real, this code can't.
  const mobileGroups = new Map<string, string[]>();
  for (const [ck, g] of newPatientGroups) {
    if (g.conflict) continue;
    const list = mobileGroups.get(g.mobile) ?? [];
    list.push(ck);
    mobileGroups.set(g.mobile, list);
  }
  for (const cks of mobileGroups.values()) {
    if (cks.length < 2) continue;
    for (let i = 0; i < cks.length; i++) {
      const a = normalizeNameKey(newPatientGroups.get(cks[i])!.name);
      for (let j = i + 1; j < cks.length; j++) {
        const b = normalizeNameKey(newPatientGroups.get(cks[j])!.name);
        if (a === b || a.startsWith(b) || b.startsWith(a)) {
          newPatientGroups.get(cks[i])!.conflict = true;
          newPatientGroups.get(cks[j])!.conflict = true;
        }
      }
    }
  }

  let unmatched = 0, alreadyImported = 0;
  const alreadyImportedSamples: string[] = [];
  // Split by WHY a row didn't match, instead of one blended "unmatched"
  // bucket with 5 samples — a real 10k-row sheet needs this to actually be
  // fixable. "malformedMobile" (not even 10 digits after stripping
  // non-digits) usually means a column-mapping problem; "mobileNotFound"
  // is a real 10-digit number with no mobile match AND no unambiguous
  // name match either; "ambiguousName" is a mobile miss where 2+ patients
  // share that exact name, so guessing which one would risk attaching this
  // visit to the wrong person — left unmatched on purpose; "badDate" is a
  // matched patient with an unparseable visit date.
  let malformedMobile = 0, mobileNotFound = 0, ambiguousName = 0, badDate = 0, nameMatched = 0, cardMatched = 0;
  let newPatientViaCard = 0, cardNameConflict = 0;
  const malformedMobileSamples: string[] = [];
  const mobileNotFoundSamples: string[] = [];
  const ambiguousNameSamples: string[] = [];
  const badDateSamples: string[] = [];
  const cardNameConflictSamples: string[] = [];
  const newPatientCardsUsed = new Set<string>();
  // Full list (not just the 10-sample previews above) so the Owner can
  // export every unmatched row to fix in Excel and re-upload — a 3000+
  // row unmatched count is not something anyone can review from 10 samples.
  const unmatchedRows: { mobile: string; name: string; visit_date: string; reason: string }[] = [];
  const valid: (ImportVisitRow & { patient_id?: string; newPatientCardKey?: string; branch: string; visit_date: string })[] = [];
  for (const r of rows) {
    const mobile = normalizeMobile(r.mobile);
    let p = byMobile.get(mobile);
    let matchedByName = false;
    let ambiguousNameCandidates = 0;
    if (!p) {
      // Mobile miss — try the name fallback, but only when it's
      // unambiguous (exactly one patient has this exact name). A shared
      // family surname or common first name is common enough in real data
      // that guessing wrong would silently attach someone else's visit
      // history and revenue to the wrong patient — worse than leaving it
      // unmatched for manual review.
      const nameKey = normalizeNameKey(r.name);
      const candidates = nameKey ? byName.get(nameKey) : undefined;
      if (candidates?.length === 1) {
        p = candidates[0];
        matchedByName = true;
      } else if (candidates && candidates.length > 1) {
        ambiguousNameCandidates = candidates.length;
      }
    }
    let matchedByCard = false;
    let parsedCard = parseCardNumber(r.card_no);
    let ck = parsedCard ? cardKey(parsedCard.series, parsedCard.register, parsedCard.number) : null;
    if (!p) {
      // Mobile AND name both missed — try the sheet's own physical card
      // number (5044 of 5185 real patients have one recorded, and unlike
      // a first name it's meant to be unique per patient/family unit), same
      // unambiguous-only rule as the name fallback.
      const candidates = ck ? byCard.get(ck) : undefined;
      if (candidates?.length === 1) {
        p = candidates[0];
        matchedByCard = true;
      }
    }
    let matchedByNewPatient = false;
    let newPatientConflict = false;
    if (!p) {
      // Mobile, name AND card-against-existing-patients all missed — this
      // may be a genuinely new patient (a physical card issued after the
      // master sheet was last updated). See newPatientGroups above for
      // the safety conditions.
      const group = ck ? newPatientGroups.get(ck) : undefined;
      if (group?.conflict) {
        newPatientConflict = true;
      } else if (group) {
        matchedByNewPatient = true;
      }
    }
    const visitDate = parseImportDate(r.visit_date);
    if ((!p && !matchedByNewPatient) || !visitDate) {
      unmatched++;
      // Mutually exclusive classification, most-specific reason first —
      // each row lands in exactly one bucket so the counts add up to
      // `unmatched` and the Owner isn't shown overlapping numbers.
      let reason: string;
      if ((p || matchedByNewPatient) && !visitDate) {
        badDate++;
        reason = `date samajh nahi aayi: "${r.visit_date}"`;
        if (badDateSamples.length < 10) badDateSamples.push(`${r.mobile} — "${r.visit_date}"`);
      } else if (newPatientConflict) {
        cardNameConflict++;
        reason = `naya patient lagta hai lekin card/naam confirm nahi — card ${r.card_no} pe alag naam mile, ya isi mobile pe alag card number bhi mila`;
        if (cardNameConflictSamples.length < 10) cardNameConflictSamples.push(`${r.card_no}: "${r.name}" (${r.mobile})`);
      } else if (ambiguousNameCandidates > 0) {
        ambiguousName++;
        reason = `naam se ${ambiguousNameCandidates} patients milte hain`;
        if (ambiguousNameSamples.length < 10) ambiguousNameSamples.push(`${r.name} (${ambiguousNameCandidates} patients is naam se)`);
      } else if (mobile.length !== 10) {
        malformedMobile++;
        reason = "mobile column khaali ya 10-digit nahi hai";
        if (malformedMobileSamples.length < 10) malformedMobileSamples.push(r.mobile || "(khaali)");
      } else {
        mobileNotFound++;
        reason = "koi patient nahi mila (mobile, naam ya card number se)";
        if (mobileNotFoundSamples.length < 10) mobileNotFoundSamples.push(mobile);
      }
      unmatchedRows.push({ mobile: r.mobile || "", name: r.name || "", visit_date: r.visit_date || "", reason });
      continue;
    }
    const dedupKey = matchedByNewPatient ? `NEW:${ck}|${visitDate}` : `${p!.id}|${visitDate}`;
    if (existingVisitKeys.has(dedupKey)) {
      alreadyImported++;
      if (alreadyImportedSamples.length < 10) alreadyImportedSamples.push(`${r.name || r.mobile} — ${visitDate}`);
      continue;
    }
    existingVisitKeys.add(dedupKey); // also catches the same (patient, date) repeated within this file
    if (matchedByName) nameMatched++;
    if (matchedByCard) cardMatched++;
    if (matchedByNewPatient) {
      newPatientViaCard++;
      newPatientCardsUsed.add(ck!);
    }
    // "CLINIC" column — per-row branch override (e.g. a patient normally at
    // one branch who was seen at the other for one visit); falls back to
    // the matched patient's own branch when blank or not a real branch key.
    const rowBranch = r.branch?.trim().toUpperCase().replace(/\s+/g, "_");
    const group = matchedByNewPatient ? newPatientGroups.get(ck!)! : null;
    const branch = group ? group.branch : rowBranch === "BAJAJ_NAGAR" || rowBranch === "JAGATPURA" ? rowBranch : p!.branch;
    const resolvedMobile = group ? group.mobile : matchedByName || matchedByCard ? normalizeMobile(p!.mobile) : mobile;
    valid.push({ ...r, mobile: resolvedMobile, patient_id: p?.id, newPatientCardKey: matchedByNewPatient ? ck! : undefined, branch, visit_date: visitDate });
  }
  return {
    valid, unmatched, total: rows.length, nameMatched, cardMatched,
    newPatientViaCard, newPatientsToCreate: newPatientCardsUsed.size, cardNameConflict, cardNameConflictSamples,
    malformedMobile, malformedMobileSamples,
    mobileNotFound, mobileNotFoundSamples,
    ambiguousName, ambiguousNameSamples,
    badDate, badDateSamples,
    alreadyImported, alreadyImportedSamples,
    sharedPlaceholderMobiles,
    unmatchedRows,
  };
}

// Builds a downloadable CSV of every unmatched Visit History row (not just
// the 10-sample previews) so the Owner can fix mobile/name mismatches in
// Excel and re-upload, instead of reviewing a 3000+ row count blind.
export function unmatchedVisitRowsToCSV(rows: { mobile: string; name: string; visit_date: string; reason: string }[]): string {
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const header = "Mobile,Name,Visit Date,Reason\n";
  const body = rows.map((r) => [r.mobile, r.name, r.visit_date, r.reason].map(esc).join(",")).join("\n");
  return header + body;
}

// payments.payment_mode CHECK used to allow only CASH/UPI/CARD/ADVANCE/ADJUST
// (0113 now takes any payment_modes code) — this function used to bucket anything else as "OTHER", which was never
// actually a valid value for that column (found live 21 Sep 2026 when
// Dr. Yadav's real visit-history import hit "violates check constraint
// payments_payment_mode_check" — every single non-CASH/UPI/CARD row in a
// 300-row chunk killed the whole chunk). Common real-world aliases (GPay/
// PhonePe/Paytm → UPI, Debit/Credit/Swipe → CARD) are recognized; anything
// still unrecognized (NEFT, cheque, bank transfer, ...) falls back to
// CASH — the caller is expected to keep the original text in the visit's
// import_notes so it isn't silently lost, just not double-counted in the
// cash/upi/card revenue breakdown under a bucket that doesn't exist.
const UPI_ALIASES = ["UPI", "GPAY", "GOOGLEPAY", "PHONEPE", "PAYTM", "BHIM"];
const CARD_ALIASES = ["CARD", "DEBIT", "CREDIT", "DEBITCARD", "CREDITCARD", "SWIPE"];
// The clinic's own Paytm accounts are separate payment modes (payment_modes
// AY_PAYTM / YHC_PAYTM, 0113): "AY PAYTM" is UPI into a different account and
// is reported on its own line (Dr. Yadav, 30 Oct 2026).
const ACCOUNT_MODES: Record<string, "AY_PAYTM" | "YHC_PAYTM"> = { AYPAYTM: "AY_PAYTM", YHCPAYTM: "YHC_PAYTM" };
export function normalizePaymentMode(m?: string | null): "CASH" | "UPI" | "CARD" | "AY_PAYTM" | "YHC_PAYTM" {
  const up = (m ?? "").trim().toUpperCase().replace(/[\s_]+/g, "");
  if (ACCOUNT_MODES[up]) return ACCOUNT_MODES[up];
  if (UPI_ALIASES.includes(up)) return "UPI";
  if (CARD_ALIASES.includes(up)) return "CARD";
  return "CASH";
}

// patients.patient_status is NOT NULL with a CHECK confined to exactly
// these 3 values (ACTIVE/INACTIVE/BLOCKED) — a real master sheet's "Active
// Status" column is free text ("Active", "Y", blank, "Inactive", ...), and
// an explicit null (not just an omitted key) overrides the column's own
// 'ACTIVE' default, so an unmapped/blank cell was failing the NOT NULL
// constraint and killing the entire 500-row insert chunk it was in — found
// 21 Sep 2026 when Dr. Yadav's real 5998-row sheet import came back
// "0 of 5206 imported" on this exact error.
export function normalizePatientStatus(s?: string | null): "ACTIVE" | "INACTIVE" | "BLOCKED" {
  const up = (s ?? "").trim().toUpperCase();
  if (up.startsWith("IN") || up === "N" || up === "NO" || up === "0") return "INACTIVE";
  if (up.startsWith("BLOCK")) return "BLOCKED";
  return "ACTIVE"; // covers blank, "Active", "Y", "1", and anything unrecognized
}

// patients.gender CHECK is case-sensitive ('Male'/'Female'/'Other' only) —
// a sheet cell of "M", "male", "FEMALE" etc. would fail it. Unlike
// patient_status, gender is nullable, so an unrecognized value is safer
// left null than guessed.
export function normalizeGender(g?: string | null): "Male" | "Female" | "Other" | null {
  const up = (g ?? "").trim().toUpperCase();
  if (up === "M" || up === "MALE") return "Male";
  if (up === "F" || up === "FEMALE") return "Female";
  if (up === "O" || up === "OTHER") return "Other";
  return null;
}

export async function commitVisitHistoryImport(
  rows: (ImportVisitRow & { patient_id?: string; newPatientCardKey?: string; branch: string })[],
  batchId: string,
  onProgress?: (done: number, total: number, phase: "new_patients" | "visits" | "totals") => void,
) {
  // ---- Create brand-new patients first (previewVisitHistoryImport's
  // "new-patient-via-card" tier) — one patient per distinct card key, using
  // whichever row of that group appears first, since every row in the group
  // was already confirmed to agree on name/mobile/branch there. ----
  const newPatientRowByKey = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    if (r.newPatientCardKey && !newPatientRowByKey.has(r.newPatientCardKey)) {
      newPatientRowByKey.set(r.newPatientCardKey, r);
    }
  }
  const ckToPatientId = new Map<string, string>();
  const newPatientsFailed: { name: string; card: string; reason: string }[] = [];
  if (newPatientRowByKey.size > 0) {
    const entries = Array.from(newPatientRowByKey.entries());
    let codes: string[];
    const { data: reserved, error: seqErr } = await supabase.rpc("next_patient_codes", { p_count: entries.length });
    if (!seqErr && Array.isArray(reserved) && reserved.length === entries.length) {
      codes = reserved as string[];
    } else {
      const { count } = await supabase.from("patients").select("id", { count: "exact", head: true });
      let seq = 1000 + (count ?? 0) + 1;
      codes = entries.map(() => `YHC-${seq++}`);
    }
    for (let i = 0; i < entries.length; i++) {
      const [ck, r] = entries[i];
      const card = parseCardNumber(r.card_no);
      const newRow = {
        patient_code: codes[i],
        name: r.name!.trim(),
        mobile: normalizeMobile(r.mobile),
        card_series: card?.series ?? null,
        card_register: card?.register ?? null,
        card_number: card?.number ?? null,
        branch: r.branch,
        patient_status: "ACTIVE" as const,
        wa_consent: false,
        lifetime_visits: 0,
        lifetime_revenue: 0,
        current_balance: 0,
        imported_batch: batchId,
      };
      const { data: created, error } = await supabase.from("patients").insert(newRow).select("id").single();
      if (error || !created) {
        newPatientsFailed.push({ name: newRow.name, card: `${newRow.card_series}-${newRow.card_register}-${newRow.card_number}`, reason: error?.message ?? "unknown" });
      } else {
        ckToPatientId.set(ck, (created as any).id);
      }
      onProgress?.(i + 1, entries.length, "new_patients");
    }
  }
  const newPatientsCreated = ckToPatientId.size;
  if (newPatientsFailed.length > 0) {
    await logImportFailureAlert("Visit History import — new patients", newPatientsFailed.map((r) => ({ name: r.name, reason: `card ${r.card}: ${r.reason}` })));
  }

  // Resolve every row to a real patient_id (either matched earlier, or the
  // patient just created above) — rows whose new-patient creation failed
  // are dropped here and counted as visit failures, not silently skipped.
  const resolvedRows: (ImportVisitRow & { patient_id: string; branch: string })[] = [];
  const skippedForFailedPatient: { mobile: string; visit_date: string; reason: string }[] = [];
  for (const r of rows) {
    const patientId = r.patient_id ?? (r.newPatientCardKey ? ckToPatientId.get(r.newPatientCardKey) : undefined);
    if (!patientId) {
      skippedForFailedPatient.push({ mobile: r.mobile, visit_date: r.visit_date, reason: "new patient creation failed for this card — see above" });
      continue;
    }
    resolvedRows.push({ ...r, patient_id: patientId });
  }
  rows = resolvedRows;

  const BATCH = 300; // bumped for large-scale imports — fewer round trips
  let visitsImported = 0, paymentsImported = 0;
  const touched = new Set<string>();
  const visitsFailed: { mobile: string; visit_date: string; reason: string }[] = [...skippedForFailedPatient];
  const paymentsFailed: { mobile: string; visit_date: string; reason: string }[] = [];
  const splitsFailed: { mobile: string; visit_date: string; reason: string }[] = [];
  // A row's "Due Date" column is a real, sheet-recorded next-visit date —
  // when it's still in the future, that's a genuine follow-up the Owner
  // wants tracked (confirmed live 22 Sep 2026: an earlier +30-day GUESS
  // backfill created 7-9 chase-sequence entries per patient, almost all
  // landing on "due today" — noisy and wrong; the real sheet date is a
  // single, correct answer). A due date already in the past is NOT
  // recreated here — it's long since resolved, and recreating it would
  // just be old noise. One candidate per (patient, visit); reduced to the
  // patient's single latest-visit due date after the main loop.
  const followupCandidates: { patient_id: string; visit_id: string; branch: string; visit_date: string; due_date: string }[] = [];

  const buildVisitRow = (r: (typeof rows)[number]) => ({
    patient_id: r.patient_id,
    visit_date: r.visit_date,
    visit_type: "OPD",
    visit_status: "DONE",
    branch: r.branch,
    chief_complaint: r.chief_complaint?.trim() || null,
    import_notes: buildVisitImportNotes(r),
    imported_batch: batchId,
  });

  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const visitInserts = chunk.map(buildVisitRow);
    // Carries the source row alongside each inserted id — needed because
    // the per-row fallback below can skip entries, so array position alone
    // no longer lines up `inserted` with `chunk`.
    let inserted: { id: string; patient_id: string; src: (typeof rows)[number] }[] = [];
    // A single genuinely-bad row (a data quirk this real 10k+ row sheet
    // hasn't shown us yet) used to throw and abort the ENTIRE import,
    // discarding every chunk after it — found live 21 Sep 2026 three
    // times in a row on this exact import (patient_status, card number,
    // then payment_mode). Same fallback as commitPatientsImport now: try
    // the whole chunk first, and only fall back to one-row-at-a-time
    // (which isolates exactly which row is bad) if the chunk fails.
    const { data: bulkInserted, error } = await supabase.from("visits").insert(visitInserts).select("id,patient_id");
    if (!error) {
      // A single bulk INSERT returns rows in the same order they were
      // given, so zipping by index against `chunk` is safe here.
      inserted = (bulkInserted ?? []).map((v: any, idx: number) => ({ id: v.id, patient_id: v.patient_id, src: chunk[idx] }));
    } else {
      for (let j = 0; j < chunk.length; j++) {
        const { data: row, error: rowError } = await supabase.from("visits").insert(visitInserts[j]).select("id,patient_id").single();
        if (rowError) {
          visitsFailed.push({ mobile: chunk[j].mobile, visit_date: chunk[j].visit_date, reason: rowError.message });
        } else if (row) {
          inserted.push({ id: (row as any).id, patient_id: (row as any).patient_id, src: chunk[j] });
        }
      }
    }
    visitsImported += inserted.length;
    onProgress?.(visitsImported, rows.length, "visits");

    const paymentInserts: any[] = [];
    const paymentSrc: (typeof rows)[number][] = [];
    for (const v of inserted) {
      touched.add(v.patient_id);
      const src = v.src;
      const dueDateParsed = parseImportDate(src.due_date);
      if (dueDateParsed && dueDateParsed > today()) {
        followupCandidates.push({ patient_id: v.patient_id, visit_id: v.id, branch: src.branch, visit_date: src.visit_date, due_date: dueDateParsed });
      }
      const charged = Number(src.amount_charged ?? src.amount_received ?? 0) || 0;
      // A real daily-entry sheet often has only ONE money column (what was
      // actually collected that visit) with no separate "charged" figure —
      // when there's no distinct, non-blank "Amount received" value, this
      // used to default to 0, which marked every imported visit as 100%
      // outstanding even when it was fully paid. Found live 22 Sep 2026 on
      // Dr. Yadav's real sheet (a single "Amount" column mapped only to
      // amount_charged): 5828 of 6729 imported payments showed a combined
      // ₹1.39 crore balance due that had actually all been collected.
      // Falling back to `charged` (assume paid in full) instead of 0 is
      // right for this app's actual workflow — a walk-in clinic where the
      // normal case is payment on the spot, not running credit.
      const receivedRaw = src.amount_received?.trim();
      const received = receivedRaw ? Number(receivedRaw) || 0 : charged;
      if (charged > 0 || received > 0) {
        paymentInserts.push({
          visit_id: v.id,
          patient_id: v.patient_id,
          amount_charged: charged,
          amount_received: received,
          balance_due: Math.max(0, charged - received),
          payment_mode: normalizePaymentMode(src.payment_mode),
          branch: src.branch,
          notes: src.payment_mode?.trim() ? `Bulk imported (visit history) — original mode: ${src.payment_mode.trim()}` : "Bulk imported (visit history)",
          imported_batch: batchId,
        });
        paymentSrc.push(src);
      }
    }
    if (paymentInserts.length) {
      let insertedPays: { id: string; payment_mode: string; amount_received: number }[] = [];
      const { data: bulkPays, error: pe } = await supabase.from("payments").insert(paymentInserts).select("id,payment_mode,amount_received");
      if (!pe) {
        insertedPays = (bulkPays ?? []) as typeof insertedPays;
      } else {
        for (let j = 0; j < paymentInserts.length; j++) {
          const { data: pRow, error: pRowError } = await supabase.from("payments").insert(paymentInserts[j]).select("id,payment_mode,amount_received").single();
          if (pRowError) {
            paymentsFailed.push({ mobile: paymentSrc[j].mobile, visit_date: paymentSrc[j].visit_date, reason: pRowError.message });
          } else if (pRow) {
            insertedPays.push(pRow as typeof insertedPays[number]);
          }
        }
      }
      paymentsImported += insertedPays.length;
      // Every payment needs a payment_splits row (single-mode here, since
      // the daily-entry sheet only has one "mode of payment" column per
      // row) — otherwise imported history would show ₹0 in the per-mode
      // breakdown on Owner Reports/Day Summary despite counting toward the
      // total, since those now read from payment_splits, not
      // payments.payment_mode directly.
      const splitInserts = insertedPays
        .filter((p) => Number(p.amount_received) > 0)
        .map((p) => ({ payment_id: p.id, mode: p.payment_mode, amount: p.amount_received }));
      if (splitInserts.length) {
        // Was console.error-only, no count tracked or surfaced — a
        // failure here means the imported payments still count toward
        // the period total, but Cash/UPI/Card mode breakdowns on Reports
        // silently don't sum to it, with nothing telling the Owner why.
        const { error: se } = await supabase.from("payment_splits").insert(splitInserts);
        if (se) splitsFailed.push({ mobile: "", visit_date: "", reason: `${splitInserts.length} payment_splits rows: ${se.message}` });
      }
    }
  }

  // One follow-up per patient, using their LATEST visit's due date (not
  // every visit's — a patient with several imported visits would
  // otherwise get several, mostly-superseded follow-up rows). Skips
  // patients who already have a pending follow-up (e.g. from an earlier
  // import run) rather than creating a duplicate.
  let followupsCreated = 0;
  if (followupCandidates.length > 0) {
    const latestByPatient = new Map<string, (typeof followupCandidates)[number]>();
    for (const c of followupCandidates) {
      const existing = latestByPatient.get(c.patient_id);
      if (!existing || c.visit_date > existing.visit_date) latestByPatient.set(c.patient_id, c);
    }
    const candidatePatientIds = Array.from(latestByPatient.keys());
    const alreadyPending = new Set<string>();
    const CHUNK = 300;
    for (let i = 0; i < candidatePatientIds.length; i += CHUNK) {
      const chunk = candidatePatientIds.slice(i, i + CHUNK);
      const { data } = await supabase.from("followups").select("patient_id").eq("status", "PENDING").in("patient_id", chunk);
      (data ?? []).forEach((r: any) => alreadyPending.add(r.patient_id));
    }
    const followupInserts = Array.from(latestByPatient.values())
      .filter((c) => !alreadyPending.has(c.patient_id))
      .map((c) => ({
        patient_id: c.patient_id,
        visit_id: c.visit_id,
        due_date: c.due_date,
        followup_type: "Sheet Due Date",
        channel: "CALL" as const,
        status: "PENDING" as const,
        branch: c.branch,
      }));
    if (followupInserts.length) {
      const { error: fErr } = await supabase.from("followups").insert(followupInserts);
      if (fErr) console.error("Visit-history due-date follow-up creation failed:", fErr.message);
      else followupsCreated = followupInserts.length;
    }
  }

  // Recompute lifetime totals for every patient touched by this import,
  // a few at a time so we don't hammer the DB with hundreds of parallel calls.
  const ids = Array.from(touched);
  const CONCURRENCY = 8;
  const totalsFailedFor: string[] = [];
  let totalsDone = 0;
  for (let i = 0; i < ids.length; i += CONCURRENCY) {
    await Promise.all(
      ids.slice(i, i + CONCURRENCY).map(async (patientId) => {
        const [{ count: visitCount }, { data: pays }, { data: lastVisit }] = await Promise.all([
          supabase.from("visits").select("id", { count: "exact", head: true }).eq("patient_id", patientId),
          supabase.from("payments").select("amount_received,balance_due").eq("patient_id", patientId),
          supabase.from("visits").select("visit_date").eq("patient_id", patientId).order("visit_date", { ascending: false }).limit(1).maybeSingle(),
        ]);
        const revenue = (pays ?? []).reduce((s: number, p: any) => s + Number(p.amount_received || 0), 0);
        const balance = (pays ?? []).reduce((s: number, p: any) => s + Number(p.balance_due || 0), 0);
        const { error: updErr } = await supabase
          .from("patients")
          .update({
            lifetime_visits: visitCount ?? 0,
            lifetime_revenue: revenue,
            current_balance: balance,
            last_visit_date: lastVisit?.visit_date ?? null,
          })
          .eq("id", patientId);
        // Don't fail the whole batch over one patient's totals update —
        // the visits/payments themselves already imported successfully.
        // But don't silently claim success either; surface which patients
        // need a manual re-check.
        if (updErr) totalsFailedFor.push(patientId);
        totalsDone++;
        onProgress?.(totalsDone, ids.length, "totals");
      }),
    );
  }

  if (visitsFailed.length > 0) {
    await logImportFailureAlert("Visit History import — visits", visitsFailed.map((r) => ({ mobile: r.mobile, visit_date: r.visit_date, reason: r.reason })));
  }
  if (paymentsFailed.length > 0) {
    await logImportFailureAlert("Visit History import — payments", paymentsFailed.map((r) => ({ mobile: r.mobile, visit_date: r.visit_date, reason: r.reason })));
  }
  if (splitsFailed.length > 0) {
    await logImportFailureAlert("Visit History import — payment mode breakdown", splitsFailed.map((r) => ({ reason: r.reason })));
  }
  if (totalsFailedFor.length > 0) {
    await logImportFailureAlert("Visit History import — patient totals recompute", totalsFailedFor.map((id) => ({ patient_id: id, reason: "totals update failed" })));
  }
  return { visitsImported, paymentsImported, patientsUpdated: touched.size - totalsFailedFor.length, totalsFailedFor, visitsFailed, paymentsFailed, splitsFailed, followupsCreated, newPatientsCreated };
}


export async function searchPatients(term: string) {
  // Comma/parens break PostgREST's .or() filter syntax outright. % and _
  // are ILIKE wildcards — a literal one in the search box (e.g. "50%" or
  // "type_A") would silently widen the match instead of erroring, giving
  // confusingly broad results rather than the expected ones.
  const t = sanitizeOrFilterTerm(term);
  if (!t) return [];
  const like = `%${t}%`;
  // A typed card ("A 57-39", "B-05-79", "57-39", "1T-24") is matched exactly
  // part by part (see patientSearch.ts) — matching each part with "contains"
  // pulled in every register/number that merely had the same digit in it.
  const card = cardFilterGroup(t);
  const { data, error } = await supabase
    .from("patients")
    .select("*")
    .or(`name.ilike.${like},mobile.ilike.${like},patient_code.ilike.${like}${card ? `,${card}` : ""}`)
    .eq("is_deleted", false)
    .limit(150);
  if (error) throw dataLoadError(error);
  // Best match first (exact card, then mobile, then names starting with the
  // term), each screen can re-sort with its sort chips.
  const exact = sortPatients((data ?? []) as DBPatient[], "best", t);
  // Spelling-tolerant names (19 Dec 2026: "Shaifi" must find "Shefi",
  // "Jahnvi" -> "Janhvi"; migration 0126). Only for a typed name, and only
  // when the exact search found little; extras go after the exact rows.
  if (exact.length < 10 && /^[a-z .]+$/i.test(t) && t.replace(/[^a-z]/gi, "").length >= 3) {
    const { data: fz } = await supabase.rpc("search_patients_fuzzy", { term: t, max_rows: 30 });
    const seen = new Set(exact.map((p) => p.id));
    for (const p of (fz ?? []) as DBPatient[]) if (!seen.has(p.id)) { exact.push(p); seen.add(p.id); }
  }
  return exact;
}

// Owner-only browsable master list (13 Aug 2026) — distinct from
// searchPatients() above, which requires a query term and is what
// Reception's /search screen uses. This one browses ALL patients with an
// optional filter, for the Owner's Master Patient List screen.
export interface PatientListPage {
  rows: DBPatient[];
  hasMore: boolean;
}

// Always-visible grand total (25 Sep 2026, Dr. Yadav: "total patients
// hamesha dikhne chahiye top pe") — deliberately its own tiny query,
// independent of the current search filter/page size, so the top-of-
// screen number never changes just because the Owner typed into the
// filter box. {count:"exact", head:true} returns only the count, no row
// data, so no server-side row-cap risk here either.
export async function fetchPatientsTotalCount(): Promise<number> {
  const { count, error } = await supabase.from("patients").select("id", { count: "exact", head: true }).eq("is_deleted", false);
  if (error) throw dataLoadError(error);
  return count ?? 0;
}

export type RemoteFilter = "ONLINE" | "COURIER" | "ANY";

export async function fetchPatientsPage(limit: number, search?: string, remote?: RemoteFilter, sort: PatientSort = "name", dir: "normal" | "ulta" = "normal"): Promise<PatientListPage> {
  let q = supabase.from("patients").select("*").eq("is_deleted", false);
  if (remote === "ONLINE") q = q.eq("is_online", true);
  else if (remote === "COURIER") q = q.eq("uses_courier", true);
  else if (remote === "ANY") q = q.or("is_online.eq.true,uses_courier.eq.true");
  const t = search ? sanitizeOrFilterTerm(search).replace(/^sys-/i, "YHC-") : "";
  if (t) {
    const like = `%${t}%`;
    const orParts = [
      `name.ilike.${like}`,
      `mobile.ilike.${like}`,
      `patient_code.ilike.${like}`,
    ];
    // A typed card is matched exactly part by part (patientSearch.ts).
    const card = cardFilterGroup(t);
    if (card) orParts.push(card);
    q = q.or(orParts.join(","));
  }
  // Sorted like a real index (alphabetical by name) instead of
  // newest-created-first — a bulk import makes "newest first" mostly
  // reflect import order, not anything the Owner can browse meaningfully.
  // Was `if (error) return { rows: [], hasMore: false }` — indistinguishable
  // from a genuinely empty search result, so the Owner's Master Patient
  // List rendered as "no patients" on a real fetch error instead of
  // showing anything was wrong.
  // Sort chips (30 Oct 2026): the order is applied in the database so
  // "load more" pages continue the same order. "Best match" ranks the
  // loaded rows by how closely they match the typed term.
  // "ulta" (19 Dec 2026) flips the chosen order; blanks stay at the end.
  const up = dir !== "ulta";
  if (sort === "card") q = q.order("card_series", { ascending: up, nullsFirst: false }).order("card_register", { ascending: up, nullsFirst: false }).order("card_number", { ascending: up, nullsFirst: false });
  else if (sort === "recent") q = q.order("last_visit_date", { ascending: !up, nullsFirst: false });
  else if (sort === "visits") q = q.order("lifetime_visits", { ascending: !up, nullsFirst: false });
  const { data, error } = await q.order("name", { ascending: sort === "best" ? true : up }).limit(limit);
  if (error) throw dataLoadError(error);
  let rows = (data ?? []) as DBPatient[];
  if (sort === "best" && t) rows = sortPatients(rows, "best", t);
  return { rows, hasMore: rows.length === limit };
}

// Every online / courier patient (no page cap), for the count and the
// "copy numbers" list on the master screen — a small set by nature.
export async function fetchRemotePatients(remote: RemoteFilter): Promise<{ id: string; name: string; mobile: string }[]> {
  const out: { id: string; name: string; mobile: string }[] = [];
  for (let from = 0; ; from += 1000) {
    let q = supabase.from("patients").select("id, name, mobile").eq("is_deleted", false);
    if (remote === "ONLINE") q = q.eq("is_online", true);
    else if (remote === "COURIER") q = q.eq("uses_courier", true);
    else q = q.or("is_online.eq.true,uses_courier.eq.true");
    const { data, error } = await q.order("id").range(from, from + 999);
    if (error) throw dataLoadError(error);
    out.push(...((data ?? []) as any[]));
    if (!data || data.length < 1000) break;
  }
  return out;
}

export async function setPatientRemoteFlags(id: string, flags: { is_online?: boolean; uses_courier?: boolean }) {
  const { error } = await supabase.from("patients").update(flags).eq("id", id);
  if (error) throw error;
}

export async function fetchPatientById(id: string) {
  const { data, error } = await supabase
    .from("patients")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw dataLoadError(error);
  return data as DBPatient | null;
}

export interface PatientCardFields {
  id: string;
  name: string | null;
  patient_code: string | null;
  card_series: string | null;
  card_register: string | null;
  card_number: string | null;
}

// Card number + app number for a list of patients, so a screen whose rows only
// carry patient_id / patient_name (appointments, deliveries, day summary) can
// still show the card next to the name (Dr. Yadav, 27 Oct 2026).
export async function fetchPatientCards(ids: string[]): Promise<Record<string, PatientCardFields>> {
  const uniq = Array.from(new Set(ids.filter(Boolean)));
  const out: Record<string, PatientCardFields> = {};
  for (let i = 0; i < uniq.length; i += 300) {
    const { data, error } = await supabase
      .from("patients")
      .select("id,name,patient_code,card_series,card_register,card_number")
      .in("id", uniq.slice(i, i + 300));
    if (error) throw dataLoadError(error);
    for (const r of (data ?? []) as PatientCardFields[]) out[r.id] = r;
  }
  return out;
}

export async function fetchPatientsByIds(ids: string[]): Promise<{ id: string; name: string; patient_code: string | null }[]> {
  if (ids.length === 0) return [];
  const { data, error } = await supabase.from("patients").select("id,name,patient_code").in("id", ids);
  if (error) throw dataLoadError(error);
  return data ?? [];
}

// Physical card index (A-01-01, A-01-02, ... A-02-01, ...) — a real,
// paper-book hierarchy (series letter -> register number -> patient
// number within that register) that the master sheet doesn't otherwise
// expose anywhere sortable. Built 23 Sep 2026 after a real import created
// a handful of duplicate patients from inconsistently-typed card numbers
// (e.g. "A-85-24" and "B-85-24" for the same person) — this view lets the
// Owner visually scan a series' registers in order and spot exactly that
// kind of anomaly (a stray register out of sequence, a register with far
// fewer patients than its neighbours) themselves, the same way they would
// flipping through the physical card boxes.
export interface CardIndexPatient {
  id: string;
  name: string;
  mobile: string;
  patient_code: string | null;
  card_register: string;
  card_number: string;
  lifetime_visits: number;
}
// Card numbers still held by deleted / merged patients — taken, but not
// visible in the register's list (shown as "hidden" in Card Registers).
export interface HiddenCard { series: string; register: string; number: string; name: string }
export async function fetchHiddenCardNumbers(): Promise<HiddenCard[]> {
  const { data, error } = await supabase
    .from("patients")
    .select("name, card_series, card_register, card_number")
    .eq("is_deleted", true)
    .not("card_series", "is", null)
    .not("card_number", "is", null)
    .limit(2000);
  if (error) throw dataLoadError(error);
  return ((data ?? []) as any[]).map((r) => ({
    series: r.card_series, register: r.card_register ?? "", number: r.card_number, name: r.name,
  }));
}

export async function fetchCardIndex(): Promise<Record<string, CardIndexPatient[]>> {
  const PAGE = 1000;
  const bySeries: Record<string, CardIndexPatient[]> = {};
  // PERF-029 (18 Dec 2026): ~12,000 carded patients were fetched as 13
  // pages one after another (~10 s). Count first, then fetch every page at
  // the same time. Stable order (by id) so parallel pages never skip or
  // repeat rows; one extra page covers rows added between count and fetch.
  const { count, error: countError } = await supabase
    .from("patients")
    .select("id", { count: "exact", head: true })
    .eq("is_deleted", false)
    .not("card_series", "is", null)
    .not("card_register", "is", null)
    .not("card_number", "is", null);
  if (countError) throw dataLoadError(countError);
  const pages = Math.max(1, Math.ceil((count ?? 0) / PAGE) + 1);
  const results = await Promise.all(
    Array.from({ length: pages }, (_, i) =>
      supabase
        .from("patients")
        .select("id,name,mobile,patient_code,card_series,card_register,card_number,lifetime_visits")
        .eq("is_deleted", false)
        .not("card_series", "is", null)
        .not("card_register", "is", null)
        .not("card_number", "is", null)
        .order("id", { ascending: true })
        .range(i * PAGE, i * PAGE + PAGE - 1),
    ),
  );
  const seen = new Set<string>();
  for (const { data, error } of results) {
    if (error) throw dataLoadError(error);
    for (const p of (data ?? []) as any[]) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      const series = p.card_series as string;
      (bySeries[series] ??= []).push({
        id: p.id, name: p.name, mobile: p.mobile, patient_code: p.patient_code,
        card_register: p.card_register, card_number: p.card_number, lifetime_visits: p.lifetime_visits ?? 0,
      });
    }
  }
  for (const series of Object.keys(bySeries)) {
    bySeries[series].sort((a, b) => {
      const r = Number(a.card_register) - Number(b.card_register);
      return r !== 0 ? r : Number(a.card_number) - Number(b.card_number);
    });
  }
  return bySeries;
}

// WhatsApp delivery health for a patient's own profile (10 Sep 2026) — a
// per-patient view over whatsapp_log's delivered_at/read_at/
// delivery_failed_at columns (added in 0048_whatsapp_delivery_tracking.sql).
// Looks at the last 20 sent messages so one old failure doesn't permanently
// flag a number that has since started receiving messages fine.
export interface WhatsAppDeliveryHealth {
  totalSent: number;
  delivered: number;
  read: number;
  failed: number;
  lastFailedReason: string | null;
  lastFailedAt: string | null;
}

export async function fetchWhatsAppDeliveryHealth(patientId: string): Promise<WhatsAppDeliveryHealth | null> {
  const { data, error } = await supabase
    .from("whatsapp_log")
    .select("status, delivered_at, read_at, delivery_failed_at, delivery_failed_reason, created_at")
    .eq("patient_id", patientId)
    .eq("status", "sent")
    .order("created_at", { ascending: false })
    .limit(20);
  if (error || !data || data.length === 0) return null;

  let delivered = 0, read = 0, failed = 0;
  let lastFailedReason: string | null = null;
  let lastFailedAt: string | null = null;
  for (const row of data) {
    if (row.read_at) read++;
    if (row.delivered_at) delivered++;
    if (row.delivery_failed_at) {
      failed++;
      if (!lastFailedAt || row.delivery_failed_at > lastFailedAt) {
        lastFailedAt = row.delivery_failed_at;
        lastFailedReason = row.delivery_failed_reason;
      }
    }
  }
  return { totalSent: data.length, delivered, read, failed, lastFailedReason, lastFailedAt };
}

// ---------- Purchase Orders (#10, Dr. Yadav's spec 04 Sep 2026) ----------
// Any staff member raises a PO; Owner sees it on the dashboard and gets a
// WhatsApp ping. Status is always derived server-side from the item rows
// by receive_po_item_atomic (see 0050_purchase_orders.sql) — never set
// directly here, so it can't drift from what was actually received.
export interface PurchaseOrderItem {
  id: string;
  po_id: string;
  item_name: string;
  quantity_requested: number;
  quantity_received: number;
  unit: string | null;
}

export interface PurchaseOrder {
  id: string;
  branch: string | null;
  status: "PENDING" | "PARTIAL" | "COMPLETE" | "CANCELLED";
  notes: string | null;
  created_by: string | null;
  created_at: string;
  items: PurchaseOrderItem[];
}

export async function fetchPurchaseOrders(): Promise<PurchaseOrder[]> {
  const { data, error } = await supabase
    .from("purchase_orders")
    .select("*, items:purchase_order_items(*)")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw dataLoadError(error);
  return (data ?? []) as PurchaseOrder[];
}

export async function createPurchaseOrder(
  branch: string | null,
  notes: string,
  items: { item_name: string; quantity_requested: number; unit?: string }[],
): Promise<{ success: boolean; error: string | null; poId: string | null }> {
  const { data, error } = await supabase.rpc("create_purchase_order_atomic", {
    p_branch: branch,
    p_notes: notes || null,
    p_items: items,
  });
  if (error) return { success: false, error: error.message, poId: null };
  const poId = (data as { po_id: string })?.po_id ?? null;

  // Owner WhatsApp ping — best-effort, never blocks the PO itself. Needs
  // an approved AiSensy API Campaign named "PURCHASE_ORDER_ALERT" and an
  // OWNER row in `users` with a real mobile number.
  try {
    const { data: owner } = await supabase.from("users").select("mobile, mobile_country_code, name").eq("role", "OWNER").eq("is_active", true).limit(1).maybeSingle();
    if (owner?.mobile) {
      await supabase.functions.invoke("send-whatsapp", {
        body: {
          campaignName: "PURCHASE_ORDER_ALERT",
          destination: buildWhatsAppDestination((owner as any).mobile_country_code, owner.mobile),
          userName: owner.name ?? "Owner",
          templateParams: [owner.name ?? "Owner", String(items.length)],
          consentConfirmed: true,
        },
      });
    }
  } catch (e: any) {
    // Non-critical — the PO already saved; Owner still sees it on the
    // dashboard. But this used to swallow the error completely (not even
    // logged), unlike every other best-effort secondary write in this
    // file — at minimum leave a trace of why the ping didn't go out.
    console.error("Purchase order WhatsApp ping failed:", e?.message ?? e);
  }

  return { success: true, error: null, poId };
}

export async function receivePoItem(itemId: string, quantityReceived: number): Promise<{ success: boolean; error: string | null; status: string | null }> {
  const { data, error } = await supabase.rpc("receive_po_item_atomic", {
    p_item_id: itemId,
    p_quantity_received: quantityReceived,
  });
  if (error) return { success: false, error: error.message, status: null };
  return { success: true, error: null, status: (data as { status: string })?.status ?? null };
}

// ---------- Trash / undo window (#12, Dr. Yadav's spec 17 Sep 2026) ----------
// Deleting a patient document, a payment mode, a holiday, a win-back tier
// or a follow-up touchpoint rule now goes through soft_delete_row instead
// of a plain .delete() — the row is snapshotted into `trash` and only
// actually removed from its real table, recoverable until the end of that
// IST day. Restoring is Owner-only, enforced inside restore_trashed_row
// itself (see 0051_trash_undo_window.sql), not just at this call site.
export type TrashableTable = "patient_documents" | "payment_modes" | "holidays" | "winback_tiers" | "followup_touchpoints";

export async function softDeleteRow(table: TrashableTable, id: string): Promise<{ success: boolean; error: string | null }> {
  const { error } = await supabase.rpc("soft_delete_row", { p_table: table, p_record_id: id });
  if (error) return { success: false, error: error.message };
  return { success: true, error: null };
}

export interface TrashEntry {
  id: string;
  table_name: TrashableTable;
  record_id: string;
  record_data: Record<string, any>;
  deleted_by: string | null;
  deleted_by_role: string | null;
  deleted_at: string;
  restored_at: string | null;
  restored_by: string | null;
  expires_at: string;
}

// Owner's Trash screen shows only what's still restorable — already
// restored or already past its window is just noise there (the DB row
// itself sticks around a little longer until the nightly purge cron runs).
export async function fetchActiveTrash(): Promise<TrashEntry[]> {
  const { data, error } = await supabase
    .from("trash")
    .select("*")
    .is("restored_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("deleted_at", { ascending: false });
  if (error) throw dataLoadError(error);
  return (data ?? []) as TrashEntry[];
}

export async function restoreTrashedRow(trashId: string): Promise<{ success: boolean; error: string | null }> {
  const { error } = await supabase.rpc("restore_trashed_row", { p_trash_id: trashId });
  if (error) return { success: false, error: error.message };
  return { success: true, error: null };
}

// ---------- Family linking ----------
export interface ReferralGroup {
  anchor_patient_id: string;
  referrer_name: string;
  referrer_patient_code: string | null;
  member_count: number; // total patients in the group, including the referrer
}

// RF-18 — this used to read `patients.family_group_id`, a column the old
// single-group family model wrote to. That model was replaced (13 Aug
// 2026, see fetchFamilyMembers below) by `family_links`, a pairwise edge
// table with no group id and no "Head" flag, so this was silently reading
// a column nothing writes to anymore and always returning an empty board
// live (verified: 0 patients have family_group_id set, 10 real rows sit
// in family_links). Rebuilt on family_links instead: union-find turns the
// edge list into connected clusters, and since there's no "Head" marker
// in the new model, the anchor is the earliest-registered member of each
// cluster (the same fallback the old code used when no Head was set).
export async function fetchReferralLeaderboard(): Promise<ReferralGroup[]> {
  const { data: links, error: linksError } = await supabase
    .from("family_links")
    .select("patient_id, related_patient_id");
  if (linksError) throw dataLoadError(linksError);
  if (!links || links.length === 0) return [];

  const parent = new Map<string, string>();
  const find = (id: string): string => {
    if (!parent.has(id)) parent.set(id, id);
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(id, root);
    return root;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  links.forEach((l) => union(l.patient_id, l.related_patient_id));

  const clusters = new Map<string, Set<string>>();
  [...parent.keys()].forEach((id) => {
    const root = find(id);
    if (!clusters.has(root)) clusters.set(root, new Set());
    clusters.get(root)!.add(id);
  });

  const allIds = [...parent.keys()];
  const { data: patientRows, error: patientsError } = await supabase
    .from("patients")
    .select("id, name, patient_code, created_at")
    .in("id", allIds);
  if (patientsError) throw dataLoadError(patientsError);
  const patientMap = new Map((patientRows ?? []).map((p) => [p.id, p]));

  const leaderboard: ReferralGroup[] = [];
  for (const memberIds of clusters.values()) {
    if (memberIds.size < 2) continue;
    let anchor: { id: string; name: string; patient_code: string | null; created_at: string } | null = null;
    for (const id of memberIds) {
      const p = patientMap.get(id);
      if (!p) continue;
      if (!anchor || p.created_at < anchor.created_at) {
        anchor = { id, name: p.name, patient_code: p.patient_code, created_at: p.created_at };
      }
    }
    if (!anchor) continue;
    leaderboard.push({
      anchor_patient_id: anchor.id,
      referrer_name: anchor.name,
      referrer_patient_code: anchor.patient_code,
      member_count: memberIds.size,
    });
  }

  leaderboard.sort((a, b) => b.member_count - a.member_count);
  return leaderboard.slice(0, 50);
}
// Family linking (rebuilt 13 Aug 2026 — see supabase/sql-manual/0040): a
// plain pairwise link table, not a shared group ID. The old model gave
// every patient ONE family_group_id, so a patient could only ever belong
// to a single family — real gap for e.g. a married woman who's linked to
// both her husband's family and her own parents' family. Any patient can
// now have any number of independent links to any number of other
// patients, each with its own relationship label, and viewing from any
// linked patient shows the full set of connections they're part of.
// A reverse-direction family_links row was recorded from the OTHER
// patient's side ("related IS <relationship> of patient"), so its label
// describes what the OTHER patient is to me — not what I am to them.
// Showing it as-is on my own profile would claim the wrong thing (e.g. my
// profile showing "Husband" when I'm actually the Wife). Most of these
// invert cleanly once you know MY OWN gender (Father's child is Son or
// Daughter depending on my gender, not theirs); the genuinely ambiguous
// ones (in-laws' side-of-family, Guardian, Other) fall back to a neutral
// phrase rather than guess wrong. Found live 23 Sep 2026 (Dr. Yadav:
// dono patients ki profile mein relation clearly dikhna chahiye).
export function inverseRelationship(relationship: string, myGender: string | null | undefined): string {
  const g = (myGender || "").trim().toLowerCase();
  const male = g === "male" || g === "m";
  const female = g === "female" || g === "f";
  const pick = (m: string, f: string, both: string) => (male ? m : female ? f : both);
  switch (relationship) {
    case "Husband": return "Wife";
    case "Wife": return "Husband";
    case "Father": case "Mother": return pick("Son", "Daughter", "Son/Daughter");
    case "Son": case "Daughter": return pick("Father", "Mother", "Father/Mother");
    case "Brother": case "Sister": return pick("Brother", "Sister", "Brother/Sister");
    case "Grandfather": case "Grandmother": return pick("Grandson", "Granddaughter", "Grandson/Granddaughter");
    case "Grandson": case "Granddaughter": return pick("Grandfather", "Grandmother", "Grandfather/Grandmother");
    case "Father-in-law": case "Mother-in-law": return pick("Son-in-law", "Daughter-in-law", "Son-in-law/Daughter-in-law");
    case "Son-in-law": case "Daughter-in-law": return pick("Father-in-law", "Mother-in-law", "Father-in-law/Mother-in-law");
    case "Brother-in-law": case "Sister-in-law": return pick("Brother-in-law", "Sister-in-law", "Brother-in-law/Sister-in-law");
    case "Uncle": case "Aunt": return pick("Nephew", "Niece", "Nephew/Niece");
    case "Nephew": case "Niece": return pick("Uncle", "Aunt", "Uncle/Aunt");
    case "Cousin": return "Cousin";
    case "Guardian": return "Ward";
    default: return `${relationship} ka rishtedar`;
  }
}

export async function fetchFamilyMembers(patientId: string) {
  const { data: direct } = await supabase
    .from("family_links")
    .select("related_patient_id, relationship")
    .eq("patient_id", patientId);
  const { data: reverse } = await supabase
    .from("family_links")
    .select("patient_id, relationship")
    .eq("related_patient_id", patientId);

  const relMap = new Map<string, string>();
  for (const r of direct ?? []) relMap.set(r.related_patient_id, r.relationship);
  if (reverse && reverse.length > 0) {
    const { data: me } = await supabase.from("patients").select("gender").eq("id", patientId).maybeSingle();
    for (const r of reverse) {
      if (!relMap.has(r.patient_id)) relMap.set(r.patient_id, inverseRelationship(r.relationship, me?.gender));
    }
  }

  const allIds = [...relMap.keys()];
  if (allIds.length === 0) return [];
  const { data: patientsData, error } = await supabase
    .from("patients")
    .select("id, name, mobile, age, gender, last_visit_date, patient_code")
    .in("id", allIds)
    .limit(50);
  if (error) throw dataLoadError(error);
  return (patientsData ?? []).map((p) => ({ ...p, family_relationship: relMap.get(p.id) ?? "—" }));
}

export const RELATIONSHIPS = [
  "Husband", "Wife", "Father", "Mother", "Son", "Daughter",
  "Brother", "Sister", "Grandfather", "Grandmother", "Grandson", "Granddaughter",
  "Father-in-law", "Mother-in-law", "Son-in-law", "Daughter-in-law", "Brother-in-law", "Sister-in-law",
  "Uncle", "Aunt", "Nephew", "Niece", "Cousin", "Guardian", "Other",
];

// `relatedRelationship` describes what relatedPatientId IS to patientId
// (e.g. linkFamilyMember(ramesh.id, sunita.id, "Wife") means Sunita is
// Ramesh's wife). Upsert, not insert — re-linking the same pair just
// updates the relationship label instead of erroring on the unique
// constraint.
export async function linkFamilyMember(patientId: string, relatedPatientId: string, relatedRelationship: string) {
  if (patientId === relatedPatientId) return { success: false, error: "Same patient" };
  const { error } = await supabase
    .from("family_links")
    .upsert({ patient_id: patientId, related_patient_id: relatedPatientId, relationship: relatedRelationship }, { onConflict: "patient_id,related_patient_id" });
  if (error) return { success: false, error: error.message };
  return { success: true, error: null };
}

// Removes the specific link between these two patients only — every other
// link either of them has stays intact, unlike the old model where
// unlinking cleared a patient's one-and-only group membership entirely.
export async function unlinkFamilyMember(patientId: string, relatedPatientId: string) {
  const { error } = await supabase
    .from("family_links")
    .delete()
    .or(`and(patient_id.eq.${patientId},related_patient_id.eq.${relatedPatientId}),and(patient_id.eq.${relatedPatientId},related_patient_id.eq.${patientId})`);
  return { success: !error, error: error?.message ?? null };
}

// Patient merge (Owner-only — enforced in the UI via AuthGate/role check,
// not by the RPC itself, matching this app's existing pattern where role
// gating lives in the app layer). Reassigns every child record (visits,
// payments, prescriptions, follow-ups, WhatsApp logs, family links, etc.)
// from the duplicate to the primary inside one locked transaction — see
// merge_patients_atomic (0047) for the full table list. The duplicate is
// retired (is_deleted, a note), never hard-deleted.
export async function mergePatients(primaryId: string, duplicateId: string) {
  const { data, error } = await supabase.rpc("merge_patients_atomic", {
    p_primary_id: primaryId,
    p_duplicate_id: duplicateId,
  });
  if (error) return { success: false, error: error.message, result: null };
  return { success: true, error: null, result: data as { primary_id: string; duplicate_id: string; lifetime_visits: number; lifetime_revenue: number; current_balance: number } };
}

// ---------- Data Changes report (0105) ----------
// Every correction applied from the daily-sheet cross-check bundles (29 Oct
// 2026): visits moved to the right patient (B4), full names (B2), cards (B3),
// mobiles (B1) and online/courier marks (B6). Owner-only, read-only.
export interface DataChangesReport {
  visits: { bundle: string; applied_at: string; visit_id: string; visit_date: string; from_id: string; from_name: string; from_card: string | null; to_id: string; to_name: string; to_card: string | null }[];
  names: { patient_id: string; old_name: string; new_name: string; card: string | null; applied_at: string }[];
  cards: { patient_id: string; name: string; card: string; applied_at: string }[];
  mobiles: { patient_id: string; name: string; mobile: string; card: string | null; applied_at: string }[];
  flags: { patient_id: string; name: string; source: string; card: string | null; applied_at: string }[];
  merges?: { primary_id: string; primary_name: string; primary_card: string | null; duplicate_name: string; duplicate_card: string | null; applied_at: string; bundle?: string }[];
  // 0114 — everything else applied from the bundles
  new_patients?: { patient_id: string; name: string; mobile: string | null; card: string | null; bundle: string; merged: boolean; visits: number; applied_at: string }[];
  imports?: { bundle: string; visit_date: string; amount: number | null; mode: string | null; patient_id: string; name: string; card: string | null; applied_at: string }[];
  card_changes?: { patient_id: string; name: string; kind: string; bundle: string; sheet_card: string; before_card: string | null; card: string | null; old_cards: string[]; applied_at: string | null }[];
  double_entries?: { action: "CONVERT" | "DELETE"; visit_date: string; slip: string | null; amount: number | null; patient_id: string; name: string; card: string | null; copy_on_id: string | null; copy_on_name: string | null }[];
  family_links?: { patient_id: string; name: string; card: string | null; related_id: string; related_name: string; related_card: string | null; relationship: string; bundle: string }[];
  ay_paytm?: { patient_id: string; name: string; card: string | null; count: number; amount: number; old_mode: string; new_mode: string; applied_at: string }[];
}

export async function fetchDataChangesReport(): Promise<DataChangesReport> {
  const { data, error } = await supabase.rpc("data_changes_report");
  if (error) throw dataLoadError(error);
  return data as DataChangesReport;
}

// ---------- Data Quality report (0061) ----------
// One live screen for everything the Owner asked to see "ek hi jagah" before
// the bulk historical import: incomplete names, mobile numbers shared across
// multiple patient records, card numbers only partially filled in, the same
// card number on 2+ patients, and malformed mobile/email. Runs server-side
// via data_quality_report() (0061) so it scales past PostgREST's ~1000-row
// default cap and stays a live read — no separate sheet to keep in sync.
export interface DQPatientRef {
  id: string; name: string; mobile?: string | null; patient_code: string | null;
  card_series?: string | null; card_register?: string | null; card_number?: string | null;
}
export interface DataQualityReport {
  generated_at: string;
  incomplete_names: DQPatientRef[];
  incomplete_names_total: number;
  shared_mobiles: { mobile: string; count: number; patients: DQPatientRef[] }[];
  shared_mobiles_total: number;
  partial_card: (DQPatientRef & { card_series: string | null; card_register: string | null; card_number: string | null })[];
  partial_card_total: number;
  duplicate_cards: { card_series: string; card_register: string; card_number: string; count: number; patients: DQPatientRef[] }[];
  possible_duplicate_patients: { name: string; mobile: string; count: number; patients: DQPatientRef[] }[];
  possible_duplicate_patients_total: number;
  invalid_mobile: DQPatientRef[];
  invalid_mobile_total: number;
  invalid_email: (DQPatientRef & { email: string | null })[];
  invalid_email_total: number;
  unconfirmed_numbers: (DQPatientRef & { mobile_confirmed: boolean; whatsapp_confirmed: boolean; has_distinct_whatsapp: boolean })[];
  unconfirmed_numbers_total: number;
}

export async function fetchDataQualityReport(): Promise<DataQualityReport> {
  const { data, error } = await supabase.rpc("data_quality_report");
  if (error) throw dataLoadError(error);
  return data as DataQualityReport;
}

// Dismissed shared-mobile groups (23 Sep 2026) — Dr. Yadav's free camp has
// many genuinely unrelated patients sharing one organizer/family phone;
// "shared_mobiles" flags this every time regardless, with no way to say
// "checked this, not a data error, stop showing it." A plain settings-
// backed list (not a DB column on patients — this is a review state for a
// MOBILE NUMBER, not any one patient) that data-quality.tsx filters
// against client-side. Reversible on purpose: dismissing is a one-tap
// "not related" while still being able to recheck/undo later, same
// request that came with this feature.
const DISMISSED_SHARED_MOBILES_KEY = "dq_dismissed_shared_mobiles";

// For a list of patients (Master Patient List page): which mobiles are on
// more than one patient, and which name+mobile pairs repeat — so the list can
// show those two flags on every row without opening each profile (Dr. Yadav,
// 28 Oct 2026). Dismissed shared mobiles (family) are left out.
// Who else is on this patient's mobile (30 Oct 2026, Dr. Yadav: "kiske saath
// link hai batao, family ho to wahin add ho paye, aur theek karte hi apne
// aap hat jaye"). One rule for the Master List and the profile banner:
// a patient already linked as family is NOT a problem — the flag only
// stays for someone on the same number who isn't family yet, and goes away
// on its own the moment they are linked (or merged, or the mobile changes).
export interface MobilePeer {
  id: string;
  name: string;
  card: string | null;
  /** What this peer is to the patient ("Wife", "Son"…), when family-linked. */
  relationship: string | null;
  sameName: boolean;
}
export interface SharingInfo {
  sharedMobile: boolean;
  possibleDuplicate: boolean;
  peers: MobilePeer[];
}

export async function fetchSharingInfo(rows: { id: string; name?: string | null; mobile?: string | null; gender?: string | null }[]): Promise<Record<string, SharingInfo>> {
  const mobiles = Array.from(new Set(rows.map((r) => (r.mobile ?? "").trim()).filter(Boolean)));
  const out: Record<string, SharingInfo> = {};
  if (mobiles.length === 0) return out;
  const others: { id: string; name: string | null; mobile: string; card_series: string | null; card_register: string | null; card_number: string | null }[] = [];
  for (let i = 0; i < mobiles.length; i += 200) {
    const { data, error } = await supabase
      .from("patients")
      .select("id, name, mobile, card_series, card_register, card_number")
      .eq("is_deleted", false)
      .in("mobile", mobiles.slice(i, i + 200));
    if (error) throw dataLoadError(error);
    others.push(...((data ?? []) as any[]));
  }
  // Family links between these people, both directions.
  const ids = Array.from(new Set(others.map((o) => o.id)));
  const links: { patient_id: string; related_patient_id: string; relationship: string }[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200).join(",");
    const { data, error } = await supabase
      .from("family_links")
      .select("patient_id, related_patient_id, relationship")
      .or(`patient_id.in.(${chunk}),related_patient_id.in.(${chunk})`);
    if (error) throw dataLoadError(error);
    links.push(...((data ?? []) as any[]));
  }
  const dismissed = new Set(await fetchDismissedSharedMobiles());
  const norm = (n: string | null | undefined) => (n ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  for (const r of rows) {
    const m = (r.mobile ?? "").trim();
    if (!m) continue;
    const peers: MobilePeer[] = others
      .filter((o) => o.mobile === m && o.id !== r.id)
      .map((o) => {
        const direct = links.find((l) => l.patient_id === r.id && l.related_patient_id === o.id);
        const reverse = links.find((l) => l.patient_id === o.id && l.related_patient_id === r.id);
        return {
          id: o.id,
          name: o.name ?? "",
          card: formatCardNumber(o.card_series, o.card_register, o.card_number),
          relationship: direct ? direct.relationship : reverse ? inverseRelationship(reverse.relationship, r.gender) : null,
          sameName: norm(o.name) !== "" && norm(o.name) === norm(r.name),
        };
      });
    const notFamily = peers.filter((p) => !p.relationship);
    out[r.id] = {
      sharedMobile: notFamily.length > 0 && !dismissed.has(m),
      possibleDuplicate: notFamily.some((p) => p.sameName),
      peers,
    };
  }
  return out;
}

// Kept for older callers: just the two flags.
export async function fetchListSharingFlags(rows: { id: string; name?: string | null; mobile?: string | null; gender?: string | null }[]): Promise<Record<string, SharingInfo>> {
  return fetchSharingInfo(rows);
}

export async function fetchDismissedSharedMobiles(): Promise<string[]> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", DISMISSED_SHARED_MOBILES_KEY).maybeSingle();
  if (error) throw dataLoadError(error);
  if (!data?.value) return [];
  try {
    const parsed = JSON.parse(data.value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function setSharedMobileDismissed(mobile: string, dismissed: boolean): Promise<void> {
  const current = await fetchDismissedSharedMobiles();
  const next = dismissed ? Array.from(new Set([...current, mobile])) : current.filter((m) => m !== mobile);
  await upsertSetting(DISMISSED_SHARED_MOBILES_KEY, JSON.stringify(next));
}

// ---------- Per-patient Data Quality flags (25 Sep 2026) ----------
// data_quality_report() above is Owner-only and returns the WHOLE
// clinic's issues at once — useless for "does THIS patient, who's on
// screen right now, have anything wrong with them." Dr. Yadav: manually
// working the bulk lists one by one isn't feasible at the volume this
// clinic has (1417 incomplete names, 5368 unconfirmed numbers) — the
// practical fix is surfacing it the moment staff already has the
// patient's record open (on a call, at check-in, at payment, in the
// consult), not expecting someone to separately work a queue. Mirrors
// data_quality_report()'s own SQL conditions exactly (read live from the
// DB, 25 Sep 2026) so a patient flagged here is flagged there too — same
// definitions, just scoped to one row instead of the whole table.
export interface PatientDataQualityFlags {
  incompleteName: boolean;
  partialCard: boolean;
  unconfirmedNumber: boolean;
  // Master-sheet reconciliation (25 Sep 2026) — a patient whose physical
  // card had no traceable mobile anywhere (master sheet said "UNKNOWN",
  // Daily Sheet visit history had nothing for that card either) still
  // gets added — Dr. Yadav: "add karte hi master patient me add ho jayega,
  // lekin jab tak details na bhari jaaye... pata chale ki iski detail
  // poori nahi hai." Mirrors data_quality_report()'s invalid_mobile
  // category, but per-patient so the inline banner catches it too, not
  // just the Owner's bulk report.
  missingMobile: boolean;
  // A fully blank card (all 3 fields empty) was never flagged anywhere —
  // partialCard only catches an INCONSISTENT fill (1 or 2 of 3 filled),
  // not "no card at all." Found on the same recheck as missingMobile:
  // exactly the ~130 patients the new Card Backfill tool exists for
  // (pre-fix imports whose card format couldn't be parsed) had zero
  // visible indication anywhere that their card was still outstanding.
  missingCard: boolean;
  // These two are only ever fixable by the Owner (family-link/dismiss,
  // merge) — flagged here so staff know to mention it, but the banner
  // only makes them actionable for an Owner viewer.
  sharedMobile: boolean;
  possibleDuplicate: boolean;
  /** Everyone else on this mobile, family-linked or not. */
  peers: MobilePeer[];
  hasAny: boolean;
}

// Pure, synchronous subset of fetchPatientDataQualityFlags below — no DB
// round trip, safe to call per-row in a list of dozens (25 Sep 2026, so
// the Master Patient List can show every visible patient's own flags
// inline without a query-per-row). sharedMobile/possibleDuplicate need an
// actual query against other patients, so they're not part of this —
// only fetchPatientDataQualityFlags (the per-patient banner, one patient
// at a time) computes those.
export function computeLocalDataQualityFlags(patient: {
  name?: string | null;
  mobile?: string | null;
  card_series?: string | null;
  card_register?: string | null;
  card_number?: string | null;
  mobile_confirmed?: boolean | null;
  whatsapp_confirmed?: boolean | null;
  whatsapp_number?: string | null;
}): { incompleteName: boolean; missingMobile: boolean; missingCard: boolean; partialCard: boolean; unconfirmedNumber: boolean; hasAny: boolean } {
  const s = (v: string | null | undefined) => (v ?? "").trim();
  const name = s(patient.name);
  const mobile = s(patient.mobile);

  // The surname check is gone (Dr. Yadav, 28 Oct 2026). Every other check
  // still covers every patient, old (imported) entries included.
  const incompleteName = false;
  const missingMobile = mobile === "";
  // Register is legitimately optional on its own now (25 Sep 2026,
  // "master LIST 1T-a99" sheet) — an older numbering scheme ("1T-1",
  // "3T-37") has no register segment at all, a real, complete card, not
  // a data-entry gap. So partialCard only fires when series and number
  // (the two parts every scheme actually has) disagree with each other —
  // register's own presence/absence no longer factors into "complete".
  const seriesFilled = s(patient.card_series) !== "";
  const numberFilled = s(patient.card_number) !== "";
  const missingCard = !seriesFilled && !numberFilled;
  const partialCard = !missingCard && seriesFilled !== numberFilled;
  const unconfirmedNumber =
    (!missingMobile && patient.mobile_confirmed === false) ||
    (s(patient.whatsapp_number) !== "" && patient.whatsapp_confirmed === false);

  return {
    incompleteName,
    missingMobile,
    missingCard,
    partialCard,
    unconfirmedNumber,
    hasAny: incompleteName || missingMobile || missingCard || partialCard || unconfirmedNumber,
  };
}

export async function fetchPatientDataQualityFlags(patient: {
  id: string;
  name?: string | null;
  gender?: string | null;
  mobile?: string | null;
  card_series?: string | null;
  card_register?: string | null;
  card_number?: string | null;
  mobile_confirmed?: boolean | null;
  whatsapp_confirmed?: boolean | null;
  whatsapp_number?: string | null;
}): Promise<PatientDataQualityFlags> {
  const s = (v: string | null | undefined) => (v ?? "").trim();
  const name = s(patient.name);
  const mobile = s(patient.mobile);
  const local = computeLocalDataQualityFlags(patient);
  const { incompleteName, missingMobile, missingCard, partialCard, unconfirmedNumber } = local;

  // Same rule as the Master List (fetchSharingInfo): family-linked people
  // on the same number are not a problem.
  const sharing = mobile ? (await fetchSharingInfo([{ id: patient.id, name, mobile, gender: patient.gender }]))[patient.id] : undefined;
  const sharedMobile = sharing?.sharedMobile ?? false;
  const possibleDuplicate = sharing?.possibleDuplicate ?? false;

  return {
    incompleteName,
    partialCard,
    unconfirmedNumber,
    missingMobile,
    missingCard,
    sharedMobile,
    possibleDuplicate,
    peers: sharing?.peers ?? [],
    hasAny: incompleteName || partialCard || unconfirmedNumber || missingMobile || missingCard || sharedMobile || possibleDuplicate,
  };
}

// ---------- Patient Documents (general staff upload — follow-up notes, new case notes, reports) ----------
// Lets Dr. Yadav keep writing on paper; any staff with access to this
// screen just photographs the page against the right patient. Reuses the
// same compress + scan-enhance + upload-timeout pipeline as case-taking
// photos, so this needs no separate tuning.
export const DOC_TYPES = ["Follow-up Notes", "New Case Notes", "Recase Paper", "Lab Report", "Payment Screenshot", "Other"] as const;
export type DocType = (typeof DOC_TYPES)[number];
// Button text in the upload form, and the word each kind carries in its name
// (same words as public.patient_doc_kind_label, 0115b) — every kind is
// numbered on its own: "B-42-78 21/11/26 FOLLOW-UP (1)", "… PAYMENT (1)".
export const DOC_TYPE_LABEL: Record<DocType, string> = {
  "Follow-up Notes": "Follow-up Paper",
  "New Case Notes": "Case Paper (Naya)",
  "Recase Paper": "Recase Paper",
  "Lab Report": "Lab Report",
  "Payment Screenshot": "Payment Screenshot",
  Other: "Other",
};
export const DOC_KIND_WORD: Record<DocType, string> = {
  "Follow-up Notes": "FOLLOW-UP",
  "New Case Notes": "CASE PAPER",
  "Recase Paper": "RECASE",
  "Lab Report": "REPORT",
  "Payment Screenshot": "PAYMENT",
  Other: "OTHER",
};

export interface PatientDocument {
  id: string;
  patient_id: string;
  doc_type: string;
  photo_url: string;
  note: string | null;
  uploaded_by: string | null;
  created_at: string;
  // 0115 (21 Nov 2026): the paper's date and the name the database gives it,
  // e.g. "B-42-78 21/11/26 (3)". Null on older uploads.
  paper_date?: string | null;
  seq?: number | null;
  title?: string | null;
}

// Readable name of an uploaded paper; older uploads (before names) fall back
// to type + upload date.
export function documentName(d: PatientDocument): string {
  if (d.title) return d.title;
  return `${d.doc_type} ${new Date(d.created_at).toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "2-digit" })}`;
}

// What the next uploaded paper of this patient on this date will be called —
// the upload form shows it before anything is saved.
export async function fetchDocNamePreview(patientId: string, paperDate: string, docType: DocType): Promise<{ card: string; nextSeq: number }> {
  const [p, d] = await Promise.all([
    supabase.from("patients").select("card_series, card_register, card_number, patient_code").eq("id", patientId).maybeSingle(),
    supabase.from("patient_documents").select("seq").eq("patient_id", patientId).eq("paper_date", paperDate).eq("doc_type", docType).order("seq", { ascending: false }).limit(1),
  ]);
  const r: any = p.data ?? {};
  const card = [r.card_series, r.card_register || null, r.card_number].filter(Boolean).join("-") || String(r.patient_code ?? "").replace(/^YHC-/, "SYS-");
  const top = (d.data?.[0] as any)?.seq ?? 0;
  return { card, nextSeq: top + 1 };
}

// ---------- Card Number Bharo (19 Dec 2026) ----------
// Patients with no card number at all (series or number empty). Data
// Quality's "Adhoora card" check only flags half-filled cards, so these
// were invisible (196 on 19 Dec, 99 of them registered in the app).
export interface NoCardPatient { id: string; name: string; mobile: string | null; created_at: string; imported_batch: string | null }
export async function fetchPatientsWithoutCard(): Promise<NoCardPatient[]> {
  const { data, error } = await supabase
    .from("patients")
    .select("id, name, mobile, created_at, imported_batch")
    .eq("is_deleted", false)
    .or("card_series.is.null,card_number.is.null")
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error) throw dataLoadError(error);
  return (data ?? []) as NoCardPatient[];
}

// ---------- Register Upload (19 Dec 2026, Dr. Yadav) ----------
// Staff take one physical card register (e.g. B-82) and photograph every
// patient's papers in card order. One row per card number 1..highest, with
// how many documents that patient already has; numbers with no patient in
// the app come back with patient = null. Mobile shown next to the name
// (owner ask, 19 Dec 2026).
export interface RegisterUploadRow {
  number: string; // "01", "02", …
  /** nowCard: set when this paper belongs to a patient who has since got a
   * new card (the old number is in patients.old_cards). */
  patient: { id: string; name: string; mobile?: string | null; nowCard?: string | null } | null;
  docs: number;
  lastDocAt: string | null;
}

export async function fetchRegisterForUpload(series: string, register: string): Promise<RegisterUploadRow[]> {
  const s = series.trim().toUpperCase();
  const n = Number(register.trim());
  if (!s || !Number.isFinite(n) || n <= 0) return [];
  // Registers are stored two-digit ("04", "82"); "4", "04", "004" all mean 04.
  const r = String(n).padStart(2, "0");
  // Patients get a new card every 7–8 years; the old number stays in
  // old_cards ("B-04-39"). An old register's paper must still find them.
  const oldKeys = Array.from({ length: 200 }, (_, i) => `${s}-${r}-${String(i + 1).padStart(2, "0")}`);
  const [cur, old] = await Promise.all([
    supabase.from("patients").select("id, name, mobile, card_number").eq("is_deleted", false).eq("card_series", s).eq("card_register", r).limit(500),
    supabase.from("patients").select("id, name, mobile, card_series, card_register, card_number, old_cards").eq("is_deleted", false).overlaps("old_cards", oldKeys).limit(500),
  ]);
  if (cur.error) throw dataLoadError(cur.error);
  if (old.error) throw dataLoadError(old.error);
  const list = ((cur.data ?? []) as { id: string; name: string; mobile: string | null; card_number: string | null }[]).map((p) => ({ ...p, nowCard: null as string | null }));
  const prefix = `${s}-${r}-`;
  for (const p of (old.data ?? []) as any[]) {
    for (const oc of (p.old_cards ?? []) as string[]) {
      if (!oc.startsWith(prefix)) continue;
      list.push({ id: p.id, name: p.name, mobile: p.mobile ?? null, card_number: oc.slice(prefix.length), nowCard: formatCardNumber(p.card_series, p.card_register, p.card_number) });
    }
  }
  const ids = list.map((p) => p.id);
  const counts = new Map<string, { n: number; last: string | null }>();
  for (let i = 0; i < ids.length; i += 150) {
    const { data: docs, error: dErr } = await supabase
      .from("patient_documents")
      .select("patient_id, created_at")
      .in("patient_id", ids.slice(i, i + 150))
      .limit(5000);
    if (dErr) throw dataLoadError(dErr);
    for (const d of (docs ?? []) as any[]) {
      const c = counts.get(d.patient_id) ?? { n: 0, last: null };
      c.n++;
      if (d.created_at && (!c.last || d.created_at > c.last)) c.last = d.created_at;
      counts.set(d.patient_id, c);
    }
  }
  // Numbers may carry a letter ("30A", "30B" share one paper slot), so
  // order and gaps go by the leading digits; the label stays as stored.
  const byNumber = new Map<number, typeof list>();
  const odd: typeof list = [];
  let max = 0;
  for (const p of list) {
    const m = /^(\d+)/.exec((p.card_number ?? "").trim());
    const n = m ? Number(m[1]) : NaN;
    if (!Number.isFinite(n) || n <= 0) { odd.push(p); continue; }
    max = Math.max(max, n);
    (byNumber.get(n) ?? byNumber.set(n, []).get(n)!).push(p);
  }
  const label = (raw: string | null, n: number) => (/^\d+$/.test(raw ?? "") ? String(n).padStart(2, "0") : `${String(n).padStart(2, "0")}${(raw ?? "").replace(/^\d+/, "")}`);
  const row = (p: (typeof list)[number], num: string): RegisterUploadRow => {
    const c = counts.get(p.id);
    return { number: num, patient: { id: p.id, name: p.name, mobile: p.mobile, nowCard: p.nowCard }, docs: c?.n ?? 0, lastDocAt: c?.last ?? null };
  };
  const rows: RegisterUploadRow[] = [];
  for (let n = 1; n <= max; n++) {
    const hits = (byNumber.get(n) ?? []).sort((a, b) => (a.card_number ?? "").localeCompare(b.card_number ?? ""));
    if (hits.length === 0) rows.push({ number: String(n).padStart(2, "0"), patient: null, docs: 0, lastDocAt: null });
    for (const p of hits) rows.push(row(p, label(p.card_number, n)));
  }
  for (const p of odd) rows.push(row(p, p.card_number ?? "?"));
  return rows;
}

// Register Upload "Patient jodo" (19 Dec 2026, Dr. Yadav): a paper in the
// register whose card number has no patient in the app. Creates just the
// patient (no visit — it is an old file), on that exact card, marked
// imported_batch REGISTER_UPLOAD so it is never counted as a new app
// registration. Refuses a card that is already taken.
export async function createPatientFromRegister(input: {
  series: string; register: string; number: string;
  name: string; mobile?: string | null; gender?: "Male" | "Female" | null;
}): Promise<{ success: boolean; error: string | null; patientId: string | null }> {
  const c = normalizeCardParts(input.series, input.register, input.number);
  if (!c.series || !c.number || !c.register) return { success: false, error: "Card number poora nahi hai", patientId: null };
  const name = input.name.trim();
  if (!name) return { success: false, error: "Naam likho", patientId: null };
  const mobile = (input.mobile ?? "").replace(/\D/g, "").slice(-10);
  if (input.mobile && mobile.length !== 10) return { success: false, error: "Mobile 10 ank ka hona chahiye (ya khaali chhodo)", patientId: null };
  if (await isDuplicateCardNumber(c.series, c.register, c.number)) {
    return { success: false, error: `${c.series}-${c.register}-${c.number} pe pehle se patient hai — list refresh karo`, patientId: null };
  }
  const code = await nextPatientCode();
  const { data, error } = await supabase
    .from("patients")
    .insert({
      patient_code: code,
      name,
      mobile,
      gender: input.gender ?? null,
      card_series: c.series,
      card_register: c.register,
      card_number: c.number,
      imported_batch: `REGISTER_UPLOAD_${today()}`,
      lifetime_visits: 0,
    })
    .select("id")
    .single();
  if (error) return { success: false, error: error.message, patientId: null };
  return { success: true, error: null, patientId: data.id as string };
}

export async function uploadPatientDocument(
  patientId: string,
  docType: DocType,
  file: File,
  note?: string,
  uploadedBy?: string,
  paperDate?: string,
) {
  try {
    const compressed = await compressImageForUpload(file, { documentMode: true });
    const ext = compressed.name.split(".").pop() || "jpg";
    // the paper date leads the stored file name too, so a backup copy sorts by day
    const path = `${patientId}/${paperDate ? `${paperDate}_` : ""}${Date.now()}.${ext}`;
    const { error: upErr } = await withTimeout(
      supabase.storage.from("patient-documents").upload(path, compressed, { upsert: true }),
      25_000,
      "Document upload",
    );
    if (upErr) return { success: false, error: upErr.message };
    // Phase 1 #15 — same backup queue as uploadCasePhoto above.
    supabase.from("storage_backup_queue").insert({ bucket: "patient-documents", path }).then(({ error: qErr }) => {
      if (qErr) console.error("storage_backup_queue enqueue failed:", qErr.message);
    });
    // 04 Aug 2026 fix: same reasoning as uploadCasePhoto above — store the
    // raw path, not a getPublicUrl() result the Private bucket can't
    // actually serve. resolveDocUrl() (used by every reader) already
    // handles a bare path.
    const { data, error } = await supabase
      .from("patient_documents")
      .insert({
        patient_id: patientId,
        doc_type: docType,
        photo_url: path,
        note: note?.trim() || null,
        uploaded_by: uploadedBy || null,
        paper_date: paperDate || null,
      })
      .select("id, title")
      .single();
    if (error) return { success: false, error: error.message, id: null };
    // id added (25 Sep 2026) for the Call Desk's payment-screenshot flow,
    // which needs to link the uploaded doc to an online_followup_requests
    // row — existing callers only ever read .success/.error, so this is
    // additive.
    return { success: true, error: null, id: data?.id as string | null, title: (data as any)?.title as string | null };
  } catch (e: any) {
    return { success: false, error: e?.message ?? "Upload failed", id: null };
  }
}

// ---------- Patient Photo / DP (18 Sep 2026) ----------
// A patient's own profile picture — distinct from patient_documents (scanned
// paper) and visits.case_photo_url (case-taking photos). Reuses the same
// patient-documents bucket (already private + image-only since RF-19) under
// a fixed `<patientId>/profile-photo.<ext>` path with upsert:true, so
// re-uploading always replaces the old one instead of accumulating photos.
// Deliberately optional everywhere it's offered (registration, profile) —
// a skipped or failed upload must never block patient creation or any
// other flow, so callers always treat this as best-effort.
export async function uploadPatientPhoto(patientId: string, file: File): Promise<{ success: boolean; error: string | null }> {
  try {
    const compressed = await compressImageForUpload(file, { maxDim: 800, quality: 0.8 });
    const ext = compressed.name.split(".").pop() || "jpg";
    const path = `${patientId}/profile-photo.${ext}`;
    const { error: upErr } = await withTimeout(
      supabase.storage.from("patient-documents").upload(path, compressed, { upsert: true }),
      25_000,
      "Photo upload",
    );
    if (upErr) return { success: false, error: upErr.message };
    supabase.from("storage_backup_queue").insert({ bucket: "patient-documents", path }).then(({ error: qErr }) => {
      if (qErr) console.error("storage_backup_queue enqueue failed:", qErr.message);
    });
    const { error } = await supabase.from("patients").update({ photo_url: path }).eq("id", patientId);
    if (error) return { success: false, error: error.message };
    return { success: true, error: null };
  } catch (e: any) {
    return { success: false, error: e?.message ?? "Upload failed" };
  }
}

export async function fetchPatientDocuments(patientId: string): Promise<PatientDocument[]> {
  const { data, error } = await supabase
    .from("patient_documents")
    .select("*")
    .eq("patient_id", patientId)
    .order("created_at", { ascending: false });
  if (error) throw dataLoadError(error);
  // newest paper date first, and within a day in upload order (1, 2, 3 …)
  return ((data ?? []) as PatientDocument[]).sort((a, b) => {
    const da = a.paper_date ?? a.created_at.slice(0, 10);
    const dbb = b.paper_date ?? b.created_at.slice(0, 10);
    if (da !== dbb) return da < dbb ? 1 : -1;
    if (a.seq != null && b.seq != null) return a.seq - b.seq;
    return a.created_at < b.created_at ? 1 : -1;
  });
}

export async function deletePatientDocument(id: string) {
  return softDeleteRow("patient_documents", id);
}

// Visits typed in on `date` but dated earlier ("Purani Tareekh Se Entry")
// — these never show in that day's queue or summary, so Owner had no way
// to see what Reception back-entered (22 Oct 2026). `alreadyExisted`
// flags a backfill for a patient+day the app already had.
export interface BackfilledEntry {
  id: string;
  visit_date: string;
  created_at: string;
  patient_id: string;
  patient_name: string;
  alreadyExisted: boolean;
}
export async function fetchBackfilledEntries(date: string): Promise<BackfilledEntry[]> {
  const { data, error } = await supabase
    .from("visits")
    .select("id, visit_date, created_at, patient_id, patient:patients(name)")
    .eq("is_deleted", false)
    .gte("created_at", istDayStart(date))
    .lte("created_at", istDayEnd(date))
    .lt("visit_date", date)
    .order("visit_date", { ascending: true })
    .order("created_at", { ascending: true })
    .limit(1000);
  if (error) throw dataLoadError(error);
  const rows = (data ?? []) as any[];
  if (rows.length === 0) return [];
  const patientIds = Array.from(new Set(rows.map((r) => r.patient_id)));
  const earlier = new Set<string>();
  for (let i = 0; i < patientIds.length; i += 300) {
    const { data: others, error: e2 } = await supabase
      .from("visits")
      .select("id, patient_id, visit_date, created_at")
      .in("patient_id", patientIds.slice(i, i + 300))
      .eq("is_deleted", false)
      .lt("created_at", istDayStart(date));
    if (e2) throw dataLoadError(e2);
    for (const o of others ?? []) earlier.add(`${o.patient_id}|${o.visit_date}`);
  }
  return rows.map((r) => ({
    id: r.id,
    visit_date: r.visit_date,
    created_at: r.created_at,
    patient_id: r.patient_id,
    patient_name: r.patient?.name ?? "—",
    alreadyExisted: earlier.has(`${r.patient_id}|${r.visit_date}`),
  }));
}

// Back-dated entries saved with no payment at all (see migration 0100):
// the app-entered visits whose visit_date is before the day they were
// entered and that have no payment row. Newest visit date first.
export interface BackfillPayRow {
  visit_id: string;
  visit_date: string;
  entered_on: string;
  branch: string;
  patient_id: string;
  patient_name: string;
  card: string | null;
  patient_code: string | null;
  isNewPatient: boolean;
}
export async function fetchBackfilledWithoutPayment(): Promise<BackfillPayRow[]> {
  const { data, error } = await supabase
    .from("visits")
    .select("id, visit_date, created_at, branch, patient_id, patient:patients(name, card_series, card_register, card_number, patient_code, lifetime_visits)")
    .eq("is_deleted", false)
    .is("imported_batch", null)
    .lt("visit_date", today())
    .order("visit_date", { ascending: false })
    .order("created_at", { ascending: true })
    .limit(1000);
  if (error) throw dataLoadError(error);
  const rows = ((data ?? []) as any[]).filter((r) => istDateOf(r.created_at) > r.visit_date);
  if (rows.length === 0) return [];
  const paid = new Set<string>();
  const ids = rows.map((r) => r.id as string);
  for (let i = 0; i < ids.length; i += 200) {
    const { data: pays, error: e2 } = await supabase
      .from("payments").select("visit_id").eq("is_deleted", false).in("visit_id", ids.slice(i, i + 200));
    if (e2) throw dataLoadError(e2);
    for (const p of pays ?? []) paid.add((p as any).visit_id);
  }
  return rows
    .filter((r) => !paid.has(r.id))
    .map((r) => ({
      visit_id: r.id,
      visit_date: r.visit_date,
      entered_on: istDateOf(r.created_at),
      branch: r.branch,
      patient_id: r.patient_id,
      patient_name: r.patient?.name ?? "—",
      card: formatCardNumber(r.patient?.card_series, r.patient?.card_register, r.patient?.card_number),
      patient_code: r.patient?.patient_code ?? null,
      isNewPatient: (r.patient?.lifetime_visits ?? 1) <= 1,
    }));
}

export async function recordBackfillPayment(visitId: string, amount: number, mode: string, notes?: string, keepPending = false) {
  const { error } = await supabase.rpc("record_backfill_payment", {
    p_visit_id: visitId, p_amount: amount, p_mode: mode, p_notes: notes ?? null, p_keep_pending: keepPending,
  });
  return { success: !error, error: error?.message ?? null };
}

// Advance payment (0101): money taken before the consultation. The visit
// keeps whatever stage it is in; the Pay screen later deducts the advance.
export async function recordAdvancePayment(visitId: string, amount: number, mode: string, notes?: string) {
  const { error } = await supabase.rpc("record_advance_payment", {
    p_visit_id: visitId, p_amount: amount, p_mode: mode, p_notes: notes ?? null,
  });
  return { success: !error, error: error?.message ?? null };
}

/** Advance already paid per visit: visit id -> rupees. */
/** Money already received on a visit that is NOT an advance (e.g. the
 * online bundle taken at registration). QA bug PAY-021, 16 Dec 2026. */
export async function fetchPaidOnVisit(visitId: string): Promise<number> {
  const { data, error } = await supabase
    .from("payments")
    .select("amount_received")
    .eq("visit_id", visitId)
    .eq("is_deleted", false)
    .eq("is_advance", false);
  if (error) throw dataLoadError(error);
  return (data ?? []).reduce((sum, r: any) => sum + Number(r.amount_received ?? 0), 0);
}

export async function fetchAdvanceByVisit(visitIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const ids = Array.from(new Set(visitIds.filter(Boolean)));
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from("payments")
      .select("visit_id, amount_received")
      .eq("is_advance", true)
      .eq("is_deleted", false)
      .in("visit_id", ids.slice(i, i + 200));
    if (error) throw dataLoadError(error);
    for (const r of data ?? []) out.set((r as any).visit_id, (out.get((r as any).visit_id) ?? 0) + Number((r as any).amount_received ?? 0));
  }
  return out;
}

export async function fetchDaySummary(branch?: string, date?: string) {
  const t = date || today();
  let visQ = supabase.from("visits").select("id,patient_id,visit_status,branch,visit_type").eq("visit_date", t);
  // Payments joined to their visit's real visit_date, not the payment
  // row's own created_at (import-insert timestamp) — same bug class as
  // owner_totals/doctor_totals/report_totals/week_revenue, found live 23
  // Sep 2026 on this exact screen: a same-morning bulk import inflated
  // "today's revenue" to ~₹45L instead of the real day's collections,
  // since every one of that import's payments has created_at = today.
  let payQ = supabase
    .from("payments")
    .select("id,visit_id,amount_received,amount_charged,balance_due,branch,payment_mode,visits!inner(visit_date)")
    .eq("visits.visit_date", t);
  if (branch) {
    visQ = visQ.eq("branch", branch);
    payQ = payQ.eq("branch", branch);
  }
  const [visRes, payRes] = await Promise.all([visQ, payQ]);
  // Was `visRes.data ?? []` / `payRes.data ?? []` with the error never
  // checked — on a real DB error this silently rendered a fabricated
  // "₹0 revenue, 0 patients" day on the one screen whose whole job is
  // reconciling the day's actual cash. Both queries must throw now, like
  // every other read in this file is supposed to (see the file-level
  // policy at the top of db.ts).
  if (visRes.error) throw dataLoadError(visRes.error);
  if (payRes.error) throw dataLoadError(payRes.error);
  const visits = visRes.data ?? [];
  const pays = payRes.data ?? [];
  const patientIds = visits.map((v: any) => v.patient_id).filter(Boolean);
  let newCount = 0;
  let followupCount = 0;
  // Walk-in vs Online split (Part F, 25 Sep 2026, Dr. Yadav's "token count
  // ko detail me thik karo sab include karke") — same New/Follow-up
  // classification below, cross-referenced with each visit's own
  // visit_type (VIDEO = online, everything else = walk-in).
  let newWalkIn = 0, newOnline = 0, followupWalkIn = 0, followupOnline = 0;
  if (patientIds.length) {
    // "New today" = today is this patient's EARLIEST visit, not
    // patients.created_at (a bulk-imported patient's created_at is
    // "whenever the import ran," not their real first-visit date — same
    // bug class as above, found on this same screen).
    const { data: allVisits, error: avError } = await supabase
      .from("visits")
      .select("patient_id,visit_date")
      .in("patient_id", patientIds);
    if (avError) throw dataLoadError(avError);
    const firstVisitByPatient = new Map<string, string>();
    for (const v of (allVisits ?? []) as any[]) {
      const existing = firstVisitByPatient.get(v.patient_id);
      if (!existing || v.visit_date < existing) firstVisitByPatient.set(v.patient_id, v.visit_date);
    }
    for (const v of visits as any[]) {
      const isNew = firstVisitByPatient.get(v.patient_id) === t;
      const isOnline = (v.visit_type ?? "").toUpperCase() === "VIDEO";
      if (isNew) { newCount++; if (isOnline) newOnline++; else newWalkIn++; }
      else { followupCount++; if (isOnline) followupOnline++; else followupWalkIn++; }
    }
  }
  // Complaints + Online Follow-up rough/confirmed counts (Part F) — plain
  // client-side counts, same style as everything else on this screen, no
  // RPC needed. onlineFollowupAwaitingPayment IS the "rough list" size Dr.
  // Yadav wants visible to both Reception and Owner.
  // Branch-scoped like visQ/payQ above — online_followup_requests has its
  // own branch column, so a branch-filtered call to this function must
  // filter these two counts too, not just count every branch's requests.
  let awaitingQ = supabase.from("online_followup_requests").select("id", { count: "exact", head: true }).eq("status", "AWAITING_PAYMENT");
  let confirmedTodayQ = supabase.from("online_followup_requests").select("id", { count: "exact", head: true }).eq("status", "CONFIRMED").gte("confirmed_at", `${t}T00:00:00`).lt("confirmed_at", `${t}T23:59:59.999`);
  if (branch) {
    awaitingQ = awaitingQ.eq("branch", branch);
    confirmedTodayQ = confirmedTodayQ.eq("branch", branch);
  }
  const [complaintsTodayRes, openComplaints, awaitingRes, confirmedTodayRes] = await Promise.all([
    supabase.from("patient_interactions").select("id", { count: "exact", head: true }).eq("type", "COMPLAINT").gte("created_at", `${t}T00:00:00`).lt("created_at", `${t}T23:59:59.999`),
    fetchOpenComplaints(),
    awaitingQ,
    confirmedTodayQ,
  ]);
  const complaintsLoggedToday = complaintsTodayRes.count ?? 0;
  const complaintsOpenTotal = openComplaints.length;
  const onlineFollowupAwaitingPayment = awaitingRes.count ?? 0;
  const onlineFollowupConfirmedToday = confirmedTodayRes.count ?? 0;
  const revenue = pays.reduce((s, r: any) => s + Number(r.amount_received ?? 0), 0);
  const outstanding = pays.reduce((s, r: any) => s + Number(r.balance_due ?? 0), 0);
  // Was fixed cash/upi/card/other fields — 10 Aug 2026, replaced with a
  // dynamic per-mode breakdown (see fetchModeBreakdown) so a payment split
  // across multiple modes, or a newly-added Owner mode, both show up
  // correctly instead of falling into an undifferentiated "other" bucket.
  const byMode = await fetchModeBreakdown(pays.map((r: any) => r.id));
  // "Completed today" = visits actually paid off today (balance hit 0
  // today), whether that visit was registered today or carried over from
  // an earlier day. Counting only visits.visit_status === "DONE" AND
  // visit_date === today would miss the exact carried-over case this
  // audit flagged (case taken days ago, finally settled today).
  const doneToday = new Set(pays.filter((r: any) => r.balance_due === 0).map((r: any) => r.visit_id)).size;
  return {
    totalPatients: visits.length,
    newPatients: newCount,
    followupPatients: followupCount,
    newWalkIn,
    newOnline,
    followupWalkIn,
    followupOnline,
    complaintsLoggedToday,
    complaintsOpenTotal,
    onlineFollowupAwaitingPayment,
    onlineFollowupConfirmedToday,
    done: doneToday,
    waiting: visits.filter((v: any) => ["REGISTERED", "CASE_TAKING", "WAITING", "WAITING_DOCTOR"].includes(v.visit_status)).length,
    pendingPayments: visits.filter((v: any) => v.visit_status === "PAYMENT").length,
    revenue,
    outstanding,
    byMode,
    bajaj: visits.filter((v: any) => v.branch === "BAJAJ_NAGAR").length,
    jagat: visits.filter((v: any) => v.branch === "JAGATPURA").length,
  };
}

// Single source of truth for the two branch enum keys — was duplicated
// as slightly different local arrays (some enum-keyed, some display-
// label-keyed) across appointments.tsx, register.tsx, pharmacy.inventory
// .tsx, owner.reports.tsx, pharmacy.master.tsx, owner.import.tsx.
export const BRANCH_KEYS = ["BAJAJ_NAGAR", "JAGATPURA"] as const;

export function branchLabel(b: string | null | undefined): string {
  if (b === "BAJAJ_NAGAR") return "Bajaj Nagar";
  if (b === "JAGATPURA") return "Jagatpura";
  return b ?? "";
}

// Display-label counterpart of BRANCH_KEYS — for the several files that
// just needed ["Bajaj Nagar", "Jagatpura"] for a button/filter row, not
// the enum keys themselves.
export const BRANCH_LABELS = BRANCH_KEYS.map(branchLabel);

// Defensive normalizer for wherever a branch value might have drifted
// into the human-readable LABEL format ("Bajaj Nagar") instead of the KEY
// format ("BAJAJ_NAGAR") every branch-scoped filter (.eq("branch", ...))
// actually needs. Found live 22 Sep 2026: the Add/Edit Staff form saved
// users.branch as the label — every non-Owner staff login's own branch
// mismatched every visit/patient's branch key, so Reception/Pharmacy/
// Case-Taking/Prescribing queues were silently empty for real logins (an
// Owner testing via "View As" never caught it, since the Owner's own
// account happened to already be in the correct key format). The staff
// form and existing live data are both fixed at the source now — this is
// belt-and-suspenders so the same silent-empty-queue failure mode can't
// come back from some other write path.
export function normalizeBranchKey(raw: string | null | undefined): "" | "BAJAJ_NAGAR" | "JAGATPURA" {
  const key = (raw ?? "").trim().toUpperCase().replace(/\s+/g, "_");
  return key === "BAJAJ_NAGAR" || key === "JAGATPURA" ? key : "";
}

export function statusLabel(s: string): string {
  const map: Record<string, string> = {
    REGISTERED: "Waiting",
    CASE_TAKING: "Case Taking",
    WAITING: "Waiting",
    WAITING_DOCTOR: "Waiting",
    PRESCRIBED: "Prescribed",
    PHARMACY: "Pharmacy",
    PAYMENT: "Pay Due",
    DONE: "Done",
  };
  return map[s] ?? s;
}

// Same convention markDispensed()/dispense_visit_atomic already use to
// decrement inventory (Dr. Yadav's own words, an earlier session: exact
// drops aren't fixed, staff already eyeballs the physical bottle — this
// is approximate by design, not a precise dose). Surfacing it as text on
// the Pharmacy dispense screen so it's not tribal knowledge for whoever's
// on shift that day.
export function dispenseQuantityLabel(isSlx: boolean): string {
  return isSlx ? "SLX — 4 dram (poori 45ml bottle)" : "Drops — 0.5 dram";
}

export function maskMobile(m: string | null | undefined): string {
  if (!m) return "";
  const s = String(m);
  if (s.length < 6) return s;
  return s.slice(0, 2) + "XXXX" + s.slice(-4);
}


// ─── WhatsApp Delivery Dashboard (Phase 3 #26, 01 Aug 2026) ────────────────
// Reads whatsapp_log / wa_consent_log — see migration 0019. Both tables are
// written server-side only (edge functions + the wa_consent trigger), never
// from the frontend, so there is no corresponding write function here.

export interface WhatsAppLogEntry {
  id: string;
  patient_id: string | null;
  campaign_name: string;
  destination: string | null;
  status: "sent" | "failed" | "skipped_consent" | "skipped_disabled" | "skipped_cap";
  error_message: string | null;
  created_at: string;
  patient?: { name: string; patient_code?: string | null; card_series?: string | null; card_register?: string | null; card_number?: string | null } | null;
}

// ─── WhatsApp master/module switches + daily caps (10 Aug 2026) ────────────
// Requested by Dr. Yadav ahead of a large historical-data import: stay
// fully automatic day to day, but be able to instantly pause everything (or
// just one campaign) during testing, cap per-day sends per campaign to
// control AiSensy cost, and snap back to full-automatic in one action — with
// every skip visible on the dashboard, never silent. The actual gate check
// lives inline in each of the 5 sending Edge Functions (send-whatsapp +
// the 4 crons) — see their "NOTE ON INLINED HELPERS" comments — this is
// just the Owner-facing read/write side of the same `whatsapp_controls`
// settings key those functions read.
// 21 Sep 2026 — birthday_wish/anniversary_wish/delivery_update are lowercase
// (WhatsApp/AiSensy template names only accept lowercase alphanumeric +
// underscores — AiSensy's campaign-creation form enforces this directly).
// The other campaigns here were created earlier, before this was enforced,
// and are already live in uppercase — left as-is rather than renamed, since
// renaming a working campaign risks breaking it for no benefit.
// Lead WhatsApp flow (migration 0090): one AiSensy template each, sent by
// lead-flow-send. All start OFF; each is switched on only after AiSensy
// approves that template, and "full automatic" never switches them on.
export const LEAD_FLOW_CAMPAIGNS = [
  "LEAD_WELCOME_NERVOUS", "LEAD_WELCOME_SKIN", "LEAD_WELCOME_CHILDREN", "LEAD_WELCOME_DIGESTIVE",
  "LEAD_WELCOME_RESPIRATORY", "LEAD_WELCOME_HOMEOPATHY_DIRECT", "LEAD_WELCOME_MEN", "LEAD_WELCOME_RENAL",
  "LEAD_WELCOME_JOINT_BONE", "LEAD_WELCOME_CANCER", "LEAD_WELCOME_GENERAL",
  "LEAD_STEP_DURATION", "LEAD_STEP_TREATMENT", "LEAD_STEP_CONSULT",
  "LEAD_REPLY_CLINIC", "LEAD_REPLY_VIDEO", "LEAD_REPLY_DELIVERY", "LEAD_REPLY_CALL",
  "LEAD_REPLY_FEES", "LEAD_REPLY_TYPED", "LEAD_REPLY_STOP",
  "LEAD_NUDGE_1", "LEAD_NUDGE_2", "LEAD_NUDGE_3",
] as const;
const LEAD_FLOW_SET = new Set<string>(LEAD_FLOW_CAMPAIGNS);

export const WHATSAPP_CAMPAIGNS = [
  "REGISTRATION_CONFIRM",
  "APPOINTMENT_REMINDER",
  "FOLLOWUP_REMINDER",
  "birthday_wish",
  "anniversary_wish",
  "HOLIDAY_GREETING",
  "WINBACK",
  "delivery_update",
  ...LEAD_FLOW_CAMPAIGNS,
] as const;
export type WhatsAppCampaign = (typeof WHATSAPP_CAMPAIGNS)[number];

export interface WhatsAppModuleControl {
  enabled: boolean;
  dailyCap: number | null; // null = unlimited
}
export interface WhatsAppControls {
  masterEnabled: boolean;
  modules: Record<WhatsAppCampaign, WhatsAppModuleControl>;
}

export const DEFAULT_WHATSAPP_CONTROLS: WhatsAppControls = {
  masterEnabled: true,
  modules: Object.fromEntries(
    WHATSAPP_CAMPAIGNS.map((c) => [c, { enabled: !LEAD_FLOW_SET.has(c), dailyCap: null }]),
  ) as WhatsAppControls["modules"],
};

// Forecast — how many WhatsApp messages will actually go out, day by day,
// campaign by campaign, before the Owner turns the master switch back on.
// Only the due-date-driven campaigns can be forecast this way
// (REGISTRATION_CONFIRM/APPOINTMENT_REMINDER/delivery_update are
// triggered by a staff action that hasn't happened yet — there's no due
// date to compute from). The RPC mirrors each cron function's real
// send-eligibility logic (consent, dedup logs, active tiers/holidays)
// against live data, so this is a real count, not an estimate.
export interface WhatsAppForecastPatient { id: string; name: string; mobile: string; patient_code: string | null }
export interface WhatsAppForecastCampaign {
  key: "FOLLOWUP_REMINDER" | "WINBACK" | "HOLIDAY_GREETING" | "birthday_wish" | "anniversary_wish";
  per_day: { date: string; count: number; patients: WhatsAppForecastPatient[] }[];
}
export interface WhatsAppForecast {
  generated_at: string;
  days: string[];
  campaigns: WhatsAppForecastCampaign[];
}
export async function fetchWhatsAppForecast(days = 7): Promise<WhatsAppForecast> {
  const { data, error } = await supabase.rpc("whatsapp_forecast", { p_days: days });
  if (error) throw dataLoadError(error);
  return data as WhatsAppForecast;
}

// Shown alongside the forecast — if this is 0 (or very low), the forecast
// will read all-zero regardless of due dates, since every send path
// (cron functions and send-whatsapp alike) refuses to send without
// patients.wa_consent = true first. Without this number visible, an
// all-zero forecast looks like a bug instead of the real, separate fact
// that consent hasn't been captured yet.
export async function fetchWaConsentCount(): Promise<{ consented: number; total: number }> {
  const [{ count: consented, error: e1 }, { count: total, error: e2 }] = await Promise.all([
    supabase.from("patients").select("id", { count: "exact", head: true }).eq("is_deleted", false).eq("wa_consent", true),
    supabase.from("patients").select("id", { count: "exact", head: true }).eq("is_deleted", false),
  ]);
  if (e1 || e2) throw dataLoadError(e1 ?? e2);
  return { consented: consented ?? 0, total: total ?? 0 };
}

export async function fetchWhatsAppControls(): Promise<WhatsAppControls> {
  // A real read error here used to silently default to "everything
  // enabled" — the Owner's Control Centre would show WhatsApp as ON even
  // if it's actually off and the read just failed. Throw instead; the
  // "not configured yet" case below still correctly defaults to enabled
  // (matches send-whatsapp/index.ts's own default), but only when the
  // row genuinely doesn't exist, not when the read itself broke.
  const { data, error } = await supabase.from("settings").select("value").eq("key", "whatsapp_controls").maybeSingle();
  if (error) throw dataLoadError(error);
  if (!data?.value) return DEFAULT_WHATSAPP_CONTROLS;
  try {
    const parsed = JSON.parse(data.value);
    return {
      masterEnabled: parsed.masterEnabled ?? true,
      modules: {
        ...DEFAULT_WHATSAPP_CONTROLS.modules,
        ...(parsed.modules ?? {}),
      },
    };
  } catch {
    return DEFAULT_WHATSAPP_CONTROLS;
  }
}

export async function saveWhatsAppControls(controls: WhatsAppControls) {
  await upsertSetting("whatsapp_controls", JSON.stringify(controls));
}

// One-click return to "fully automatic" — master on, every module on, no
// caps — so pausing for a test/import doesn't turn into having to remember
// and manually re-toggle 7 separate switches afterward.
export async function resetWhatsAppToFullAutomatic() {
  // Lead-flow switches keep their current state: turning one on before its
  // template is approved just produces failed sends.
  const current = await fetchWhatsAppControls();
  const modules = { ...DEFAULT_WHATSAPP_CONTROLS.modules };
  for (const c of LEAD_FLOW_CAMPAIGNS) modules[c] = current.modules[c] ?? modules[c];
  await saveWhatsAppControls({ masterEnabled: true, modules });
}

// Photo / PDFs / YouTube ids the lead flow attaches (read by lead-flow-send
// from settings.lead_flow_config.assets). Files live in the public-media
// bucket because WhatsApp fetches them by URL.
export interface LeadFlowAssets {
  welcomeImageUrl?: string;
  defaultPdfUrl?: string;
  pdfByCategory?: Partial<Record<DiseaseCategory, string>>;
  videoIdByCategory?: Partial<Record<DiseaseCategory, string>>;
  playlistIdByCategory?: Partial<Record<DiseaseCategory, string>>;
}
export interface LeadFlowConfig {
  templates?: Record<string, unknown>;
  assets: LeadFlowAssets;
}

export async function fetchLeadFlowConfig(): Promise<LeadFlowConfig> {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "lead_flow_config").maybeSingle();
  if (error) throw dataLoadError(error);
  try {
    const parsed = data?.value ? JSON.parse(data.value) : {};
    return { ...parsed, assets: parsed.assets ?? {} };
  } catch {
    return { assets: {} };
  }
}

export async function saveLeadFlowAssets(assets: LeadFlowAssets) {
  const current = await fetchLeadFlowConfig();
  await upsertSetting("lead_flow_config", JSON.stringify({ ...current, assets }));
}

export async function uploadPublicMedia(file: File, prefix: string): Promise<string> {
  const ext = (file.name.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "");
  const path = `lead-flow/${prefix}-${Date.now()}.${ext}`;
  const { error } = await supabase.storage.from("public-media").upload(path, file, { contentType: file.type || undefined });
  if (error) throw error;
  return supabase.storage.from("public-media").getPublicUrl(path).data.publicUrl;
}

export async function fetchWhatsAppLog(opts?: {
  status?: "sent" | "failed" | "skipped_consent" | "skipped_disabled" | "skipped_cap";
  campaign?: string;
  limit?: number;
}): Promise<WhatsAppLogEntry[]> {
  let q = supabase
    .from("whatsapp_log")
    .select("id, patient_id, campaign_name, destination, status, error_message, created_at, patients(name, patient_code, card_series, card_register, card_number)")
    .order("created_at", { ascending: false })
    .limit(opts?.limit ?? 100);
  if (opts?.status) q = q.eq("status", opts.status);
  if (opts?.campaign) q = q.eq("campaign_name", opts.campaign);
  const { data, error } = await q;
  if (error) throw dataLoadError(error);
  return (data ?? []).map((r: any) => ({ ...r, patient: r.patients ?? null }));
}

export interface WhatsAppStats {
  sentToday: number;
  failedToday: number;
  skippedToday: number;
  // 10 Aug 2026 — split out from the generic "skipped" bucket so a paused
  // switch or a hit cap is visible as its own number, not lumped in with
  // no-consent skips (which mean something operationally different).
  disabledToday: number;
  cappedToday: number;
  sentWeek: number;
  failedWeek: number;
  skippedWeek: number;
  disabledWeek: number;
  cappedWeek: number;
  // sentToday specifically (not just week) is what the WhatsApp Controls
  // panel shows next to each module's cap input ("Aaj: 3/5 bheja") — the
  // whole point of Dr. Yadav's "cap ka mention nahi kiya" feedback (10 Aug
  // 2026) was that the cap and how close you are to it weren't visible
  // anywhere, only editable blind.
  byCampaign: { campaign_name: string; sent: number; sentToday: number; failed: number }[];
}

export async function fetchWhatsAppStats(): Promise<WhatsAppStats> {
  const empty: WhatsAppStats = {
    sentToday: 0, failedToday: 0, skippedToday: 0, disabledToday: 0, cappedToday: 0,
    sentWeek: 0, failedWeek: 0, skippedWeek: 0, disabledWeek: 0, cappedWeek: 0,
    byCampaign: [],
  };
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const weekStart = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  const { data, error } = await supabase
    .from("whatsapp_log")
    .select("status, campaign_name, created_at")
    .gte("created_at", weekStart.toISOString());
  if (error || !data) return empty;

  const todayISO = todayStart.toISOString();
  const stats = { ...empty };
  const campaignMap = new Map<string, { sent: number; sentToday: number; failed: number }>();

  for (const row of data as any[]) {
    const isToday = row.created_at >= todayISO;
    if (row.status === "sent") {
      stats.sentWeek++;
      if (isToday) stats.sentToday++;
    } else if (row.status === "failed") {
      stats.failedWeek++;
      if (isToday) stats.failedToday++;
    } else if (row.status === "skipped_consent") {
      stats.skippedWeek++;
      if (isToday) stats.skippedToday++;
    } else if (row.status === "skipped_disabled") {
      stats.disabledWeek++;
      if (isToday) stats.disabledToday++;
    } else if (row.status === "skipped_cap") {
      stats.cappedWeek++;
      if (isToday) stats.cappedToday++;
    }
    const c = campaignMap.get(row.campaign_name) ?? { sent: 0, sentToday: 0, failed: 0 };
    if (row.status === "sent") {
      c.sent++;
      if (isToday) c.sentToday++;
    }
    if (row.status === "failed") c.failed++;
    campaignMap.set(row.campaign_name, c);
  }

  stats.byCampaign = Array.from(campaignMap.entries())
    .map(([campaign_name, v]) => ({ campaign_name, ...v }))
    .sort((a, b) => b.sent + b.failed - (a.sent + a.failed));
  return stats;
}

export interface ConsentChange {
  id: string;
  patient_id: string;
  old_value: boolean | null;
  new_value: boolean;
  changed_at: string;
  patient?: { name: string; patient_code?: string | null; card_series?: string | null; card_register?: string | null; card_number?: string | null } | null;
}

export async function fetchRecentConsentChanges(limit = 20): Promise<ConsentChange[]> {
  const { data, error } = await supabase
    .from("wa_consent_log")
    .select("id, patient_id, old_value, new_value, changed_at, patients(name, patient_code, card_series, card_register, card_number)")
    .order("changed_at", { ascending: false })
    .limit(limit);
  if (error) throw dataLoadError(error);
  return (data ?? []).map((r: any) => ({ ...r, patient: r.patients ?? null }));
}

// ─── Full Audit Log (Phase 3 #23, 01 Aug 2026) ──────────────────────────────
// Reads the (extended) audit_log table — see migration 0020. Rows are
// written server-side only, by the generic DB trigger (plus the older,
// unrelated STOCK_ISSUE hand-written insert in reportStockIssue() above,
// which still uses the original action/table_name/record_id/new_value
// columns and is untouched). Owner-only — gated at the route level via
// AuthGate, same pattern as every other Owner-only screen (RF-15: this
// used to also cite "RLS is still off project-wide" as the reason — that
// was true when this comment was first written but RLS has since been
// turned on with real per-table policies, see §9 of the audit report;
// AuthGate is defense-in-depth on top of DB-level RLS, not the only gate).

export const AUDIT_TABLES = [
  "patients", "visits", "prescriptions", "payments", "settings",
  "users", "deliveries", "appointments", "leads", "followups", "inventory",
] as const;

export interface AuditLogEntry {
  id: string;
  table_name: string;
  record_id: string | null;
  action: string; // INSERT | UPDATE | DELETE | STOCK_ISSUE (legacy)
  actor_id: string | null;
  actor_role: string | null;
  old_data: Record<string, any> | null;
  new_data: Record<string, any> | null;
  new_value: string | null; // legacy STOCK_ISSUE note — unrelated to old_data/new_data
  created_at: string;
  users?: { name: string; role: string } | null;
}

export async function fetchAuditLog(opts?: {
  table?: string;
  action?: string;
  recordId?: string;
  limit?: number;
}): Promise<AuditLogEntry[]> {
  // audit_log has TWO foreign keys into users (actor_id and a legacy,
  // unused user_id) — a plain `users(name, role)` embed is ambiguous to
  // PostgREST (it can't guess which FK to join on) and fails every call.
  // Naming the constraint explicitly picks actor_id, the one this app
  // actually writes/reads. Found live 22 Sep 2026: Audit Log wasn't
  // loading at all after the bulk import grew the table.
  let q = supabase
    .from("audit_log")
    .select("*, users!audit_log_actor_id_fkey(name, role)")
    .order("created_at", { ascending: false })
    .limit(opts?.limit ?? 150);
  if (opts?.table) q = q.eq("table_name", opts.table);
  if (opts?.action) q = q.eq("action", opts.action);
  if (opts?.recordId) q = q.eq("record_id", opts.recordId);
  const { data, error } = await q;
  if (error) throw dataLoadError(error);
  return (data ?? []) as unknown as AuditLogEntry[];
}

export interface AuditFieldDiff {
  field: string;
  before: unknown;
  after: unknown;
}

// UPDATE rows store the FULL old/new row (the decision was "full detail",
// not just a diff) — this just makes the dashboard readable by surfacing
// only the fields that actually changed, instead of dumping every column
// on every row (most columns don't change on a typical update).
export function diffAuditFields(entry: AuditLogEntry): AuditFieldDiff[] {
  if (!entry.old_data || !entry.new_data) return [];
  const keys = new Set([...Object.keys(entry.old_data), ...Object.keys(entry.new_data)]);
  const diffs: AuditFieldDiff[] = [];
  keys.forEach((k) => {
    const before = entry.old_data![k];
    const after = entry.new_data![k];
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      diffs.push({ field: k, before, after });
    }
  });
  return diffs;
}

// Best-effort human label for a row, since different audited tables have
// completely different shapes (a patient has a name, a payment doesn't).
export function auditRowLabel(entry: AuditLogEntry): string {
  const row = entry.new_data ?? entry.old_data ?? {};
  return (
    row.name ?? row.patient_code ?? row.key ?? row.token_number ??
    row.campaign_name ?? row.title ?? (row.amount != null ? `₹${row.amount}` : null) ??
    entry.record_id ?? "—"
  );
}

// ─── Clinical photo timeline (Aug 2026) ────────────────────────────────────
// The doctor used to have to hunt: case/tongue/report photos lived on the
// visit row of whichever visit they were taken in, and staff-uploaded
// documents lived in patient_documents. Nothing showed them together.
// This merges both sources for one patient into a single date-descending
// timeline, with short-lived signed URLs minted per item at read time
// (buckets are private — see resolveDocUrl).
export interface PhotoTimelineItem {
  id: string;
  url: string;
  label: string;
  date: string;
  note: string | null;
  source: "visit" | "document";
}

export async function fetchPatientPhotoTimeline(
  patientId: string,
  limitVisits = 40,
): Promise<PhotoTimelineItem[]> {
  const [visitsRes, docs] = await Promise.all([
    supabase
      .from("visits")
      .select("id,visit_date,chief_complaint,case_photo_url,tongue_photo_url,reports_photo_url,case_photo_urls,tongue_photo_urls,reports_photo_urls")
      .eq("patient_id", patientId)
      .order("visit_date", { ascending: false })
      .limit(limitVisits),
    fetchPatientDocuments(patientId),
  ]);

  const raw: { id: string; stored: string; bucket: "case-photos" | "patient-documents"; label: string; date: string; note: string | null; source: "visit" | "document" }[] = [];

  for (const v of (visitsRes.data ?? []) as any[]) {
    const kinds: [string, string[]][] = [
      ["Case paper", v.case_photo_urls?.length ? v.case_photo_urls : v.case_photo_url ? [v.case_photo_url] : []],
      ["Tongue", v.tongue_photo_urls?.length ? v.tongue_photo_urls : v.tongue_photo_url ? [v.tongue_photo_url] : []],
      ["Reports", v.reports_photo_urls?.length ? v.reports_photo_urls : v.reports_photo_url ? [v.reports_photo_url] : []],
    ];
    for (const [kindLabel, list] of kinds) for (const [i, stored] of list.entries()) {
      if (!stored) continue;
      const label = list.length > 1 ? `${kindLabel} ${i + 1}` : kindLabel;
      raw.push({
        id: `${v.id}-${label}`,
        stored,
        bucket: "case-photos",
        label,
        date: v.visit_date,
        note: v.chief_complaint ?? null,
        source: "visit",
      });
    }
  }

  for (const d of docs) {
    raw.push({
      id: d.id,
      stored: d.photo_url,
      bucket: "patient-documents",
      label: d.title ?? d.doc_type,
      date: d.paper_date ?? (d.created_at ?? "").slice(0, 10),
      note: d.note,
      source: "document",
    });
  }

  const resolved = await Promise.all(
    raw.map(async (r) => {
      const url = await resolveDocUrl(r.bucket, r.stored);
      return url ? ({ id: r.id, url, label: r.label, date: r.date, note: r.note, source: r.source } as PhotoTimelineItem) : null;
    }),
  );

  return resolved
    .filter((r): r is PhotoTimelineItem => !!r)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
