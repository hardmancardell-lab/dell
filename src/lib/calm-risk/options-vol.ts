// Pure option-chain math for the VRP and 25-delta skew cards: ATM IV at about 30 days, and IV at 25 delta from per-contract IV.
// Takes already-fetched chains; the server side (service.ts) does the fetching. The Tradier sandbox gives no Greeks, so delta is
// computed here with the app's own Black-Scholes (black-scholes.ts).
import type { MarketOptionContract, MarketOptionsChain } from "@/lib/data/market-data-types";
import { blackScholesGreeks } from "@/lib/agents/trading-agent/black-scholes";
import { atmIv } from "@/lib/agents/trading-agent/skills/option-flow-snapshot";

export const TARGET_DTE_DAYS = 30;
const DAY_MS = 86_400_000;

/** Calendar days from `nowMs` to the expiry's close. Expiry is taken as 20:00 UTC (4pm EDT; an hour off in winter, immaterial at 30 days). */
export function daysToExpiry(expiration: string, nowMs: number): number {
  return (Date.parse(`${expiration.slice(0, 10)}T20:00:00Z`) - nowMs) / DAY_MS;
}

/** The expiry closest to `target` calendar days (ties go to the later one). */
export function pickExpiryNear(expirations: string[], nowMs: number, target = TARGET_DTE_DAYS): { expiration: string; dte: number } | null {
  let best: { expiration: string; dte: number } | null = null;
  for (const e of expirations) {
    const dte = daysToExpiry(e, nowMs);
    if (!(dte > 1)) continue; // today's and tomorrow's expiries are not a 30-day read
    if (best === null || Math.abs(dte - target) <= Math.abs(best.dte - target)) best = { expiration: e, dte };
  }
  return best;
}

/** The expiries just below and just above `target` days (either can be null). */
export function bracketExpiries(expirations: string[], nowMs: number, target = TARGET_DTE_DAYS): { below: { expiration: string; dte: number } | null; above: { expiration: string; dte: number } | null } {
  let below: { expiration: string; dte: number } | null = null;
  let above: { expiration: string; dte: number } | null = null;
  for (const e of expirations) {
    const dte = daysToExpiry(e, nowMs);
    if (!(dte > 1)) continue;
    if (dte <= target && (below === null || dte > below.dte)) below = { expiration: e, dte };
    if (dte >= target && (above === null || dte < above.dte)) above = { expiration: e, dte };
  }
  return { below, above };
}

export interface Iv30 {
  /** ATM implied vol as a fraction, matched to `target` days by interpolating total variance between the two bracketing expiries (or taken from the single nearest expiry). */
  iv: number;
  method: "interpolated" | "single-expiry";
  expirations: { expiration: string; dte: number; atmIv: number }[];
  /** True when the horizon is within 7 days of the target. */
  horizonMatched: boolean;
  note: string;
}

/**
 * ATM IV at `target` calendar days. With one expiry on each side of the target, total variance (sigma^2 x T) is interpolated
 * linearly in T, the standard way to hold a constant-maturity vol. With only one side available it falls back to the nearest
 * expiry and says so. `atmIv` is the option-flow logger's own ATM measure (mean of call and put IV at the strike nearest spot, within 3% of spot).
 */
export function iv30(
  slices: { expiration: string; dte: number; chain: MarketOptionsChain }[],
  spot: number,
  target = TARGET_DTE_DAYS,
): Iv30 | null {
  const pts = slices
    .map((s) => ({ expiration: s.expiration, dte: s.dte, atmIv: atmIv(s.chain, spot) }))
    .filter((p): p is { expiration: string; dte: number; atmIv: number } => p.atmIv !== null && p.dte > 0);
  if (pts.length === 0) return null;
  const below = pts.filter((p) => p.dte <= target).sort((a, b) => b.dte - a.dte)[0];
  const above = pts.filter((p) => p.dte >= target).sort((a, b) => a.dte - b.dte)[0];
  if (below && above && below.expiration !== above.expiration) {
    const t1 = below.dte / 365, t2 = above.dte / 365, t = target / 365;
    const w1 = below.atmIv ** 2 * t1, w2 = above.atmIv ** 2 * t2;
    const w = w1 + ((w2 - w1) * (t - t1)) / (t2 - t1);
    return {
      iv: Math.sqrt(w / t),
      method: "interpolated",
      expirations: [below, above],
      horizonMatched: true,
      note: `Total-variance interpolation between ${below.expiration} (${below.dte.toFixed(0)} days, ${(below.atmIv * 100).toFixed(1)}%) and ${above.expiration} (${above.dte.toFixed(0)} days, ${(above.atmIv * 100).toFixed(1)}%) to ${target} days.`,
    };
  }
  const nearest = [...pts].sort((a, b) => Math.abs(a.dte - target) - Math.abs(b.dte - target))[0];
  const matched = Math.abs(nearest.dte - target) <= 7;
  return {
    iv: nearest.atmIv,
    method: "single-expiry",
    expirations: [nearest],
    horizonMatched: matched,
    note: `Only one expiry (${nearest.expiration}, ${nearest.dte.toFixed(0)} days) is available near ${target} days; no interpolation.${matched ? "" : " The horizon does not match the 21-trading-day realised vol well."}`,
  };
}

