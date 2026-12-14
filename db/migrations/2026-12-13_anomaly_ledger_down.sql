-- Undo 2026-12-13_anomaly_ledger.sql.   *** DESTRUCTIVE: deletes every logged anomaly row. ***
-- Nothing else depends on this table. After this the Calm & Risk tab shows "ledger not set up yet" and keeps working. Safe to run twice.

drop table if exists public.anomaly_ledger cascade;
