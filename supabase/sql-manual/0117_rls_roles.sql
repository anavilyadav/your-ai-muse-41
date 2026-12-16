-- SEC-001 (QA 16 Dec 2026): role-based RLS. Owner approved 16 Dec:
--   1 Pharmacy: no payments · 2 Doctor: payments read + change ·
--   3 Case-DR: may read Rx (screen shows it only for recase) ·
--   4 delete = Owner only (except follow-up rebuild, family link, address) ·
--   5 apply now, phase by phase.
-- Snapshot of the old policies: qa_backup.rls_policies_20261216.
-- Full undo: 0117_rls_rollback_to_20261216.sql. No data rows are changed.
--
-- Model: the RESTRICTIVE `active_staff_only` policy stays on every table.
-- Every PERMISSIVE policy on a table is replaced by four policies
-- (select / insert / update / delete), each `staff_role_in(...)`.
-- OWNER always passes. An empty role list = Owner only. NULL = no policy
-- for that command at all (nobody through the API; SECURITY DEFINER
-- functions and the service role are unaffected by RLS).

-- ---------- helper (part of phase 1) ----------
create or replace function public.staff_role_in(variadic p_roles text[])
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from public.users u
    where u.id = auth.uid() and not u.is_deleted
      and (u.role = 'OWNER' or u.role = any (p_roles))
  );
$$;
revoke all on function public.staff_role_in(text[]) from public, anon;
grant execute on function public.staff_role_in(text[]) to authenticated;

create or replace function qa_backup.sec001_set(
  p_table text, p_sel text[], p_ins text[], p_upd text[], p_del text[]
) returns void language plpgsql as $$
declare r record;
  expr text;
begin
  for r in select policyname from pg_policies
           where schemaname = 'public' and tablename = p_table and permissive = 'PERMISSIVE' loop
    execute format('drop policy %I on public.%I', r.policyname, p_table);
  end loop;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = p_table and policyname = 'active_staff_only') then
    execute format('create policy active_staff_only on public.%I as restrictive for all to authenticated using ((select public.is_active_staff())) with check ((select public.is_active_staff()))', p_table);
  end if;
  if p_sel is not null then
    expr := format('(select public.staff_role_in(variadic %L::text[]))', p_sel);
    execute format('create policy sec_select on public.%I for select to authenticated using (%s)', p_table, expr);
  end if;
  if p_ins is not null then
    expr := format('(select public.staff_role_in(variadic %L::text[]))', p_ins);
    execute format('create policy sec_insert on public.%I for insert to authenticated with check (%s)', p_table, expr);
  end if;
  if p_upd is not null then
    expr := format('(select public.staff_role_in(variadic %L::text[]))', p_upd);
    execute format('create policy sec_update on public.%I for update to authenticated using (%s) with check (%s)', p_table, expr, expr);
  end if;
  if p_del is not null then
    expr := format('(select public.staff_role_in(variadic %L::text[]))', p_del);
    execute format('create policy sec_delete on public.%I for delete to authenticated using (%s)', p_table, expr);
  end if;
end $$;

-- Role groups used below
--   REC   = RECP1, RECP2          FRONT = REC + CALLING
--   CLIN  = DOCTOR, CASE_DR, PHARMA   ALL = FRONT + CLIN
--   '{}'  = Owner only

-- ---------- PHASE 1: safai ----------
select qa_backup.sec001_set('ai_bot_requests',      '{RECP1,RECP2,CALLING}', '{RECP1,RECP2,CALLING}', '{RECP1,RECP2,CALLING}', '{}');
select qa_backup.sec001_set('audit_log',            '{}', '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR,PHARMA}', null, null);
select qa_backup.sec001_set('login_attempts',       '{}', '{}', '{}', '{}');
select qa_backup.sec001_set('trash',                '{}', null, null, null);
select qa_backup.sec001_set('system_alerts',        '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR,PHARMA}', '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR,PHARMA}', '{}', '{}');
select qa_backup.sec001_set('storage_backup_queue', '{}', '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR,PHARMA}', '{}', '{}');
-- wa_consent_log: insert added 16 Dec after testing. The patients trigger
-- log_wa_consent_change (SECURITY INVOKER) writes here, and there was no
-- insert policy at all, so changing an existing patient's consent failed
-- for everyone, Owner included (pre-existing bug found by the probe).
select qa_backup.sec001_set('wa_consent_log',       '{}', '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR}', null, null);
select qa_backup.sec001_set('whatsapp_log',         '{RECP1,RECP2}', null, null, null);
select qa_backup.sec001_set('winback_log',          '{}', null, null, null);
select qa_backup.sec001_set('webhook_hits',         '{}', null, null, null);
select qa_backup.sec001_set('birthday_greeting_log',    '{}', null, null, null);
select qa_backup.sec001_set('anniversary_greeting_log', '{}', null, null, null);
select qa_backup.sec001_set('holiday_greeting_log',     '{}', null, null, null);
select qa_backup.sec001_set('holidays',             '{}', '{}', '{}', '{}');
select qa_backup.sec001_set('winback_tiers',        '{}', '{}', '{}', '{}');
select qa_backup.sec001_set('followup_touchpoints', '{RECP1,RECP2,CALLING,DOCTOR}', '{}', '{}', '{}');
select qa_backup.sec001_set('payment_modes',        '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR,PHARMA}', '{}', '{}', '{}');

