// The stated thresholds that decide when a signal writes to the anomaly ledger. Pure: sections in, candidates out.
import { sessionDateET } from "@/lib/agents/trading-agent/skills/option-flow-snapshot";
import type { LedgerCandidate, MacroSection, RiskSection, VolSection, VpinSection } from "./types";

export const LEDGER_RULES: { module: LedgerCandidate["source_module"]; rule: string }[] = [
  { module: "vrp", rule: "VRP (30-day ATM IV minus 21-day realised vol): WARNING below 0 vol points, CRITICAL at -5 points or lower. Fixed rule of thumb, no own-history distance." },
  { module: "skew25", rule: "25-delta IV skew: WARNING at 10 vol points or more, CRITICAL at 15 or more. Fixed rule of thumb, no own-history distance." },
  { module: "macro", rule: "FRED stress tiles (VIX, credit spreads, NFCI, STLFSI4, curve spreads, SOFR minus bill): WARNING at the 95th percentile or worse of the trailing 3 years, CRITICAL at the 99th. Distance is that percentile." },
  { module: "vpin", rule: "Bar-approximated VPIN: WARNING at the 95th percentile or more of its own window. Never CRITICAL, because it is a proxy on IEX volume. Distance is that percentile." },
  { module: "risk", rule: "Latest daily return outside the rolling 95% conformal interval around the EWMA volatility forecast: WARNING; outside the 99% interval: CRITICAL. Distance is |return| divided by the forecast, in sigma." },
];

export const LEDGER_DEDUP_RULE =
  "A breach is logged at most once per ticker, module, metric and severity in 24 hours (and once per New York calendar day as a hard database backstop). A move from WARNING to CRITICAL is a new row.";

const pts = (x: number) => (x * 100).toFixed(1);

export function evaluateAnomalies(input: { vol?: VolSection | null; macro?: MacroSection | null; vpin?: VpinSection | null; risk?: RiskSection | null }): LedgerCandidate[] {
  const out: LedgerCandidate[] = [];

  for (const c of input.vol?.vrp ?? []) {
    if (c.status !== "ok") continue;
    const v = c.vrp * 100;
    if (v >= 0) continue;
    out.push({
      ticker: c.ticker,
      source_module: "vrp",
      metric_flagged: "VRP (ATM IV minus realised vol)",
      severity: v <= -5 ? "CRITICAL" : "WARNING",
      statistical_distance: null,
      distance_unit: "none",
      detail: `VRP ${v.toFixed(1)} vol points: 30-day ATM IV ${pts(c.iv)}% vs ${c.rvWindow}-day realised ${pts(c.rv)}% (closes ${c.rvFrom} to ${c.rvTo}). Rule: below 0 WARNING, -5 or lower CRITICAL (fixed). Source: ${c.source}.`,
    });
  }

  for (const c of input.vol?.skew ?? []) {
    if (c.status !== "ok") continue;
    const v = c.skew * 100;
    if (v < 10) continue;
    out.push({
      ticker: c.ticker,
      source_module: "skew25",
      metric_flagged: "25-delta IV skew (put minus call)",
      severity: v >= 15 ? "CRITICAL" : "WARNING",
      statistical_distance: null,
      distance_unit: "none",
      detail: `25-delta IV skew ${v.toFixed(1)} vol points (put ${pts(c.ivPut25)}%, call ${pts(c.ivCall25)}%) on the ${c.expiration} expiry (${c.dte.toFixed(0)} days). Rule: 10 or more WARNING, 15 or more CRITICAL (fixed). Source: ${c.source}.`,
    });
  }

  for (const tile of input.macro?.tiles ?? []) {
    if (tile.status !== "ok" || tile.stressPercentile === null) continue;
    const p = tile.stressPercentile;
    if (p < 95) continue;
    out.push({
      ticker: "MACRO",
      source_module: "macro",
      metric_flagged: `${tile.label} (${tile.fredSeries})`,
      severity: p >= 99 ? "CRITICAL" : "WARNING",
      statistical_distance: Math.round(p * 100) / 100,
      distance_unit: "percentile",
      detail: `${tile.label}: ${tile.latest} ${tile.unit} on ${tile.latestDate}, ${p.toFixed(1)}th percentile in the stress direction (${tile.stressDirection === "low" ? "low is stress" : "high is stress"}) of ${tile.n} observations since ${tile.windowFrom}. Rule: 95th WARNING, 99th CRITICAL. Source: FRED ${tile.fredSeries}.`,
    });
  }

  for (const c of input.vpin?.cards ?? []) {
    if (c.status !== "ok" || c.percentile === null || c.percentile < 95) continue;
    out.push({
      ticker: c.ticker,
      source_module: "vpin",
      metric_flagged: "VPIN (bar-approximated, IEX volume only)",
      severity: "WARNING",
      statistical_distance: Math.round(c.percentile * 100) / 100,
      distance_unit: "percentile",
      detail: `VPIN ${c.current.toFixed(3)}, ${c.percentile.toFixed(1)}th percentile of ${c.seriesN} overlapping window values over ${c.sessions} sessions (effective sample about ${Math.max(1, Math.round(c.seriesN / c.window))}). Proxy on IEX minute bars, capped at WARNING. Rule: 95th percentile or more.`,
    });
  }

  for (const c of input.risk?.cards ?? []) {
    if (c.status !== "ok") continue;
    const c95 = c.conformal.find((x) => x.coverage === 0.95)?.lastDay;
    const c99 = c.conformal.find((x) => x.coverage === 0.99)?.lastDay;
    if (!c95 || c95.covered) continue;
    const severity = c99 && !c99.covered ? "CRITICAL" : "WARNING";
    out.push({
      ticker: c.ticker,
      source_module: "risk",
      metric_flagged: `1-day return outside the ${severity === "CRITICAL" ? "99" : "95"}% conformal interval`,
      severity,
      statistical_distance: Math.round(c95.sigma * 100) / 100,
      distance_unit: "sigma",
      detail: `Return ${c95.scorePct.toFixed(2)}% on ${c95.date} vs a 95% interval of +/-${c95.halfWidthPct.toFixed(2)}%${c99 ? ` and 99% of +/-${c99.halfWidthPct.toFixed(2)}%` : ""} around the EWMA forecast; ${c95.sigma.toFixed(1)} sigma of the forecast. Conformal coverage is approximate for non-exchangeable returns. Source: ${c.source}.`,
    });
  }
  return out;
}

/** Hard-unique key. Includes the New York date so concurrent evaluations on one day cannot both insert. */
export function dedupKey(c: Pick<LedgerCandidate, "ticker" | "source_module" | "metric_flagged" | "severity">, nowMs: number): string {
  return [c.ticker, c.source_module, c.metric_flagged, c.severity, sessionDateET(nowMs)].join("|");
}
