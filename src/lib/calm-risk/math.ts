// Pure math for the "Market Calm & Risk" tab. No imports from providers or the database: every function takes numbers in
// and returns numbers out, so the offline tests (scripts/calm-risk.test.mts) can check each formula by hand.
import { normCdf } from "@/lib/agents/trading-agent/black-scholes";

export const TRADING_DAYS_PER_YEAR = 252;

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function mean(values: number[]): number | null {
  const v = values.filter(finite);
  return v.length === 0 ? null : v.reduce((a, b) => a + b, 0) / v.length;
}

/** Sample standard deviation (n - 1). Null with fewer than 2 values. */
export function sampleStd(values: number[]): number | null {
  const v = values.filter(finite);
  if (v.length < 2) return null;
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1));
}

/**
 * Percentile rank of `x` inside `values`, 0 to 100, mid-rank for ties: (count below + half the count equal) / n.
 * Null for an empty sample. `x` itself may or may not be in `values`.
 */
export function percentileRank(values: number[], x: number): number | null {
  const v = values.filter(finite);
  if (v.length === 0 || !finite(x)) return null;
  let below = 0;
  let equal = 0;
  for (const y of v) {
    if (y < x) below += 1;
    else if (y === x) equal += 1;
  }
  return ((below + 0.5 * equal) / v.length) * 100;
}

/** Natural-log returns of a close series. Pairs with a non-positive or non-finite close are skipped (and counted). */
export function logReturns(closes: number[]): { returns: number[]; dropped: number } {
  const returns: number[] = [];
  let dropped = 0;
  for (let i = 1; i < closes.length; i++) {
    const a = closes[i - 1];
    const b = closes[i];
    if (finite(a) && a > 0 && finite(b) && b > 0) returns.push(Math.log(b / a));
    else dropped += 1;
  }
  return { returns, dropped };
}

/** Annualised close-to-close realised vol (fraction) of the LAST `window` log returns: sample std x sqrt(252). Null when fewer returns than the window. */
export function realizedVol(logRets: number[], window: number): { vol: number; n: number } | null {
  if (!(window >= 2) || logRets.length < window) return null;
  const sd = sampleStd(logRets.slice(-window));
  return sd === null ? null : { vol: sd * Math.sqrt(TRADING_DAYS_PER_YEAR), n: window };
}

/** Rolling realised vol (fraction, annualised) ending at each return index from window-1 onwards. */
export function rollingRealizedVol(logRets: number[], window: number): { index: number; vol: number }[] {
  const out: { index: number; vol: number }[] = [];
  for (let end = window; end <= logRets.length; end++) {
    const sd = sampleStd(logRets.slice(end - window, end));
    if (sd !== null) out.push({ index: end - 1, vol: sd * Math.sqrt(TRADING_DAYS_PER_YEAR) });
  }
  return out;
}

// ---------------------------------------------------------------- historical VaR and expected shortfall

export interface VarEs {
  /** Positive loss, same unit as the input returns. */
  var: number;
  /** Mean loss over the observations at or beyond the VaR point (positive). */
  es: number;
  /** How many observations the expected shortfall averages. With 99% and about 250 returns this is about 3. */
  tailN: number;
  n: number;
}

/**
 * Historical-simulation VaR and expected shortfall at `level` (0.95 or 0.99). Same convention as portfolioHistoricalVaR95Pct
 * in portfolio-analytics.ts: sort ascending, take the element at index floor(n x (1 - level)), VaR is its negative.
 * ES is the average of every return at or below that element, negated. Null when n is below `minN`.
 */
export function historicalVarEs(returns: number[], level: number, minN = 30): VarEs | null {
  const sorted = returns.filter(finite).sort((a, b) => a - b);
  if (sorted.length < minN) return null;
  const idx = Math.floor(sorted.length * (1 - level));
  const cut = sorted[idx];
  const tail = sorted.filter((r) => r <= cut);
  return { var: -cut, es: -(tail.reduce((a, b) => a + b, 0) / tail.length), tailN: tail.length, n: sorted.length };
}

// ---------------------------------------------------------------- EWMA volatility forecast + rolling conformal interval

export const EWMA_LAMBDA = 0.94; // the RiskMetrics daily decay
export const EWMA_BURN_IN = 20;
export const CONFORMAL_WINDOW = 250;

export interface EwmaForecasts {
  /** forecast[t] is the one-day-ahead volatility for day t made with returns BEFORE t. NaN for t < burnIn. */
  forecast: number[];
  /** The forecast for the day after the last return. */
  next: number;
}