// ---------------------------------------------------------------- 25-delta skew

export const SKEW_DELTA = 0.25;
/** Adjacent contracts further apart than this in delta are not interpolated across (the strike grid is too sparse to trust). */
const MAX_DELTA_GAP = 0.15;

interface DeltaPoint {
  delta: number; // absolute value, 0..1
  iv: number; // fraction
  strike: number;
}

function deltaPoints(contracts: MarketOptionContract[], type: "call" | "put", spot: number, t: number, r: number): DeltaPoint[] {
  const out: DeltaPoint[] = [];
  for (const c of contracts) {
    const iv = c.volatility / 100;
    // Out-of-the-money contracts only (the liquid side), with a two-sided quote and a usable IV.
    const otm = type === "put" ? c.strikePrice < spot : c.strikePrice > spot;
    if (!otm || !(iv > 0.01 && iv < 5) || !(c.bid > 0) || !(c.ask > 0) || c.ask < c.bid) continue;
    const d = Math.abs(blackScholesGreeks(type, spot, c.strikePrice, t, iv, r).delta);
    if (Number.isFinite(d) && d > 0 && d < 1) out.push({ delta: d, iv, strike: c.strikePrice });
  }
  return out.sort((a, b) => a.delta - b.delta);
}

/** Linear interpolation of IV in delta at `target`; needs a contract on each side of it and no gap wider than MAX_DELTA_GAP. */
export function ivAtDelta(points: DeltaPoint[], target = SKEW_DELTA): { iv: number; lo: DeltaPoint; hi: DeltaPoint } | null {
  for (let i = 1; i < points.length; i++) {
    const lo = points[i - 1], hi = points[i];
    if (lo.delta <= target && hi.delta >= target) {
      if (hi.delta - lo.delta > MAX_DELTA_GAP) return null;
      const w = hi.delta === lo.delta ? 0 : (target - lo.delta) / (hi.delta - lo.delta);
      return { iv: lo.iv + w * (hi.iv - lo.iv), lo, hi };
    }
  }
  return null;
}

export interface Skew25 {
  /** IV(25-delta put) minus IV(25-delta call), in volatility points (0.05 = 5 points). Positive = downside puts richer than upside calls. */
  skew: number;
  ivPut25: number;
  ivCall25: number;
  nPuts: number;
  nCalls: number;
  /** Per-contract points, for the smile chart: delta (signed: puts negative) and IV (fraction). */
  smile: { delta: number; iv: number; right: "p" | "c" }[];
}

export type Skew25Result = { ok: true; value: Skew25 } | { ok: false; reason: string };

/**
 * 25-delta IV skew of ONE expiry: IV at 25-delta put minus IV at 25-delta call. Delta of each contract is Black-Scholes delta at that
 * contract's own IV (dividends ignored, so index and ETF deltas are slightly off: a documented approximation). Not the put/call
 * VOLUME ratio that options-flow-skew.ts calls "skew".
 */
export function computeSkew25(chain: MarketOptionsChain, spot: number, dte: number, riskFreeRate: number): Skew25Result {
  if (!(spot > 0)) return { ok: false, reason: "no usable spot price" };
  if (!(dte > 0)) return { ok: false, reason: "expiry has no time left" };
  const t = dte / 365;
  const puts = deltaPoints(chain.puts, "put", spot, t, riskFreeRate);
  const calls = deltaPoints(chain.calls, "call", spot, t, riskFreeRate);
  if (puts.length < 2 || calls.length < 2) {
    return { ok: false, reason: `too few out-of-the-money contracts with a two-sided quote and an IV (${puts.length} puts, ${calls.length} calls). Common outside market hours, when bids are zero.` };
  }
  const p = ivAtDelta(puts);
  const c = ivAtDelta(calls);
  if (!p || !c) {
    return { ok: false, reason: `the strike grid does not bracket 25 delta on ${!p ? "the put" : "the call"} side, or the gap is too wide to interpolate` };
  }
  return {
    ok: true,
    value: {
      skew: p.iv - c.iv,
      ivPut25: p.iv,
      ivCall25: c.iv,
      nPuts: puts.length,
      nCalls: calls.length,
      smile: [...puts.map((x) => ({ delta: -x.delta, iv: x.iv, right: "p" as const })), ...calls.map((x) => ({ delta: x.delta, iv: x.iv, right: "c" as const }))],
    },
  };
}