-- ---------- PHASE 3: leads (before 2, lower risk) ----------
select qa_backup.sec001_set('leads',                 '{RECP1,RECP2,CALLING}', '{RECP1,RECP2,CALLING}', '{RECP1,RECP2,CALLING}', '{}');
select qa_backup.sec001_set('lead_repeat_enquiries', '{RECP1,RECP2,CALLING}', '{RECP1,RECP2,CALLING}', '{RECP1,RECP2,CALLING}', '{}');
select qa_backup.sec001_set('lead_sources',          '{RECP1,RECP2,CALLING}', '{}', '{}', '{}');
select qa_backup.sec001_set('interactions',          '{RECP1,RECP2,CALLING}', '{RECP1,RECP2,CALLING}', '{RECP1,RECP2,CALLING}', '{}');

-- ---------- PHASE 2: paisa ----------
select qa_backup.sec001_set('payments',            '{RECP1,RECP2,CALLING,DOCTOR}', '{RECP1,RECP2,CALLING,DOCTOR}', '{RECP1,RECP2,CALLING,DOCTOR}', '{}');
select qa_backup.sec001_set('payment_splits',      '{RECP1,RECP2,CALLING,DOCTOR}', '{RECP1,RECP2,CALLING,DOCTOR}', '{RECP1,RECP2,CALLING,DOCTOR}', '{}');
select qa_backup.sec001_set('payment_adjustments', '{RECP1,RECP2,CALLING,DOCTOR}', '{RECP1,RECP2,CALLING,DOCTOR}', '{RECP1,RECP2,CALLING,DOCTOR}', '{}');

-- ---------- PHASE 4: clinic data ----------
select qa_backup.sec001_set('patients',      '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR,PHARMA}', '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR}', '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR}', '{}');
select qa_backup.sec001_set('visits',        '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR,PHARMA}', '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR}', '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR,PHARMA}', '{}');
select qa_backup.sec001_set('prescriptions', '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR,PHARMA}', '{DOCTOR}', '{DOCTOR}', '{}');
select qa_backup.sec001_set('inventory',     '{DOCTOR,CASE_DR,PHARMA}', '{PHARMA}', '{PHARMA}', '{}');
select qa_backup.sec001_set('medicines',     '{DOCTOR,CASE_DR,PHARMA}', '{DOCTOR,PHARMA}', '{DOCTOR,PHARMA}', '{}');
select qa_backup.sec001_set('purchase_orders',      '{RECP1,RECP2,PHARMA}', '{RECP1,RECP2,PHARMA}', '{RECP1,RECP2,PHARMA}', '{}');
select qa_backup.sec001_set('purchase_order_items', '{RECP1,RECP2,PHARMA}', '{RECP1,RECP2,PHARMA}', '{RECP1,RECP2,PHARMA}', '{}');
select qa_backup.sec001_set('followups',     '{RECP1,RECP2,CALLING,DOCTOR}', '{RECP1,RECP2,CALLING,DOCTOR}', '{RECP1,RECP2,CALLING,DOCTOR}', '{RECP1,RECP2,CALLING,DOCTOR}');
select qa_backup.sec001_set('appointments',  '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR,PHARMA}', '{RECP1,RECP2,CALLING}', '{RECP1,RECP2,CALLING}', '{}');
select qa_backup.sec001_set('deliveries',    '{RECP1,RECP2,PHARMA}', '{RECP1,RECP2,PHARMA}', '{RECP1,RECP2,PHARMA}', '{}');
select qa_backup.sec001_set('online_followup_requests', '{RECP1,RECP2}', '{RECP1,RECP2}', '{RECP1,RECP2}', '{}');
select qa_backup.sec001_set('family_links',      '{RECP1,RECP2,CALLING,DOCTOR}', '{RECP1,RECP2,CALLING,DOCTOR}', '{RECP1,RECP2,CALLING,DOCTOR}', '{RECP1,RECP2}');
select qa_backup.sec001_set('patient_addresses', '{RECP1,RECP2}', '{RECP1,RECP2}', '{RECP1,RECP2}', '{RECP1,RECP2}');
select qa_backup.sec001_set('patient_documents', '{RECP1,RECP2,DOCTOR,CASE_DR}', '{RECP1,RECP2,CASE_DR}', '{RECP1,RECP2,CASE_DR}', '{}');
select qa_backup.sec001_set('patient_interactions', '{RECP1,RECP2,DOCTOR,CASE_DR}', '{RECP1,RECP2,DOCTOR,CASE_DR}', '{RECP1,RECP2,DOCTOR,CASE_DR}', '{}');

