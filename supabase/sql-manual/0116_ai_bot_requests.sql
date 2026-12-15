-- 0116 — Kanha (AI) appointment requests (15 Dec 2026, Dr. Yadav)
--
-- The AiSensy AI agent ("Kanha (AI)") collects a new patient's details on
-- WhatsApp: problem, for whom, since when, treatment tried, clinic or
-- online, city, PREFERRED day/time (only a preference), name and mobile.
-- Its Lead Qualification skill pushes them to the ai-bot-lead-webhook edge
-- function, which writes one row here.
--
-- Dr. Yadav's booking flow: the bot only takes a preference. Staff call
-- the patient, confirm that time or offer the nearest free one (new-case
-- case history is usually before 5 PM; later only as an exception), take
-- payment, then the case history happens. If the clinic has to move a
-- time, staff inform the patient. So a request is NOT an appointment:
-- appointments.appointment_date is NOT NULL and a free-text preference
-- ("kal sham 4 baje") has no date yet. The appointment row is created only
-- when staff press "Pakka karo" on the Leads page; its id is kept here.
--
-- raw_payload keeps exactly what AiSensy sent, because the shape of its
-- "Push to CRM" body was not documented when this was built; the webhook
-- maps known keys and the raw copy lets the mapping be fixed later.

create table if not exists public.ai_bot_requests (
  id uuid primary key default gen_random_uuid(),
  received_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  wa_phone text,                 -- WhatsApp number the chat came from (10 digits)
  patient_name text,
  patient_mobile text,           -- as the patient gave it (may be "Yahi number")
  health_concern text,
  patient_for text,
  since_when text,
  treatment_tried text,
  visit_mode text,
  city text,
  preferred_slot text,           -- free text, only a preference
  summary text,                  -- the bot's one-line summary, if sent
  raw_payload jsonb not null default '{}'::jsonb,
  lead_id uuid references public.leads(id) on delete set null,
  patient_id uuid references public.patients(id) on delete set null,
  status text not null default 'NEW' check (status in ('NEW','CONFIRMED','CANCELLED')),
  appointment_id uuid references public.appointments(id) on delete set null,
  staff_note text,
  handled_by text,
  handled_at timestamptz
);

create index if not exists ai_bot_requests_status_idx on public.ai_bot_requests (status, received_at desc);
create index if not exists ai_bot_requests_wa_phone_idx on public.ai_bot_requests (wa_phone);

-- RLS Phase 1 pattern (same block as 0081): anon closed, signed-in staff
-- full CRUD. The webhook writes with the service role.
alter table public.ai_bot_requests enable row level security;

revoke all on public.ai_bot_requests from public, anon;
grant select, insert, update, delete on public.ai_bot_requests to authenticated;

drop policy if exists ai_bot_requests_staff_all on public.ai_bot_requests;
create policy ai_bot_requests_staff_all on public.ai_bot_requests for all to authenticated using (true) with check (true);

drop trigger if exists trg_audit_ai_bot_requests on public.ai_bot_requests;
create trigger trg_audit_ai_bot_requests after insert or update or delete on public.ai_bot_requests
  for each row execute function public.audit_log_generic();

insert into schema_migrations (filename, notes) values
  ('0116_ai_bot_requests', 'Kanha (AI) appointment requests from the AiSensy bot; staff confirm into appointments')
on conflict (filename) do nothing;