/**
 * RiskMetrics EWMA: variance_{t+1} = lambda x variance_t + (1 - lambda) x r_t^2, started from the mean squared return of the
 * first `burnIn` returns. Returns are zero-centred (the standard daily convention). Null when there are not burnIn + 1 returns.
 */
export function ewmaForecasts(returns: number[], lambda = EWMA_LAMBDA, burnIn = EWMA_BURN_IN): EwmaForecasts | null {
  if (returns.length < burnIn + 1) return null;
  let v = returns.slice(0, burnIn).reduce((s, r) => s + r * r, 0) / burnIn;
  const forecast: number[] = new Array(returns.length).fill(Number.NaN);
  for (let t = burnIn; t < returns.length; t++) {
    forecast[t] = Math.sqrt(v);
    v = lambda * v + (1 - lambda) * returns[t] * returns[t];
  }
  return { forecast, next: Math.sqrt(v) };
}

/** The ceil((m + 1)(1 - alpha))-th smallest of m scores: the split-conformal quantile. Null when that rank exceeds m (too few scores for this coverage). */
export function conformalQuantile(scores: number[], alpha: number): number | null {
  const m = scores.length;
  const k = Math.ceil((m + 1) * (1 - alpha));
  if (m === 0 || k > m) return null;
  return [...scores].sort((a, b) => a - b)[k - 1];
}

export interface ConformalResult {
  /** Nominal coverage, for example 0.95. */
  coverage: number;
  /** Interval for the NEXT day's return: plus or minus this fraction (same unit as the input returns). Null when there are too few past scores. */
  nextHalfWidth: number | null;
  /** The multiplier on the EWMA forecast (the conformal quantile of past |return| / forecast). */
  quantile: number | null;
  /** Rolling out-of-sample check: for each past day, the interval built only from the scores before it. */
  evaluated: number;
  covered: number;
  hitRate: number | null;
  /** The most recent return against the interval that was in force for it; null when it could not be built. */
  lastDay: { score: number; halfWidth: number; covered: boolean } | null;
  /** Scores used to build the next interval. */
  calibrationN: number;
}

/**
 * Rolling split-conformal interval around the EWMA volatility forecast.
 * Nonconformity score s_t = |r_t| / forecast_t: the absolute forecast error of "return = 0" scaled by the volatility forecast.
 * For day t the interval is +/- q x forecast_t, q the conformal quantile of the previous `window` scores (never t's own).
 * `hitRate` is the share of evaluated days whose return fell inside that interval. Coverage is APPROXIMATE: the guarantee
 * needs exchangeable scores, and volatility-scaled returns are only roughly so (vol of vol, jumps, regime shifts).
 */
export function conformalVolInterval(returns: number[], coverage: number, window = CONFORMAL_WINDOW, minCalibration = 60): ConformalResult | null {
  const ew = ewmaForecasts(returns);
  if (!ew) return null;
  const alpha = 1 - coverage;
  const scores: (number | null)[] = returns.map((r, t) => (Number.isFinite(ew.forecast[t]) && ew.forecast[t] > 0 ? Math.abs(r) / ew.forecast[t] : null));
  let evaluated = 0;
  let covered = 0;
  let lastDay: ConformalResult["lastDay"] = null;
  const need = Math.max(minCalibration, Math.ceil(1 / alpha) - 1);
  for (let t = EWMA_BURN_IN; t < returns.length; t++) {
    const past = scores.slice(Math.max(EWMA_BURN_IN, t - window), t).filter((s): s is number => s !== null);
    const q = past.length >= need ? conformalQuantile(past, alpha) : null;
    const s = scores[t];
    const isLast = t === returns.length - 1;
    if (q === null || s === null) {
      if (isLast) lastDay = null;
      continue;
    }
    evaluated += 1;
    const inside = s <= q;
    if (inside) covered += 1;
    if (isLast) lastDay = { score: s, halfWidth: q * ew.forecast[t], covered: inside };
  }
  const pastAll = scores.slice(Math.max(EWMA_BURN_IN, returns.length - window)).filter((s): s is number => s !== null);
  const qNext = pastAll.length >= need ? conformalQuantile(pastAll, alpha) : null;
  return {
    coverage,
    quantile: qNext,
    nextHalfWidth: qNext === null ? null : qNext * ew.next,
    evaluated,
    covered,
    hitRate: evaluated > 0 ? covered / evaluated : null,
    lastDay,
    calibrationN: pastAll.length,
  };
}

// ---------------------------------------------------------------- VPIN by bulk volume classification (bar-approximated)

