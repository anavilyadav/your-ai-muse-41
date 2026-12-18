-- Clinic band / half day (18 Dec 2026, Dr. Yadav):
-- "ek jagah dedo jaha jis din half day ya chutti dale agar advance me to us
--  din ke slot nahi ho agar hum appointment de chuke or clinic off hai for
--  some reason us din staff call krke inform kre sabko"
--
-- 1. clinic_closures: one row per closed / half day per branch.
--    kind FULL = whole day closed; HALF = open only open_from..open_to.
--    The slot picker skips closed days and limits half days to that window.
-- 2. appointments.closure_informed_at/_by: staff tick "Bata diya" after
--    calling each patient whose appointment falls in a closure.
-- Additive only: no existing row changes.

create table if not exists public.clinic_closures (
  id uuid primary key default gen_random_uuid(),
  closure_date date not null,
  branch text not null check (branch in ('BAJAJ_NAGAR', 'JAGATPURA', 'BOTH')),
  kind text not null check (kind in ('FULL', 'HALF')),
  open_from text check (open_from ~ '^[0-2][0-9]:[0-5][0-9]$'),
  open_to text check (open_to ~ '^[0-2][0-9]:[0-5][0-9]$'),
  reason text,
  created_by uuid default auth.uid(),
  created_by_name text,
  created_at timestamptz not null default now(),
  is_deleted boolean not null default false,
  constraint clinic_closures_half_needs_hours check (kind = 'FULL' or (open_from is not null and open_to is not null and open_from < open_to))
);

create index if not exists clinic_closures_date_idx on public.clinic_closures (closure_date) where not is_deleted;

alter table public.clinic_closures enable row level security;

create policy active_staff_only on public.clinic_closures as restrictive for all
  using ((select public.is_active_staff())) with check ((select public.is_active_staff()));
create policy sec_select on public.clinic_closures for select
  using ((select public.staff_role_in(variadic '{RECP1,RECP2,CALLING,DOCTOR,CASE_DR,PHARMA}'::text[])));
create policy sec_insert on public.clinic_closures for insert
  with check ((select public.staff_role_in(variadic '{RECP1,RECP2}'::text[])));
create policy sec_update on public.clinic_closures for update
  using ((select public.staff_role_in(variadic '{RECP1,RECP2}'::text[])))
  with check ((select public.staff_role_in(variadic '{RECP1,RECP2}'::text[])));
create policy sec_delete on public.clinic_closures for delete
  using ((select public.staff_role_in(variadic '{}'::text[])));

grant select, insert, update on public.clinic_closures to authenticated;

drop trigger if exists trg_audit_clinic_closures on public.clinic_closures;
create trigger trg_audit_clinic_closures after insert or update or delete on public.clinic_closures
  for each row execute function public.audit_log_generic();

alter table public.appointments add column if not exists closure_informed_at timestamptz;
alter table public.appointments add column if not exists closure_informed_by text;

-- Undo:
--   drop table if exists public.clinic_closures;
--   alter table public.appointments drop column if exists closure_informed_at, drop column if exists closure_informed_by;
