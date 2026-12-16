-- SEC-001 ROLLBACK: put every public-table RLS policy back exactly as it was
-- on 16 Dec 2026 (before the role-based policies). Snapshot lives in
-- qa_backup.rls_policies_20261216 (114 policies). Data is never touched.
-- Run the whole file in the Supabase SQL editor. Takes a few seconds.
begin;
do $$
declare r record;
begin
  -- 1. drop every current policy on the tables the snapshot covers,
  --    plus any table the SEC-001 phases added a policy to
  for r in
    select schemaname, tablename, policyname from pg_policies
    where schemaname = 'public'
  loop
    execute format('drop policy %I on %I.%I', r.policyname, r.schemaname, r.tablename);
  end loop;
  -- 2. recreate the snapshot
  for r in select create_sql from qa_backup.rls_policies_20261216 loop
    execute r.create_sql;
  end loop;
end $$;
-- 3. functions changed in phase 5 go back to their saved definitions
do $$
declare r record;
begin
  for r in select def from qa_backup.functions_20261216 where proname in (
    select proname from qa_backup.sec001_changed_functions
  ) loop
    execute r.def;
  end loop;
exception when undefined_table then null; -- phase 5 not applied yet
end $$;
select count(*) as policies_now from pg_policies where schemaname = 'public'; -- expect 114
commit;
