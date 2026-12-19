-- Spelling-tolerant patient search (19 Dec 2026, owner YES "spelling error
-- wala bhi thik hai"). "Shaifi" did not find "Shefi gupta", "Jahnvi" did not
-- find "Janhvi". No extension needed: a name "skeleton" keeps each word's
-- first letter, drops vowels / y / h after it, folds look-alike letters and
-- doubled letters:  Shaifi, Shefi -> sf ;  Jahnvi, Janhvi -> jnv ;
-- Anita, Aneeta -> ant.  search_patients_fuzzy(term) returns patients whose
-- name skeleton has every skeleton word of the term as a word prefix.
-- SECURITY INVOKER: the caller's own patient RLS applies. Read-only.

create or replace function public.name_skeleton(t text)
returns text
language sql
immutable
parallel safe
set search_path = public, pg_temp
as $$
  select trim(regexp_replace(
           regexp_replace(
             regexp_replace(
               regexp_replace(
                 regexp_replace(lower(coalesce(t, '')), '[^a-z]+', ' ', 'g'),
               'ph', 'f', 'g'),
             '(\m[a-z])|[aeiouyh]', '\1', 'g'),
           '[z]', 'j', 'g'),
         '([a-z])\1+', '\1', 'g'))
$$;

create or replace function public.search_patients_fuzzy(term text, max_rows int default 40)
returns setof public.patients
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with q as (
    select array_remove(string_to_array(public.name_skeleton(term), ' '), '') as words
  )
  select p.*
  from public.patients p, q
  where not p.is_deleted
    and cardinality(q.words) > 0
    and length(array_to_string(q.words, '')) >= 2
    and not exists (
      select 1 from unnest(q.words) w
      where (' ' || public.name_skeleton(p.name)) not like ('% ' || w || '%')
    )
  order by length(p.name), p.name
  limit least(greatest(max_rows, 1), 100)
$$;

revoke all on function public.search_patients_fuzzy(text, int) from public, anon;
grant execute on function public.search_patients_fuzzy(text, int) to authenticated;

-- 0126b: the skeleton is stored per patient (generated column name_sk) so a
-- search does not recompute 12k skeletons (387 ms -> 17 ms):
--   alter table public.patients add column if not exists name_sk text
--     generated always as (public.name_skeleton(name)) stored;
--   and search_patients_fuzzy compares p.name_sk instead of name_skeleton(p.name).

-- Undo:
--   drop function if exists public.search_patients_fuzzy(text, int);
--   alter table public.patients drop column if exists name_sk;
--   drop function if exists public.name_skeleton(text);

-- 0126c (same day): restore_trashed_row copied rows with "select *", which
-- fails once a table has a generated column. It now lists only ordinary
-- columns (is_generated = 'NEVER'). Old body in qa_backup.functions_20261217
-- ('restore_trashed_row (pre-0126c)'). Tested in ROLLBACK: ZZTEST patient
-- trashed and restored by the Owner, name_sk rebuilt.
