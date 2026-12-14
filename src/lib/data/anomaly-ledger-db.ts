import type { LedgerRow, Severity } from "@/lib/calm-risk/types";

/**
 * Plain-fetch Supabase REST access for anomaly_ledger, same header pattern as option-flow-db.ts (service-role key, no client library).
 * A missing table or missing config surfaces as LedgerUnavailable, which the routes turn into "ledger not set up yet".
 */

const TABLE = "anomaly_ledger";
export const LEDGER_MIGRATION = "db/migrations/2026-12-13_anomaly_ledger.sql";
export const MAX_LIST_LIMIT = 200;

export class LedgerUnavailable extends Error {
  readonly code = "LEDGER_UNAVAILABLE" as const;
}

export function isLedgerConfigured(): boolean {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

const RETRY_DELAYS_MS = [300, 900];
/** Supabase sometimes answers a valid service-role call with a one-off 401 or 5xx (see option-flow-db.ts). Every call here is a read or an ignore-duplicates insert, so repeating is safe. */
async function fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, init);
      const transient = res.status === 401 || res.status === 408 || res.status === 429 || res.status >= 500;
      if (!transient || attempt >= RETRY_DELAYS_MS.length) return res;
    } catch (error) {
      if (attempt >= RETRY_DELAYS_MS.length) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
}

async function request<T>(path: string, init: { method: string; body?: unknown; prefer?: string }): Promise<T> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new LedgerUnavailable("Ledger not set up yet: Supabase is not configured (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY).");
  const res = await fetchWithRetry(`${url}/rest/v1/${path}`, {
    method: init.method,
    cache: "no-store",
    headers: { "Content-Type": "application/json", apikey: key, Authorization: `Bearer ${key}`, Prefer: init.prefer ?? "return=representation" },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    if (res.status === 404 || /PGRST205|42P01|does not exist|schema cache/i.test(text)) {
      throw new LedgerUnavailable(`Ledger not set up yet: the ${TABLE} table does not exist. Run ${LEDGER_MIGRATION} in the Supabase SQL editor.`);
    }
    throw new Error(`Supabase request failed (${res.status}) for ${TABLE}: ${text.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

/** A PostgREST row: columns arrive as JSON values of unknown type; each is converted explicitly below. */
type Row = Record<string, unknown>;

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number.isFinite(Number(v)) ? Number(v) : null);

export function fromRow(o: Row): LedgerRow {
  return {
    id: o.id === undefined || o.id === null ? undefined : String(o.id),
    timestamp: new Date(String(o.timestamp)).toISOString(),
    ticker: String(o.ticker),
    source_module: String(o.source_module) as LedgerRow["source_module"],
    metric_flagged: String(o.metric_flagged),
    severity: o.severity === "CRITICAL" ? "CRITICAL" : "WARNING",
    statistical_distance: num(o.statistical_distance),
    distance_unit: o.distance_unit === "sigma" || o.distance_unit === "percentile" ? o.distance_unit : "none",
    detail: String(o.detail ?? ""),
    dedup_key: String(o.dedup_key ?? ""),
  };
}

export interface ListFilter {
  severity?: Severity;
  ticker?: string;
  limit?: number;
}

/** Newest first. Filters are validated here, never interpolated from raw input. */
export async function listLedger(filter: ListFilter = {}): Promise<LedgerRow[]> {
  const q = new URLSearchParams();
  q.set("select", "*");
  q.set("order", "timestamp.desc");
  q.set("limit", String(Math.min(Math.max(1, Math.floor(filter.limit ?? 100)), MAX_LIST_LIMIT)));
  if (filter.severity) {
    if (filter.severity !== "WARNING" && filter.severity !== "CRITICAL") throw new Error("severity must be WARNING or CRITICAL.");
    q.set("severity", `eq.${filter.severity}`);
  }
  if (filter.ticker) {
    if (!/^[A-Z0-9.\-]{1,12}$/.test(filter.ticker)) throw new Error("ticker must be 1 to 12 letters, digits, dots or dashes.");
    q.set("ticker", `eq.${filter.ticker}`);
  }
  const rows = await request<Row[]>(`${TABLE}?${q.toString()}`, { method: "GET" });
  return rows.map(fromRow);
}

/** The rows logged since `sinceIso`, for the 24-hour de-duplication check. */
export async function recentSince(sinceIso: string): Promise<Pick<LedgerRow, "ticker" | "source_module" | "metric_flagged" | "severity" | "timestamp">[]> {
  const q = new URLSearchParams({ select: "ticker,source_module,metric_flagged,severity,timestamp", timestamp: `gte.${sinceIso}`, limit: "1000" });
  const rows = await request<Row[]>(`${TABLE}?${q.toString()}`, { method: "GET" });
  return rows.map((o) => ({ ticker: String(o.ticker), source_module: String(o.source_module) as LedgerRow["source_module"], metric_flagged: String(o.metric_flagged), severity: (o.severity === "CRITICAL" ? "CRITICAL" : "WARNING") as Severity, timestamp: new Date(String(o.timestamp)).toISOString() }));
}

/** Inserts rows, ignoring any whose dedup_key already exists; returns only the rows actually inserted. */
export async function insertIgnoringDuplicates(rows: LedgerRow[]): Promise<LedgerRow[]> {
  if (rows.length === 0) return [];
  const body = rows.map((r) => ({ timestamp: r.timestamp, ticker: r.ticker, source_module: r.source_module, metric_flagged: r.metric_flagged, severity: r.severity, statistical_distance: r.statistical_distance, distance_unit: r.distance_unit, detail: r.detail, dedup_key: r.dedup_key }));
  const inserted = await request<Row[]>(`${TABLE}?on_conflict=dedup_key`, { method: "POST", body, prefer: "resolution=ignore-duplicates,return=representation" });
  return inserted.map(fromRow);
}
