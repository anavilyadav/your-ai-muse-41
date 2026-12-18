// Kanha (AI) appointment requests (15 Dec 2026, Dr. Yadav).
//
// The AiSensy AI agent's Lead Qualification skill collects a new patient's
// details on WhatsApp and calls "Push to CRM" with them. AiSensy's dashboard
// points that push at this function. Every push becomes one row in
// public.ai_bot_requests (migration 0116), shown on the Leads page, where
// staff call the patient, fix the real time and press "Pakka karo".
//
// SENDS NOTHING TO THE PATIENT. Deliberately NOT external-lead-webhook: that one sends a
// welcome WhatsApp to every new lead, and this patient is already talking
// to the bot. The lead row gets last_inbound_at so lead-touch-sequencer
// never nudges it either.
//
// AUTH: static shared secret in the AI_BOT_WEBHOOK_SECRET edge function
// secret (a one-time Supabase Dashboard step, same as the other webhooks).
// Accepted as header x-bot-secret, query ?key=, or body.secret, because it
// was not known which of these AiSensy's push can set. Fail-closed when
// the secret is unset. verify_jwt is off: AiSensy is not a signed-in user.
//
// STAFF ALERT (15 Dec 2026): when a NEW request is saved, and when the
// AiSensy Human Handoff webhook calls this function with ?kind=handoff,
// every number in settings.ai_bot_staff_alert_numbers gets the approved
// utility template yhc_staff_alert through the YHC_STAFF_ALERT API
// campaign: "YHC alert: {{1}}. Patient: {{2}}. Details: {{3}}. ...".
// These go to clinic staff, not patients. 16 Dec 2026 (Dr. Yadav: "whatsapp
// abhi kisi ko mat bhejna", WhatsApp is off universally until everything is
// final and tested): staff alerts now ALSO obey the master switch
// whatsapp_controls.masterEnabled. When it is off (or unreadable) nothing is
// sent; a "skipped_disabled" row goes to whatsapp_log so it is visible.
// Module switches (patient campaigns) still do not apply to staff alerts.
//
// PAYLOAD: fields are found by key name anywhere in the JSON (keys are the
// attribute names set on the skill's questions). First real push, 15 Dec
// 2026, was flat: { name, phone, city, lead_stage, lead_qual_score,
// health_concern, patient_for, since_when, treatment_tried, visit_mode,
// preferred_slot }. The whole body is kept in raw_payload. NOTE: the
// Agent Studio sandbox test panel also pushes here for real.

import { createClient } from "npm:@supabase/supabase-js@2";

const MAX_PER_MINUTE = 30;

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// First non-empty string value whose key (case-insensitive) is one of
// `keys`, searching the whole object breadth-first. Also understands
// [{ key/name/label, value }] attribute lists.
function findValue(root: unknown, keys: string[]): string | null {
  const wanted = new Set(keys.map((k) => k.toLowerCase()));
  const queue: unknown[] = [root];
  let guard = 0;
  while (queue.length && guard++ < 5000) {
    const node = queue.shift();
    if (Array.isArray(node)) { queue.push(...node); continue; }
    if (!node || typeof node !== "object") continue;
    const obj = node as Record<string, unknown>;
    const label = obj.key ?? obj.name ?? obj.label ?? obj.attribute;
    if (typeof label === "string" && wanted.has(label.toLowerCase()) && obj.value != null && typeof obj.value !== "object") {
      const v = String(obj.value).trim();
      if (v) return v;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (wanted.has(k.toLowerCase()) && v != null && typeof v !== "object") {
        const s = String(v).trim();
        if (s) return s;
      }
    }
    for (const v of Object.values(obj)) if (v && typeof v === "object") queue.push(v);
  }
  return null;
}

function tenDigits(v: string | null): string | null {
  if (!v) return null;
  const d = v.replace(/\D/g, "");
  if (d.length < 10) return null;
  return d.slice(-10);
}

const cut = (v: string | null, n = 500) => (v == null ? null : v.slice(0, n));

// WhatsApp template parameters may not hold new lines, tabs or long runs
// of spaces.
const param = (v: string | null | undefined, n = 180) =>
  (v ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, n) || "-";

// Fail closed: any read problem counts as "off".
async function whatsappMasterOn(db: any): Promise<boolean> {
  const { data, error } = await db.from("settings").select("value").eq("key", "whatsapp_controls").maybeSingle();
  if (error || !data?.value) return false;
  try {
    return JSON.parse(data.value)?.masterEnabled === true;
  } catch {
    return false;
  }
}

