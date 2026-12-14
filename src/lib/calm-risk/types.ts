// Shared shapes for the Market Calm & Risk tab: what each /api/calm-risk section returns and what the dashboard renders.
// Rule for every card: a missing source is `status: "unavailable"` with a reason, never a made-up number.

/** The five names the option-flow logger already records. One list so the cards, the logger and the ledger agree. */
export const CALM_RISK_SYMBOLS: readonly string[] = ["SPY", "QQQ", "NVDA", "DELL", "GLD"];

export type CalmState = "calm" | "watch" | "stress";

export interface CardMeta {
  /** Where the numbers came from (named, with the feed's limits). */
  source: string;
  /** When the newest input was observed (ISO), or null when unknown. */
  asOf: string | null;
  /** Approximations and caveats that apply to this card, shown on it. */
  notes: string[];
}

export interface Unavailable {
  status: "unavailable";
  reason: string;
}

// ---------------------------------------------------------------- VRP and 25-delta skew ("vol" section)

export interface VrpCard extends CardMeta {
  status: "ok";
  ticker: string;
  /** All vol figures are fractions (0.2134 = 21.34%). */
  iv: number;
  ivMethod: "interpolated" | "single-expiry";
  ivExpirations: { expiration: string; dte: number; atmIv: number }[];
  rv: number;
  /** Trailing returns the RV rests on (21) and the date range of the closes behind it. */
  rvWindow: number;
  rvFrom: string;
  rvTo: string;
  vrp: number;
  horizonMatch: string;
  /** Where the current 21-day RV sits in its own trailing history (percentile, n = rvHistoryN). The VRP itself has no matched IV history yet. */
  rvPercentile: number | null;
  rvHistoryN: number;
  vrpPercentile: null;
  vrpPercentileNote: string;
  rvHistory: { date: string; rv: number }[];
  state: CalmState;
  stateRule: string;
  feed: string;
  delayed: boolean;
}

export interface SkewCard extends CardMeta {
  status: "ok";
  ticker: string;
  label: "25-delta IV skew";
  /** Fractions. skew = ivPut25 - ivCall25. */
  skew: number;
  ivPut25: number;
  ivCall25: number;
  expiration: string;
  dte: number;
  horizonMatched: boolean;
  nPuts: number;
  nCalls: number;
  smile: { delta: number; iv: number; right: "p" | "c" }[];
  state: CalmState;
  stateRule: string;
  percentile: null;
  percentileNote: string;
  feed: string;
  delayed: boolean;
}

export type TickerResult<T> = (T & { ticker: string }) | (Unavailable & { ticker: string; source: string });

export interface VolSection {
  section: "vol";
  generatedAt: string;
  vrp: TickerResult<VrpCard>[];
  skew: TickerResult<SkewCard>[];
}

// ---------------------------------------------------------------- macro / funding ("macro" section)

export interface MacroTile {
  id: string;
  label: string;
  fredSeries: string;
  unit: string;
  /** How a high value reads: "stress" (VIX, spreads, NFCI) or "calm" (a falling curve spread is the stress). */
  stressDirection: "high" | "low" | "none";
  status: "ok";
  latest: number;
  latestDate: string;
  /** Percentile of the latest value in the trailing window (n observations, from windowFrom). */
  percentile: number | null;
  n: number;
  windowFrom: string;
  /** A direction-aware percentile: 100 means the most stressed reading in the window. Null for a level with no stress direction. */
  stressPercentile: number | null;
  state: CalmState | "context";
  stateRule: string;
  history: { date: string; value: number }[];
  derivedFrom?: string[];
  note?: string;
}

export interface MacroSection {
  section: "macro";
  generatedAt: string;
  source: string;
  tiles: (MacroTile | { status: "unavailable"; id: string; label: string; fredSeries: string; reason: string })[];
  /** Series checked against FRED on 2026-12-13 and left out on purpose. */
  notIncluded: string[];
}

// ---------------------------------------------------------------- VPIN

export interface VpinCard extends CardMeta {
  status: "ok";
  ticker: string;
  label: "VPIN (bar-approximated, IEX volume only)";
  current: number;
  percentile: number | null;
  seriesN: number;
  buckets: number;
  bucketsPerSession: number;
  window: number;
  bucketVolume: number;
  sessions: number;
  series: { endMs: number; vpin: number }[];
  state: CalmState;
  stateRule: string;
}

export interface VpinSection {
  section: "vpin";
  generatedAt: string;
  cards: TickerResult<VpinCard>[];
}

// ---------------------------------------------------------------- quoted spread

export interface SpreadRow extends CardMeta {
  status: "ok";
  ticker: string;
  bid: number;
  ask: number;
  mid: number;
  spreadBps: number;
  quoteTime: string | null;
  /** True when the quote is more than 15 minutes old at fetch time (typically outside market hours). */
  stale: boolean;
  feed: "IEX top-of-book";
}

export interface SpreadSection {
  section: "spread";
  generatedAt: string;
  rows: TickerResult<SpreadRow>[];
  resilience: { available: false; reason: string };
}

// ---------------------------------------------------------------- risk level

export interface RiskTail {
  level: number; // 0.95 or 0.99
  var: number; // percent, positive loss
  es: number; // percent, positive loss
  tailN: number;
}

export interface ConformalSummary {
  coverage: number;
  halfWidthPct: number | null;
  quantile: number | null;
  hitRate: number | null;
  evaluated: number;
  calibrationN: number;
  /** The most recent return against the interval in force for it. `sigma` = |return| / EWMA forecast. */
  lastDay: { date: string; scorePct: number; sigma: number; halfWidthPct: number; covered: boolean } | null;
}

export interface RiskCard extends CardMeta {
  status: "ok";
  ticker: string;
  n: number;
  from: string;
  to: string;
  tails: RiskTail[];
  ewmaNextDayVolPct: number;
  conformal: ConformalSummary[];
  recent: { date: string; retPct: number }[];
}

export interface RiskSection {
  section: "risk";
  generatedAt: string;
  cards: TickerResult<RiskCard>[];
}

export type SectionName = "vol" | "macro" | "vpin" | "spread" | "risk";
export const SECTION_NAMES: readonly SectionName[] = ["vol", "macro", "vpin", "spread", "risk"];

// ---------------------------------------------------------------- anomaly ledger

export type Severity = "WARNING" | "CRITICAL";

export interface LedgerCandidate {
  ticker: string;
  source_module: "vrp" | "skew25" | "macro" | "vpin" | "risk";
  metric_flagged: string;
  severity: Severity;
  /** The distance in `distance_unit`; null for fixed-rule trips that have no own-history distribution. */
  statistical_distance: number | null;
  distance_unit: "sigma" | "percentile" | "none";
  detail: string;
}

export interface LedgerRow extends LedgerCandidate {
  id?: string;
  timestamp: string;
  dedup_key: string;
}
