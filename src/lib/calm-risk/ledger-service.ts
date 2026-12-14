// Evaluates the signals and writes a ledger row only when a stated threshold trips, with de-duplication.
import { dedupKey, evaluateAnomalies } from "./anomaly-rules";
import type { LedgerCandidate, LedgerRow, MacroSection, RiskSection, VolSection, VpinSection } from "./types";

export const DEDUP_WINDOW_MS = 24 * 3_600_000;

export interface LedgerStore {
  recentSince(sinceIso: string): Promise<{ ticker: string; source_module: string; metric_flagged: string; severity: string }[]>;
  insertIgnoringDuplicates(rows: LedgerRow[]): Promise<LedgerRow[]>;
}

export interface LogResult {
  candidates: LedgerCandidate[];
  logged: LedgerRow[];
  skippedDuplicates: number;
}

const sameBreach = (a: LedgerCandidate, b: { ticker: string; source_module: string; metric_flagged: string; severity: string }) =>
  a.ticker === b.ticker && a.source_module === b.source_module && a.metric_flagged === b.metric_flagged && a.severity === b.severity;

/** Writes the candidates that are not already in the ledger. Throws LedgerUnavailable (from the store) when the table is missing. */
export async function logBreaches(candidates: LedgerCandidate[], nowMs: number, store: LedgerStore): Promise<LogResult> {
  if (candidates.length === 0) return { candidates, logged: [], skippedDuplicates: 0 };
  const recent = await store.recentSince(new Date(nowMs - DEDUP_WINDOW_MS).toISOString());
  const fresh = candidates.filter((c) => !recent.some((r) => sameBreach(c, r)));
  const iso = new Date(nowMs).toISOString();
  const rows: LedgerRow[] = fresh.map((c) => ({ ...c, timestamp: iso, dedup_key: dedupKey(c, nowMs) }));
  const logged = await store.insertIgnoringDuplicates(rows);
  return { candidates, logged, skippedDuplicates: candidates.length - logged.length };
}

export function candidatesFromSections(s: { vol?: VolSection | null; macro?: MacroSection | null; vpin?: VpinSection | null; risk?: RiskSection | null }): LedgerCandidate[] {
  return evaluateAnomalies(s);
}
