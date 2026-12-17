-- DATA-010 (17 Dec 2026, owner YES "ek ek krke sab kro")
--
-- Problem: two visits got the same token on the same day/branch
--   2 Oct Bajaj Nagar T-14 (T-11 missing) and 30 Oct Bajaj Nagar T-09 (T-08 missing).
-- Cause: every token RPC did  count(visits that day) + 1.  When a paid visit is
-- rescheduled away (reschedule_visit moves it), that day's count drops by one and
-- the next token repeats the current highest number.
-- register_patient_with_visit also took no lock, so two simultaneous new-patient
-- registrations could get the same token.
--
-- Fix:
--   1. All 4 token RPCs use  max(token number that day) + 1  instead of count + 1.
--   2. register_patient_with_visit takes the same per-branch-per-day advisory lock.
--   3. The 2 later-created duplicates get the next free token of their day.
--   4. Unique index so a repeat can never be saved again.
-- Backups: qa_backup.functions_20261217 (name like '% (pre-0122)'),
--          qa_backup.visits_tokens_20261217.

-- 1 + 2: rewrite the token line in each function (asserts the change happened).
do $mig$
declare
  r record;
  d text;
  n text;
begin
  for r in
    select p.oid, p.proname
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
    where ns.nspname = 'public'
      and p.proname in ('check_in_existing_patient_atomic', 'register_patient_with_visit',
                        'reschedule_visit', 'confirm_online_followup_request_atomic')
  loop
    d := pg_get_functiondef(r.oid);
    insert into qa_backup.functions_20261217 (name, def, saved_at)
    values (r.proname || ' (pre-0122)', d, now());

    n := regexp_replace(d,
      'select count\(\*\) into (v_n|v_visit_count) from visits where visit_date = ([^;]+?) and branch = ([^;]+?);',
      'select coalesce(max(substring(token_number from ''^T-([0-9]+)$'')::int), 0) into \1 from visits where visit_date = \2 and branch = \3;');
    if n = d then
      raise exception '0122: token line not found in %', r.proname;
    end if;

    if r.proname = 'register_patient_with_visit' then
      d := n;
      n := replace(n,
        '  select coalesce(max(substring(token_number from',
        E'  perform pg_advisory_xact_lock(hashtext(p_branch || p_visit_date::date::text));\n  select coalesce(max(substring(token_number from');
      if n = d then
        raise exception '0122: lock not added to register_patient_with_visit';
      end if;
    end if;

    execute n;
  end loop;
end
$mig$;

-- 3: fix the two existing duplicates (later-created visit gets next free token).
create table if not exists qa_backup.visits_tokens_20261217 as
  select id, visit_date, branch, token_number, now() as saved_at
  from public.visits
  where id in ('099b2e18-38c5-49c4-ad05-6022ddee14c0', '4bbfc0cf-50ba-4e90-864d-2be328d1112c');

update public.visits v
set token_number = 'T-' || lpad((
      select max(substring(x.token_number from '^T-([0-9]+)$')::int) + 1
      from public.visits x
      where x.visit_date = v.visit_date and x.branch = v.branch)::text, 2, '0')
where v.id in ('099b2e18-38c5-49c4-ad05-6022ddee14c0', '4bbfc0cf-50ba-4e90-864d-2be328d1112c');

-- 4: never again.
create unique index if not exists visits_day_branch_token_uniq
  on public.visits (visit_date, branch, token_number)
  where token_number is not null;

-- Undo:
--   drop index if exists public.visits_day_branch_token_uniq;
--   update public.visits v set token_number = b.token_number
--     from qa_backup.visits_tokens_20261217 b where b.id = v.id;
--   -- re-run each def from qa_backup.functions_20261217 where name like '% (pre-0122)'