-- ---------- PHASE 5: role check inside SECURITY DEFINER functions ----------
-- These run as the database owner and skip RLS, so each now starts with
-- public.sec_require(roles). No JWT (cron / service role / SQL editor) passes.
create or replace function public.sec_require(variadic p_roles text[]) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then
    if coalesce(auth.role(), '') in ('anon', 'authenticated') then
      raise exception 'permission denied';
    end if;
    return;
  end if;
  if not public.staff_role_in(variadic p_roles) then
    raise exception 'permission denied: is kaam ki ijazat aapke role ko nahi hai';
  end if;
end $$;
revoke all on function public.sec_require(text[]) from public, anon;
grant execute on function public.sec_require(text[]) to authenticated;

create table if not exists qa_backup.sec001_changed_functions(proname text primary key, roles text[]);
insert into qa_backup.sec001_changed_functions values
 ('collect_payment_atomic', '{RECP1,RECP2,CALLING,DOCTOR}'),
 ('record_advance_payment', '{RECP1,RECP2,CALLING,DOCTOR}'),
 ('record_backfill_payment', '{RECP1,RECP2,DOCTOR}'),
 ('confirm_online_followup_request_atomic', '{RECP1,RECP2}'),
 ('owner_totals', '{}'), ('report_totals', '{}'), ('week_revenue', '{}'),
 ('doctor_totals', '{DOCTOR}'),
 ('followup_revenue_forecast', '{RECP1,RECP2,CALLING,DOCTOR}'),
 ('cancel_visit', '{RECP1,RECP2,CALLING}'), ('reschedule_visit', '{RECP1,RECP2,CALLING}'),
 ('check_in_existing_patient_atomic', '{RECP1,RECP2,CALLING}'),
 ('dispense_visit_atomic', '{RECP1,RECP2,PHARMA}'),
 ('create_purchase_order_atomic', '{RECP1,RECP2,PHARMA}'), ('receive_po_item_atomic', '{RECP1,RECP2,PHARMA}')
on conflict do nothing;

do $$
declare r record; d text; guard text; lang text;
begin
  for r in select c.proname, c.roles, p.oid from qa_backup.sec001_changed_functions c
           join pg_proc p on p.proname = c.proname and p.pronamespace = 'public'::regnamespace loop
    d := pg_get_functiondef(r.oid);
    if position('sec_require' in d) > 0 then continue; end if; -- already guarded
    select l.lanname into lang from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = r.oid;
    guard := format('public.sec_require(variadic %L::text[])', r.roles);
    if lang = 'plpgsql' then
      d := regexp_replace(d, '(\$function\$.*?)\m(begin)\M', '\1\2 perform ' || guard || ';', 'is');
    else
      d := replace(d, 'AS $function$', 'AS $function$ select ' || guard || ';');
    end if;
    if position('sec_require' in d) = 0 then raise exception 'guard not injected for %', r.proname; end if;
    execute d;
  end loop;
end $$;

-- Unchanged on purpose: settings (already Owner-only writes, all read),
-- users (all read names; writes only via Owner RPC), daily_token_counters
-- and schema_migrations (read), backup_* tables (no permissive policy =
-- nobody), dq_* tables (no policy = nobody).