export interface VpinBar {
  /** Epoch ms. */
  ms: number;
  close: number;
  volume: number;
  /** Trading-session key (for example the ET date): the first bar of a session has no prior close, so it is split 50/50. */
  session: string;
}

export interface VpinBucket {
  endMs: number;
  buy: number;
  sell: number;
}

export interface VpinResult {
  /** Volume per bucket (average session volume / bucketsPerSession). */
  bucketVolume: number;
  bucketsPerSession: number;
  /** Window length, in buckets. */
  window: number;
  buckets: number;
  /** One VPIN value per bucket from the `window`-th onward. */
  series: { endMs: number; vpin: number }[];
  current: number | null;
  /** Percentile of the current value within the series (overlapping windows: the effective sample is about buckets / window). */
  percentile: number | null;
  sessions: number;
  sigmaDeltaP: number | null;
}

/**
 * Easley, Lopez de Prado and O'Hara's VPIN with bulk volume classification (BVC) on bars instead of ticks.
 * Per bar: buy volume = V x Phi(deltaP / sigma), sell = V - buy, where deltaP is the close-to-close change and sigma is the
 * standard deviation of those changes over the whole sample. Bars are poured into equal-volume buckets (a bar can straddle
 * two buckets and is split pro rata). VPIN = sum over the last `window` buckets of |buy - sell|, divided by window x bucketVolume.
 * APPROXIMATE, and only as good as the bars: one-minute bars from a single exchange (IEX) are a small, unrepresentative slice of
 * consolidated volume, and BVC replaces trade-by-trade classification. A stress gauge, not a prediction.
 */
export function computeVpin(bars: VpinBar[], opts: { bucketsPerSession?: number; window?: number } = {}): VpinResult | null {
  const bucketsPerSession = opts.bucketsPerSession ?? 50;
  const window = opts.window ?? 50;
  const clean = bars.filter((b) => finite(b.close) && b.close > 0 && finite(b.volume) && b.volume > 0 && finite(b.ms)).sort((a, b) => a.ms - b.ms);
  if (clean.length < 10) return null;
  const sessions = new Set(clean.map((b) => b.session)).size;
  const totalVolume = clean.reduce((s, b) => s + b.volume, 0);
  const bucketVolume = totalVolume / sessions / bucketsPerSession;
  if (!(bucketVolume > 0)) return null;

  const dP: (number | null)[] = clean.map((b, i) => (i > 0 && clean[i - 1].session === b.session ? b.close - clean[i - 1].close : null));
  const sigma = sampleStd(dP.filter((d): d is number => d !== null));

  const buckets: VpinBucket[] = [];
  let fill = 0;
  let buy = 0;
  let sell = 0;
  clean.forEach((b, i) => {
    const d = dP[i];
    const pBuy = d === null || sigma === null || sigma === 0 ? 0.5 : normCdf(d / sigma);
    let left = b.volume;
    while (left > 0) {
      const room = bucketVolume - fill;
      const take = Math.min(left, room);
      buy += take * pBuy;
      sell += take * (1 - pBuy);
      fill += take;
      left -= take;
      if (fill >= bucketVolume - 1e-9) {
        buckets.push({ endMs: b.ms, buy, sell });
        fill = 0;
        buy = 0;
        sell = 0;
      }
    }
  });

  const series: { endMs: number; vpin: number }[] = [];
  let acc = 0;
  for (let k = 0; k < buckets.length; k++) {
    acc += Math.abs(buckets[k].buy - buckets[k].sell);
    if (k >= window) acc -= Math.abs(buckets[k - window].buy - buckets[k - window].sell);
    if (k >= window - 1) series.push({ endMs: buckets[k].endMs, vpin: acc / (window * bucketVolume) });
  }
  const current = series.length ? series[series.length - 1].vpin : null;
  return {
    bucketVolume,
    bucketsPerSession,
    window,
    buckets: buckets.length,
    series,
    current,
    percentile: current === null ? null : percentileRank(series.map((s) => s.vpin), current),
    sessions,
    sigmaDeltaP: sigma,
  };
}

// ---------------------------------------------------------------- quoted spread

/** Quoted spread in basis points of the mid. Null for a missing, locked-at-zero or crossed quote. */
export function spreadBps(bid: number, ask: number): { bps: number; mid: number } | null {
  if (!(finite(bid) && bid > 0 && finite(ask) && ask > 0 && ask >= bid)) return null;
  const mid = (bid + ask) / 2;
  return { bps: ((ask - bid) / mid) * 10_000, mid };
}
