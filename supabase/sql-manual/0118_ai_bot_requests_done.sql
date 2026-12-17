-- 0118 (17 Dec 2026, Dr. Yadav): Kanha (AI) no longer hands chats to a
-- human (the chat went silent in AiSensy until someone resolved it, and
-- nobody watches that inbox). Instead it keeps replying and pushes a
-- request such as "Staff chahiye: ...", "Follow-up <card>" or
-- "Payment done - verify". Those are closed by staff with "Ho gaya",
-- which needs a DONE status. Additive only: no rows change.
alter table public.ai_bot_requests drop constraint if exists ai_bot_requests_status_check;
alter table public.ai_bot_requests add constraint ai_bot_requests_status_check
  check (status in ('NEW','CONFIRMED','CANCELLED','DONE'));
-- Undo (only if no row is DONE):
-- alter table public.ai_bot_requests drop constraint ai_bot_requests_status_check;
-- alter table public.ai_bot_requests add constraint ai_bot_requests_status_check check (status in ('NEW','CONFIRMED','CANCELLED'));
