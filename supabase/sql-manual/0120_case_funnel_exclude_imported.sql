-- 0120 (17 Dec 2026, owner YES "haan teeno kro"): CASE-039.
-- Case Tracking counted 5,192 imported history visits (Jan-Sep 2026,
-- imported_batch set, never went through the app) as "pending discussion"
-- and the pending list (oldest 500 first) was entirely imported rows, so
-- the app's real pending cases never showed. Count only app visits.
-- Also: online visits are saved as visit_type 'VIDEO' (the check has no
-- 'ONLINE'), so the online counts were always 0; now both are counted.
-- Applied 17 Dec as 0120 + 0120b; old body in
-- qa_backup.functions_20261217. Undo: execute the def saved in
-- qa_backup.functions_20261217 where name = 'case_funnel_stats'.
CREATE OR REPLACE FUNCTION public.case_funnel_stats()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_week_start date := date_trunc('week', v_today)::date;
  v_month_start date := date_trunc('month', v_today)::date;
  v_year_start date := date_trunc('year', v_today)::date;
  v_result jsonb;
BEGIN
  SELECT jsonb_build_object(
    'today', jsonb_build_object(
      'total', count(*) FILTER (WHERE visit_date = v_today),
      'discussed', count(*) FILTER (WHERE visit_date = v_today AND case_discussed_at IS NOT NULL),
      'online_total', count(*) FILTER (WHERE visit_date = v_today AND visit_type IN ('ONLINE','VIDEO')),
      'online_discussed', count(*) FILTER (WHERE visit_date = v_today AND visit_type IN ('ONLINE','VIDEO') AND case_discussed_at IS NOT NULL)
    ),
    'week', jsonb_build_object(
      'total', count(*) FILTER (WHERE visit_date >= v_week_start),
      'discussed', count(*) FILTER (WHERE visit_date >= v_week_start AND case_discussed_at IS NOT NULL),
      'online_total', count(*) FILTER (WHERE visit_date >= v_week_start AND visit_type IN ('ONLINE','VIDEO')),
      'online_discussed', count(*) FILTER (WHERE visit_date >= v_week_start AND visit_type IN ('ONLINE','VIDEO') AND case_discussed_at IS NOT NULL)
    ),
    'month', jsonb_build_object(
      'total', count(*) FILTER (WHERE visit_date >= v_month_start),
      'discussed', count(*) FILTER (WHERE visit_date >= v_month_start AND case_discussed_at IS NOT NULL),
      'online_total', count(*) FILTER (WHERE visit_date >= v_month_start AND visit_type IN ('ONLINE','VIDEO')),
      'online_discussed', count(*) FILTER (WHERE visit_date >= v_month_start AND visit_type IN ('ONLINE','VIDEO') AND case_discussed_at IS NOT NULL)
    ),
    'year', jsonb_build_object(
      'total', count(*) FILTER (WHERE visit_date >= v_year_start),
      'discussed', count(*) FILTER (WHERE visit_date >= v_year_start AND case_discussed_at IS NOT NULL),
      'online_total', count(*) FILTER (WHERE visit_date >= v_year_start AND visit_type IN ('ONLINE','VIDEO')),
      'online_discussed', count(*) FILTER (WHERE visit_date >= v_year_start AND visit_type IN ('ONLINE','VIDEO') AND case_discussed_at IS NOT NULL)
    )
  ) INTO v_result
  FROM visits
  WHERE visit_date >= v_year_start
    AND imported_batch IS NULL AND NOT is_deleted;

  RETURN v_result;
END;
$function$;
