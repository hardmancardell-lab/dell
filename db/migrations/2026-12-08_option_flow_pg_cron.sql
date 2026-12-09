-- Option-flow logger scheduled from INSIDE Supabase (pg_cron + pg_net), replacing the Oracle VM tick.
-- Why: the Oracle VM is down (free trial ended ~2026-11-01) and GitHub's scheduler runs the 5-minute job only 0-2 times
-- a day. pg_cron fires on time. The route stays the same (/api/cron/option-flow, Bearer CRON_SECRET) and is idempotent per
-- (symbol, snapshot_time), so running alongside the GitHub workflow is harmless (a second run in a bucket replaces the first).
--
-- HOW TO RUN: Supabase dashboard > SQL Editor > paste this whole file > replace the two placeholders in STEP 1 > Run.
--   PASTE_CRON_SECRET_HERE  -> the same value as the CRON_SECRET in Vercel (never type it in chat)
--   The app URL below is the same alias the VM used; change it if you prefer the other alias.
-- Needs the extensions pg_cron and pg_net (Database > Extensions; the statements below enable them).
-- Cost: included in every Supabase plan. Ends with the "ROLLBACK" block at the bottom if you want it gone.

-- STEP 0: extensions
create extension if not exists pg_cron with schema extensions;
create extension if not exists pg_net with schema extensions;

-- STEP 1: store the two values in Supabase Vault (encrypted), not in the job text.
-- Run once. If you re-run, the delete line clears the old copies first.
delete from vault.secrets where name in ('option_flow_cron_secret', 'option_flow_app_url');
select vault.create_secret('PASTE_CRON_SECRET_HERE', 'option_flow_cron_secret', 'Bearer secret for /api/cron/option-flow');
select vault.create_secret('https://dell-black-ten.vercel.app', 'option_flow_app_url', 'Base URL of the Dellegate app');

-- STEP 2: one function that makes the call (async: pg_net sends it and returns at once).
create or replace function public.option_flow_tick() returns bigint
language plpgsql security definer set search_path = public, extensions, vault as $$
declare
  secret text; base text; req bigint;
begin
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'option_flow_cron_secret';
  select decrypted_secret into base   from vault.decrypted_secrets where name = 'option_flow_app_url';
  if secret is null or base is null or secret like 'PASTE_%' then
    raise exception 'option_flow_tick: secret or url missing in vault';
  end if;
  select net.http_get(
    url := base || '/api/cron/option-flow',
    headers := jsonb_build_object('Authorization', 'Bearer ' || secret),
    timeout_milliseconds := 70000
  ) into req;
  return req;
end $$;
revoke all on function public.option_flow_tick() from public, anon, authenticated;

-- STEP 3: the schedule, in UTC. Same superset as the GitHub workflow (13:30-20:55 UTC covers 9:30-4:00 ET in both EST and
-- EDT); the route trims to the exact ET session and answers {skipped:true} outside it.
select cron.unschedule(jobname) from cron.job where jobname in ('option-flow-open', 'option-flow-main');
select cron.schedule('option-flow-open', '30-59/5 13 * * 1-5', $$select public.option_flow_tick();$$);
select cron.schedule('option-flow-main', '*/5 14-20 * * 1-5',   $$select public.option_flow_tick();$$);

-- STEP 4: a health view. Look at it after the next market-hours tick.
create or replace view public.option_flow_cron_health as
select r.created, r.status_code, left(r.content, 160) as body_start, r.error_msg
from net._http_response r
where r.created > now() - interval '2 days'
order by r.created desc;
revoke all on public.option_flow_cron_health from anon, authenticated;

-- CHECKS (run any time):
--   select jobname, schedule, active from cron.job where jobname like 'option-flow%';
--   select * from public.option_flow_cron_health limit 20;          -- want status_code 200 and body {"ok":true...} or {"skipped":true...}
--   select symbol, max(snapshot_time) from option_flow_snapshots group by 1;   -- newest row per symbol
--   select status, return_message, start_time from cron.job_run_details order by start_time desc limit 10;

-- ROLLBACK (removes the schedule, function, view and the two vault entries):
--   select cron.unschedule('option-flow-open'); select cron.unschedule('option-flow-main');
--   drop view if exists public.option_flow_cron_health; drop function if exists public.option_flow_tick();
--   delete from vault.secrets where name in ('option_flow_cron_secret', 'option_flow_app_url');
