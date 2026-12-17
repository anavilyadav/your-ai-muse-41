-- LEAD-031 (17 Dec 2026, owner YES "ek ek krke sab kro")
--
-- Problem: Lead CRM "Converted 0" though leads' mobiles belong to patients.
-- Cause: conversion only ran in the browser on the Register screen
-- (autoConvertMatchingLead). Patients that came any other way (imports,
-- bulk fixes, existing-patient check-in, online follow-up, future Kanha
-- bookings) never linked their lead.
--
-- Fix:
--   1. Database trigger: whenever a real (non-imported) visit is created,
--      any open lead on the same +91 mobile whose enquiry is on/before the
--      visit date becomes CONVERTED and is linked to the patient.
--   2. One-time link of past leads where the patient's FIRST visit is on/after
--      the enquiry date (true conversions). converted_at = that first visit
--      day (12:00 IST). Old patients who enquired again, and patients with no
--      visit on record, are left as they are.
-- Backup: qa_backup.leads_convert_20261217 (id, status, converted_patient_id, converted_at).

create or replace function public.lead_convert_on_visit()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
begin
  update leads l
  set status = 'CONVERTED',
      converted_patient_id = p.id,
      converted_at = now()
  from patients p
  where p.id = new.patient_id
    and coalesce(p.mobile_country_code, '+91') = '+91'
    and p.mobile is not null
    and l.mobile = p.mobile
    and l.is_deleted = false
    and l.status is distinct from 'CONVERTED'
    and (l.created_at at time zone 'Asia/Kolkata')::date <= new.visit_date;
  return null;
end
$fn$;

revoke all on function public.lead_convert_on_visit() from public, anon, authenticated;

drop trigger if exists trg_lead_convert_on_visit on public.visits;
create trigger trg_lead_convert_on_visit
  after insert on public.visits
  for each row
  when (new.imported_batch is null and coalesce(new.is_deleted, false) = false)
  execute function public.lead_convert_on_visit();

-- One-time link of past true conversions.
create table if not exists qa_backup.leads_convert_20261217 as
  select l.id, l.status, l.converted_patient_id, l.converted_at, now() as saved_at
  from leads l
  join patients p on p.mobile = l.mobile
    and coalesce(p.is_deleted, false) = false
    and coalesce(p.mobile_country_code, '+91') = '+91'
  join lateral (select min(v.visit_date) fv from visits v where v.patient_id = p.id and not v.is_deleted) f on true
  where l.is_deleted = false
    and l.status is distinct from 'CONVERTED'
    and f.fv >= (l.created_at at time zone 'Asia/Kolkata')::date;

update leads l
set status = 'CONVERTED',
    converted_patient_id = x.pid,
    converted_at = (x.fv + time '12:00') at time zone 'Asia/Kolkata'
from (
  select distinct on (l2.id) l2.id, p.id pid, f.fv
  from leads l2
  join patients p on p.mobile = l2.mobile
    and coalesce(p.is_deleted, false) = false
    and coalesce(p.mobile_country_code, '+91') = '+91'
  join lateral (select min(v.visit_date) fv from visits v where v.patient_id = p.id and not v.is_deleted) f on true
  where l2.id in (select id from qa_backup.leads_convert_20261217)
  order by l2.id, f.fv
) x
where l.id = x.id;

-- Undo:
--   drop trigger if exists trg_lead_convert_on_visit on public.visits;
--   drop function if exists public.lead_convert_on_visit();
--   update leads l set status = b.status, converted_patient_id = b.converted_patient_id,
--     converted_at = b.converted_at from qa_backup.leads_convert_20261217 b where b.id = l.id;
