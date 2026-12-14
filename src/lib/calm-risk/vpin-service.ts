// Bar-approximated VPIN per ticker: bulk volume classification on Alpaca one-minute bars. IEX volume only.
import { isRegularSession, sessionDateET } from "@/lib/agents/trading-agent/skills/option-flow-snapshot";
import { computeVpin, type VpinBar } from "./math";
import { STRESS_PCT, WATCH_PCT } from "./macro-service";
import type { TickerResult, VpinCard, VpinSection } from "./types";

export interface VpinDeps {
  nowMs: number;
  /** One-minute bars, any order. Epoch-ms timestamps. */
  fetchMinuteBars(symbol: string, startMs: number, endMs: number): Promise<{ datetime: number; close: number; volume: number }[]>;
}

export const VPIN_LOOKBACK_DAYS = 8; // calendar days, which reach back about 5 sessions
export const VPIN_MAX_SESSIONS = 5;
export const VPIN_LABEL = "VPIN (bar-approximated, IEX volume only)" as const;
export const VPIN_RULE = `Own-window rule: percentile of the current VPIN among this window's VPIN values. Calm below the ${WATCH_PCT}th, watch from the ${WATCH_PCT}th, stress from the ${STRESS_PCT}th. The values overlap heavily (each window shares 49 of 50 buckets with the next), so the effective sample is only about one value per window length: treat the percentile as rough.`;

const msg = (e: unknown) => (e instanceof Error ? e.message : "unknown error");
const SOURCE = "Alpaca IEX one-minute bars (one exchange only: a small share of consolidated volume), regular session 9:30 to 16:00 ET";

export async function computeVpinForTicker(symbol: string, deps: VpinDeps): Promise<TickerResult<VpinCard>> {
  const fail = (reason: string): TickerResult<VpinCard> => ({ status: "unavailable", ticker: symbol, reason, source: SOURCE });
  let raw: { datetime: number; close: number; volume: number }[];
  try {
    raw = await deps.fetchMinuteBars(symbol, deps.nowMs - VPIN_LOOKBACK_DAYS * 86_400_000, deps.nowMs);
  } catch (e) {
    return fail(`minute bars could not be loaded: ${msg(e)}`);
  }
  const regular: VpinBar[] = raw.filter((b) => isRegularSession(b.datetime)).map((b) => ({ ms: b.datetime, close: b.close, volume: b.volume, session: sessionDateET(b.datetime) }));
  const keep = new Set([...new Set(regular.map((b) => b.session))].sort().slice(-VPIN_MAX_SESSIONS));
  const bars = regular.filter((b) => keep.has(b.session));
  if (keep.size < 3) return fail(`only ${keep.size} regular session(s) of minute bars came back; at least 3 are needed (market closed, a holiday, or the feed has no history for this symbol)`);
  const v = computeVpin(bars);
  if (!v || v.current === null || v.percentile === null) return fail(`too little volume for ${v ? v.buckets : 0} equal-volume bucket(s): at least ${50 + 1} are needed for a 50-bucket window`);
  const p = v.percentile;
  const last = bars[bars.length - 1];
  return {
    status: "ok",
    ticker: symbol,
    label: VPIN_LABEL,
    current: v.current,
    percentile: p,
    seriesN: v.series.length,
    buckets: v.buckets,
    bucketsPerSession: v.bucketsPerSession,
    window: v.window,
    bucketVolume: v.bucketVolume,
    sessions: keep.size,
    series: v.series.slice(-300),
    state: p >= STRESS_PCT ? "stress" : p >= WATCH_PCT ? "watch" : "calm",
    stateRule: VPIN_RULE,
    source: SOURCE,
    asOf: new Date(last.ms).toISOString(),
    notes: [
      "Bar-approximated: bulk volume classification on one-minute bars (buy share = normal CDF of the minute's price change over its standard deviation), not trade-by-trade classification.",
      "IEX volume only: one exchange, so bucket sizes and the buy/sell split can differ a lot from the consolidated tape. A proxy, not tick-level VPIN. Needs the paid SIP feed to be closer to the original method.",
      `${v.bucketsPerSession} equal-volume buckets per session (average session volume / ${v.bucketsPerSession}), window ${v.window} buckets, ${keep.size} sessions (${[...keep][0]} to ${[...keep][keep.size - 1]}${keep.has(sessionDateET(deps.nowMs)) ? "; today's session is still in progress" : ""}).`,
      "Contested measure: academic critics (Andersen and Bondarenko, 2014) find its warnings depend on how trades are classified and add little beyond volume. Read it as a stress gauge, not a prediction.",
    ],
  };
}

export async function computeVpinSection(symbols: readonly string[], deps: VpinDeps): Promise<VpinSection> {
  const cards = await Promise.all(symbols.map((s) => computeVpinForTicker(s, deps).catch((e): TickerResult<VpinCard> => ({ status: "unavailable", ticker: s, reason: msg(e), source: SOURCE }))));
  return { section: "vpin", generatedAt: new Date(deps.nowMs).toISOString(), cards };
}
