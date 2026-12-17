-- PERF-042 (17 Dec 2026, owner YES "han index jod do")
-- Owner → Health "Stock issues" box ran
--   select * from audit_log where action='STOCK_ISSUE' order by created_at desc limit 10
-- with no index on action → full scan of ~151k rows (2.3 s, timed out once via RLS).
-- Partial index: holds only STOCK_ISSUE rows, so it is tiny and costs nothing on other inserts.
-- No data changed.
create index if not exists audit_log_stock_issue_created_idx
  on public.audit_log (created_at desc)
  where action = 'STOCK_ISSUE';

-- Undo:
-- drop index if exists public.audit_log_stock_issue_created_idx;
