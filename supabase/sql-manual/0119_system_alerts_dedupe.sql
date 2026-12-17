-- 0119 (17 Dec 2026, owner YES "haan teeno kro"): HEALTH-038.
-- 1,761 unresolved system_alerts buried any real failure: 1,459 old
-- JustDial header errors, 204 RPC fallbacks (Aug), and one copy of the same
-- nightly warning every night. This:
--   1. backs up every unresolved alert (qa_backup.system_alerts_20261217),
--   2. closes alerts older than 30 days,
--   3. folds remaining repeats into one row with a repeat count,
--   4. adds a trigger so a repeat of an open alert (same type, same text
--      ignoring numbers) bumps that row instead of adding a new one.
-- Undo: see bottom.

create schema if not exists qa_backup;
create table if not exists qa_backup.system_alerts_20261217 as
  select * from public.system_alerts where not resolved;

alter table public.system_alerts add column if not exists repeat_count int not null default 1;
alter table public.system_alerts add column if not exists last_seen_at timestamptz;
update public.system_alerts set last_seen_at = created_at where last_seen_at is null;
alter table public.system_alerts alter column last_seen_at set default now();

-- 2. close alerts older than 30 days
update public.system_alerts set resolved = true
 where not resolved and created_at < now() - interval '30 days';

-- 3. fold open repeats: keep the newest row of each (type, text without
-- numbers), give it the count and first/last time, close the others.
-- (Applied 17 Dec in the opposite order, which kept the wrong row; fixed
-- by hand the same day: 67cb48c1 reopened (x30), 14b326a8 closed.)
create temp table _fold on commit drop as
  select id,
         row_number() over (partition by type, regexp_replace(message, '[0-9]+', '#', 'g') order by created_at desc) as rn,
         count(*) over (partition by type, regexp_replace(message, '[0-9]+', '#', 'g')) as n,
         min(created_at) over (partition by type, regexp_replace(message, '[0-9]+', '#', 'g')) as first_at,
         created_at
    from public.system_alerts where not resolved;
update public.system_alerts a set resolved = true from _fold f where a.id = f.id and f.rn > 1;
update public.system_alerts a set repeat_count = f.n, last_seen_at = f.created_at, created_at = f.first_at
  from _fold f where a.id = f.id and f.rn = 1 and f.n > 1;

-- 4. future repeats bump the open row
create or replace function public.system_alerts_fold_repeat() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  select id into v_id from public.system_alerts
   where not resolved and type = new.type
     and regexp_replace(message, '[0-9]+', '#', 'g') = regexp_replace(new.message, '[0-9]+', '#', 'g')
   order by last_seen_at desc nulls last limit 1;
  if v_id is null then return new; end if;
  update public.system_alerts
     set repeat_count = repeat_count + 1, last_seen_at = now(),
         message = new.message, context = coalesce(new.context, context)
   where id = v_id;
  return null;  -- skip the duplicate row
end $$;

drop trigger if exists trg_system_alerts_fold_repeat on public.system_alerts;
create trigger trg_system_alerts_fold_repeat before insert on public.system_alerts
  for each row execute function public.system_alerts_fold_repeat();

-- Undo:
-- drop trigger trg_system_alerts_fold_repeat on public.system_alerts;
-- drop function public.system_alerts_fold_repeat();
-- update public.system_alerts a set resolved = false, created_at = b.created_at
--   from qa_backup.system_alerts_20261217 b where a.id = b.id;
-- alter table public.system_alerts drop column repeat_count, drop column last_seen_at;
