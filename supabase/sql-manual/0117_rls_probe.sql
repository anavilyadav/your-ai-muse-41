-- SEC-001 probe: what can one staff user actually do, table by table?
-- Runs as that user (role authenticated + their JWT sub), then ROLLBACK,
-- so nothing is ever saved. Usage: replace :uid and run the whole block.
-- R = can see rows, U = can update a row, D = can delete a row.
begin;
create or replace function pg_temp.probe() returns jsonb language plpgsql as $$
declare
  t text; n int; res jsonb := '{}'; cap text; col text;
  tables text[] := array['patients','visits','prescriptions','payments','payment_splits',
    'payment_adjustments','payment_modes','leads','lead_repeat_enquiries','lead_sources',
    'interactions','ai_bot_requests','followups','followup_touchpoints','appointments',
    'deliveries','online_followup_requests','inventory','medicines','purchase_orders',
    'purchase_order_items','family_links','patient_addresses','patient_documents',
    'patient_interactions','audit_log','system_alerts','login_attempts','trash','holidays',
    'winback_tiers','whatsapp_log','wa_consent_log','storage_backup_queue','settings','users',
    'daily_token_counters','webhook_hits','schema_migrations'];
begin
  foreach t in array tables loop
    cap := '';
    begin
      execute format('select count(*) from (select 1 from public.%I limit 1) x', t) into n;
      if n > 0 then cap := cap || 'R'; end if;
    exception when others then cap := cap || '!';
    end;
    select column_name into col from information_schema.columns
      where table_schema = 'public' and table_name = t and column_name <> 'id'
      order by ordinal_position limit 1;
    begin
      execute format('update public.%I set %I = %I where ctid in (select ctid from public.%I limit 1)', t, col, col, t);
      get diagnostics n = row_count;
      if n > 0 then cap := cap || 'U'; end if;
    exception when others then null;
    end;
    begin
      execute format('delete from public.%I where ctid in (select ctid from public.%I limit 1)', t, t);
      get diagnostics n = row_count;
      if n > 0 then cap := cap || 'D'; end if;
    exception when others then null;
    end;
    res := res || jsonb_build_object(t, coalesce(nullif(cap, ''), '-'));
  end loop;
  return res;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'uid', 'role', 'authenticated')::text, true);
select pg_temp.probe();
rollback;