async function sendStaffAlert(db: any, what: string, who: string, details: string) {
  const apiKey = Deno.env.get("AISENSY_API_KEY");
  const { data: row } = await db.from("settings").select("value").eq("key", "ai_bot_staff_alert_numbers").maybeSingle();
  const numbers = String(row?.value ?? "").split(/[,\s]+/).map((n) => n.replace(/\D/g, "").slice(-10)).filter((n) => n.length === 10);
  const masterOn = await whatsappMasterOn(db);
  for (const n of [...new Set(numbers)]) {
    const destination = `91${n}`;
    if (!masterOn) {
      await db.from("whatsapp_log").insert({ patient_id: null, campaign_name: "YHC_STAFF_ALERT", destination, status: "skipped_disabled", error_message: "WhatsApp master switch OFF — staff alert not sent" });
      continue;
    }
    if (!apiKey) {
      await db.from("whatsapp_log").insert({ patient_id: null, campaign_name: "YHC_STAFF_ALERT", destination, status: "failed", error_message: "AISENSY_API_KEY not configured" });
      continue;
    }
    try {
      const res = await fetch("https://backend.aisensy.com/campaign/t1/api/v2", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey,
          campaignName: "YHC_STAFF_ALERT",
          destination,
          userName: "YHC Staff",
          source: "YHC-OS",
          templateParams: [param(what, 80), param(who, 120), param(details, 300)],
        }),
      });
      const data = await res.json().catch(() => ({}));
      await db.from("whatsapp_log").insert({
        patient_id: null,
        campaign_name: "YHC_STAFF_ALERT",
        destination,
        status: res.ok ? "sent" : "failed",
        error_message: res.ok ? null : (data?.message ?? "AiSensy send failed"),
        provider_response: data,
      });
    } catch (e) {
      await db.from("whatsapp_log").insert({ patient_id: null, campaign_name: "YHC_STAFF_ALERT", destination, status: "failed", error_message: String(e) });
    }
  }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "POST only" }), { status: 405 });
  }
  try {
    const rawText = await req.text();
    let body: Record<string, unknown> = {};
    try { body = rawText ? JSON.parse(rawText) : {}; } catch { return new Response(JSON.stringify({ error: "JSON body required" }), { status: 400 }); }

    const expected = Deno.env.get("AI_BOT_WEBHOOK_SECRET") ?? "";
    if (!expected) {
      return new Response(JSON.stringify({ error: "Webhook not configured — AI_BOT_WEBHOOK_SECRET missing" }), { status: 401 });
    }
    const got = req.headers.get("x-bot-secret") ?? new URL(req.url).searchParams.get("key") ?? String(body.secret ?? "");
    if (!constantTimeEqual(got, expected)) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
    }
    delete body.secret;

    // AiSensy's "test webhook" button sends { test: true, name: "Test Lead",
    // phone: "919999999999", ... } (seen 15 Dec 2026). Answer it without
    // touching leads or requests.
    if (body.test === true) {
      return new Response(JSON.stringify({ success: true, skipped: "aisensy test push" }), { headers: { "Content-Type": "application/json" } });
    }

    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    await db.from("webhook_hits").insert({ source: "ai_bot" });
    await db.from("webhook_hits").delete().eq("source", "ai_bot").lt("created_at", new Date(Date.now() - 10 * 60_000).toISOString());
    const { count } = await db.from("webhook_hits").select("id", { count: "exact", head: true })
      .eq("source", "ai_bot").gte("created_at", new Date(Date.now() - 60_000).toISOString());
    if ((count ?? 0) > MAX_PER_MINUTE) {
      return new Response(JSON.stringify({ error: "Rate limit exceeded" }), { status: 429 });
    }

    // Human Handoff webhook (AiSensy Agent Studio -> Human Handoff ->
    // Webhook, URL with &kind=handoff): only alert staff and flag the lead.
    if (new URL(req.url).searchParams.get("kind") === "handoff") {
      const phone = tenDigits(findValue(body, ["phone", "phoneNumber", "phone_number", "mobile", "wa_id", "waId", "from", "destination"]));
      const name = findValue(body, ["name", "userName", "user_name", "contactName", "fullName"]);
      const why = findValue(body, ["summary", "reason", "handoff_reason", "message", "lastMessage", "last_message", "text", "query"]);
      if (phone) {
        await db.from("leads").update({ inbound_flag: "NEEDS_HUMAN", last_inbound_at: new Date().toISOString(), last_inbound_text: cut(`Kanha (AI) handoff: ${why ?? ""}`) }).eq("mobile", phone);
      }
      await sendStaffAlert(db, "Patient staff se baat chahta hai (AiSensy Live Chat me Requesting)", `${name ?? "Patient"} (${phone ?? "number nahi mila"})`, why ?? "Chat kholkar dekhein");
      return new Response(JSON.stringify({ success: true, kind: "handoff" }), { headers: { "Content-Type": "application/json" } });
    }

    const f = {
      patient_name: findValue(body, ["patient_name"]) ?? findValue(body, ["name", "userName", "user_name", "contactName", "fullName"]),
      patient_mobile: findValue(body, ["patient_mobile", "mobile_number", "call_mobile", "alternate_mobile"]),
      health_concern: findValue(body, ["health_concern"]),
      patient_for: findValue(body, ["patient_for"]),
      since_when: findValue(body, ["since_when"]),
      treatment_tried: findValue(body, ["treatment_tried"]),
      visit_mode: findValue(body, ["visit_mode"]),
      city: findValue(body, ["city"]),
      preferred_slot: findValue(body, ["preferred_slot"]),
      summary: findValue(body, ["summary", "lead_summary", "requirement", "need"]),
    };
    // 18 Dec 2026 test: when no patient name was given yet, Kanha once
    // pushed its own name ("Kanha") as the patient. Drop exactly that (a
    // real patient with a full name like "Kanha Sharma" is kept).
    if (f.patient_name && /^\s*kanha\s*(\(ai\))?\s*$/i.test(f.patient_name)) f.patient_name = null;
    // 18 Dec 2026: AiSensy's push never carries patient_mobile, but the name
    // always arrives, so Kanha sends name = "<full name> <call mobile>"
    // ("Sunita Sharma 9829100000"). Split the Indian mobile back out.
    if (!f.patient_mobile && f.patient_name) {
      const m = f.patient_name.match(/(?:\+?91[\s-]?)?([6-9]\d{9})(?!\d)/);
      if (m) {
        f.patient_mobile = m[1];
        f.patient_name = f.patient_name.replace(m[0], " ").replace(/[\s,;:|\/()-]+$/, "").replace(/^[\s,;:|\/()-]+/, "").replace(/\s{2,}/g, " ").trim() || null;
      }
    }
    const waPhone = tenDigits(findValue(body, ["phone", "phoneNumber", "phone_number", "mobile", "wa_id", "whatsapp", "waId", "contactPhone", "from"]));
    // "Yahi number" or no digits -> the WhatsApp number itself.
    const callMobile = tenDigits(f.patient_mobile) ?? waPhone;

    let patientId: string | null = null;
    if (callMobile) {
      const { data: p } = await db.from("patients").select("id").eq("mobile", callMobile).eq("mobile_country_code", "+91").limit(1).maybeSingle();
      patientId = p?.id ?? null;
    }

    const saar = [
      f.health_concern && `Takleef: ${f.health_concern}`,
      f.patient_for && `Kiske liye: ${f.patient_for}`,
      f.since_when && `Kab se: ${f.since_when}`,
      f.treatment_tried && `Ilaj liya: ${f.treatment_tried}`,
      f.visit_mode && `Milna: ${f.visit_mode}`,
      f.city && `Shahar: ${f.city}`,
      f.preferred_slot && `Pasand ka samay: ${f.preferred_slot}`,
    ].filter(Boolean).join(" · ");

    let leadId: string | null = null;
    if (!patientId && callMobile) {
      const nowIso = new Date().toISOString();
      const { data: existing } = await db.from("leads").select("id").eq("mobile", callMobile).order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (existing) {
        leadId = existing.id;
        await db.from("leads").update({
          last_inbound_at: nowIso,
          last_inbound_text: cut(`Kanha (AI): ${saar}`),
          inbound_flag: "BOOKING_INTENT",
          lead_quality: "HOT",
        }).eq("id", existing.id);
      } else {
        const { data: created } = await db.from("leads").insert({
          name: cut(f.patient_name, 120) ?? "WhatsApp patient",
          mobile: callMobile,
          city: cut(f.city, 120),
          lead_source: "WHATSAPP",
          status: "NEW",
          lead_quality: "HOT",
          notes: cut(`Kanha (AI) se: ${saar}`, 1000),
          last_inbound_at: nowIso,
          last_inbound_text: cut(`Kanha (AI): ${saar}`),
          inbound_flag: "BOOKING_INTENT",
          auto_touch_count: 1,
        }).select("id").maybeSingle();
        leadId = created?.id ?? null;
      }
      if (leadId) {
        await db.from("interactions").insert({ lead_id: leadId, type: "whatsapp", summary: cut(`Kanha (AI) appointment request — ${saar}`, 1000), created_by: "Kanha (AI)" });
      }
    } else if (patientId) {
      await db.from("interactions").insert({ patient_id: patientId, type: "whatsapp", summary: cut(`Kanha (AI) appointment request — ${saar}`, 1000), created_by: "Kanha (AI)" });
    }

    const row = {
      wa_phone: waPhone,
      patient_name: cut(f.patient_name, 120),
      patient_mobile: cut(f.patient_mobile, 60),
      health_concern: cut(f.health_concern),
      patient_for: cut(f.patient_for, 120),
      since_when: cut(f.since_when, 120),
      treatment_tried: cut(f.treatment_tried, 200),
      visit_mode: cut(f.visit_mode, 120),
      city: cut(f.city, 120),
      preferred_slot: cut(f.preferred_slot, 200),
      summary: cut(f.summary, 1000),
      raw_payload: body,
      lead_id: leadId,
      patient_id: patientId,
      updated_at: new Date().toISOString(),
    };

    // A second push for the same chat while the first is still open
    // (patient changed the time, added a detail) updates that row instead
    // of making staff handle two cards.
    //
    // 17 Dec 2026 (Dr. Yadav): one WhatsApp number often asks for several
    // people (self, mother, "Suresh"...). Only merge into an open request
    // that is about the SAME patient: same name, or, when a name is missing
    // on either side, the same health concern (or none yet). A different
    // name or a different problem makes a new card.
    const norm = (v: string | null | undefined) => (v ?? "").toLowerCase().replace(/[^a-z0-9\u0900-\u097f]+/g, " ").trim();
    // Kind markers Kanha writes into health_concern (same as
    // src/lib/aiRequestKind.ts; keep the two in step).
    const kindOf = (v: string | null | undefined) => {
      const t = (v ?? "").trim().toLowerCase();
      if (t.startsWith("staff chahiye") || t.startsWith("staff:")) return "STAFF";
      if (t.startsWith("payment done") || t.startsWith("payment ho gaya")) return "PAYMENT";
      if (t.startsWith("follow-up") || t.startsWith("follow up") || t.startsWith("followup")) return "FOLLOWUP";
      return "NEW_PATIENT";
    };
    const samePatient = (o: { patient_name: string | null; health_concern: string | null; updated_at?: string | null }) => {
      // Never fold a "staff needed" / payment / follow-up push into an
      // appointment card (or the other way round): it would overwrite the
      // card's real health concern.
      if (f.health_concern && kindOf(o.health_concern) !== kindOf(f.health_concern)) return false;
      const a = norm(o.patient_name), b = norm(f.patient_name);
      if (a && b) return a === b || a.split(" ")[0] === b.split(" ")[0];
      // 18 Dec 2026 test: Kanha pushes the problem first ("Ghutno me dard
      // (Mummy)", no name yet), then the name with reworded details ("Knee
      // pain", "Shanti Devi"). A card that still has no name and was touched
      // in the last 30 minutes is that same conversation: fill it in instead
      // of making a second card.
      if (!a && Date.now() - new Date(o.updated_at ?? 0).getTime() < 30 * 60_000) return true;
      const c = norm(o.health_concern), d = norm(f.health_concern);
      return !c || !d || c === d || c.includes(d) || d.includes(c);
    };
    let requestId: string | null = null;
    if (waPhone) {
      const { data: openRows } = await db.from("ai_bot_requests").select("id, patient_name, health_concern, updated_at")
        .eq("wa_phone", waPhone).eq("status", "NEW")
        .gte("received_at", new Date(Date.now() - 3 * 86_400_000).toISOString())
        .order("received_at", { ascending: false }).limit(10);
      const open = (openRows ?? []).find(samePatient);
      if (open) {
        const keep = Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null));
        await db.from("ai_bot_requests").update(keep).eq("id", open.id);
        requestId = open.id;
        // 17 Dec 2026: the card is still open and the patient is back after
        // a quiet spell, so tell staff again ("vapas start ho to turant").
        const quietMs = Date.now() - new Date((open as any).updated_at ?? 0).getTime();
        if (quietMs > 10 * 60_000) {
          await sendStaffAlert(
            db,
            "Kanha: patient ne phir message kiya, request abhi khuli hai",
            `${f.patient_name ?? (open as any).patient_name ?? "Patient"} (${callMobile ?? "number nahi"})`,
            f.health_concern ?? (open as any).health_concern ?? "Leads page dekhein",
          );
        }
      }
    }
    if (!requestId) {
      const { data: ins, error } = await db.from("ai_bot_requests").insert(row).select("id").maybeSingle();
      if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500 });
      requestId = ins?.id ?? null;
      const title = {
        STAFF: "Kanha: patient ko staff chahiye, turant call karein",
        PAYMENT: "Kanha: patient ne payment kiya bataya, verify karein",
        FOLLOWUP: "Kanha: purana patient follow-up, call karein",
        NEW_PATIENT: "Naya appointment request (Kanha AI), call karein",
      }[kindOf(f.health_concern)];
      await sendStaffAlert(
        db,
        title,
        `${f.patient_name ?? "Patient"} (${callMobile ?? "number nahi"})`,
        [f.health_concern, f.visit_mode, f.preferred_slot && `pasand ${f.preferred_slot}`].filter(Boolean).join(", ") || "Leads page dekhein",
      );
    }

    return new Response(JSON.stringify({ success: true, requestId, leadId, patientId }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 500 });
  }
});
