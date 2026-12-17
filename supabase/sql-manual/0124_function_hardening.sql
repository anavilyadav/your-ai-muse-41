-- SEC-005 (part) (17 Dec 2026, owner YES "ek ek krke sab kro")
-- Supabase security advisor:
--  a) 4 functions had a role-mutable search_path  -> pin it.
--  b) 3 SECURITY DEFINER functions were callable without login (anon):
--     two are trigger functions (incl. system_alerts_fold_repeat from 0119,
--     where the revoke was missed) and whatsapp_forecast (owner screen only).
--     Triggers fire without any EXECUTE grant, so revoking is safe.
-- No data changed.

alter function public.ist_day_start(date) set search_path = public, pg_temp;
alter function public.ist_day_end(date) set search_path = public, pg_temp;
alter function public.leads_set_last_enquired_at() set search_path = public, pg_temp;
alter function public.patient_doc_kind_label(text) set search_path = public, pg_temp;

revoke execute on function public.system_alerts_fold_repeat() from public, anon, authenticated;
revoke execute on function public.patient_documents_name_paper() from public, anon, authenticated;
revoke execute on function public.leads_set_last_enquired_at() from public, anon, authenticated;
revoke execute on function public.whatsapp_forecast(integer) from public, anon;

-- Undo:
--   alter function <each of the 4> reset search_path;
--   grant execute on function public.system_alerts_fold_repeat(), public.patient_documents_name_paper(),
--     public.leads_set_last_enquired_at() to public;
--   grant execute on function public.whatsapp_forecast(integer) to public;
