-- Anomaly ledger for the "Market Calm & Risk" tab: one row each time a stated threshold trips (VRP, 25-delta skew, a FRED stress
-- tile, bar-approximated VPIN, or a daily return outside the conformal interval). Research data only: no order is sized or placed from it.
--   *** DRAFT, NOT RUN. Run once in the Supabase SQL editor after review. Safe to re-run. Undo with 2026-12-13_anomaly_ledger_down.sql. ***
--
-- The app reads and writes with the service-role key (which bypasses RLS). RLS is ON with no policies, which keeps the public anon key out.
-- Until this file is run, the dashboard shows "ledger not set up yet" and the evaluate route reports the same; nothing crashes.
--
-- De-duplication (two layers, both in the app's rules):
--   1. The route skips a breach when a row with the same ticker, source_module, metric_flagged and severity exists in the last 24 hours.
--   2. dedup_key is UNIQUE and contains the New York calendar date, so two concurrent evaluations in one day cannot both insert.
--   A breach that escalates from WARNING to CRITICAL has a different severity, so it is logged as a new row.

create table if not exists anomaly_ledger (
  id uuid primary key default gen_random_uuid(),
  "timestamp" timestamptz not null default now(),   -- when the breach was logged
  ticker text not null,                             -- a symbol (SPY, QQQ, NVDA, DELL, GLD) or MACRO for market-wide FRED tiles
  source_module text not null check (source_module in ('vrp', 'skew25', 'macro', 'vpin', 'risk')),
  metric_flagged text not null,                     -- plain-language name of the metric that tripped
  severity text not null check (severity in ('WARNING', 'CRITICAL')),
  statistical_distance numeric,                     -- sigma or percentile (see distance_unit); null for fixed-rule trips with no own-history distribution
  distance_unit text not null default 'none' check (distance_unit in ('sigma', 'percentile', 'none')),
  detail text not null,                             -- the rule that tripped, the value, n, source and date
  dedup_key text not null unique
);

create index if not exists anomaly_ledger_time_idx on anomaly_ledger ("timestamp" desc);
create index if not exists anomaly_ledger_ticker_time_idx on anomaly_ledger (ticker, "timestamp" desc);
create index if not exists anomaly_ledger_severity_time_idx on anomaly_ledger (severity, "timestamp" desc);

alter table anomaly_ledger enable row level security;
