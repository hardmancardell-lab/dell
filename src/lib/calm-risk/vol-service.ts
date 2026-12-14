// Server side of the VRP and 25-delta skew cards. Every provider call comes in through `deps`, so the offline tests run it
// with stubs (no network). Live wiring is in live-deps.ts.
import type { MarketOptionsChain } from "@/lib/data/market-data-types";
import { logReturns, percentileRank, realizedVol, rollingRealizedVol } from "./math";
import { bracketExpiries, computeSkew25, daysToExpiry, iv30, pickExpiryNear, TARGET_DTE_DAYS } from "./options-vol";
import type { CalmState, SkewCard, TickerResult, VolSection, VrpCard } from "./types";

export interface VolDeps {
  nowMs: number;
  getExpirations(symbol: string): Promise<string[]>;
  fetchChain(symbol: string, expiration: string): Promise<MarketOptionsChain>;
  fetchSpot(symbol: string): Promise<{ price: number; asOf?: number }>;
  /** Daily closes, oldest first, with the in-progress session's bar already removed. */
  dailyCloses(symbol: string): Promise<{ date: string; close: number }[]>;
  /** Annual risk-free rate as a fraction, and where it came from. */
  riskFreeRate(): Promise<{ rate: number; source: string }>;
}

export const RV_WINDOW = 21;

// Stated, uncalibrated rules of thumb (the app has no matched IV history to calibrate against yet).
export const VRP_RULE = "VRP = ATM IV minus realised vol, in volatility points. Calm: 0 or above (options price more than has been realised, the usual state). Watch: below 0 down to -5 points. Stress: -5 points or lower (realised vol well above what options price). Fixed rules of thumb, not calibrated.";
export const SKEW_RULE = "25-delta IV skew in volatility points. Calm: under 10. Watch: 10 to under 15. Stress: 15 or more. Fixed rules of thumb for index and large-cap names, not calibrated; single stocks and gold can differ, and no own-history distribution exists yet.";

export function vrpState(vrpPoints: number): CalmState {
  return vrpPoints <= -5 ? "stress" : vrpPoints < 0 ? "watch" : "calm";
}
export function skewState(skewPoints: number): CalmState {
  return skewPoints >= 15 ? "stress" : skewPoints >= 10 ? "watch" : "calm";
}

const msg = (e: unknown) => (e instanceof Error ? e.message : "unknown error");

export async function computeVolForTicker(symbol: string, deps: VolDeps): Promise<{ vrp: TickerResult<VrpCard>; skew: TickerResult<SkewCard> }> {
  const srcChain = "Tradier option chain (sandbox feed is delayed about 15 minutes; per-contract IV, no Greeks) via the app's market-data layer";
  const failBoth = (reason: string) => ({
    vrp: { status: "unavailable" as const, ticker: symbol, reason, source: `${srcChain}; Alpaca IEX daily bars` },
    skew: { status: "unavailable" as const, ticker: symbol, reason, source: srcChain },
  });

  let spot: { price: number; asOf?: number };
  let expirations: string[];
  let closes: { date: string; close: number }[];
  try {
    [spot, expirations, closes] = await Promise.all([deps.fetchSpot(symbol), deps.getExpirations(symbol), deps.dailyCloses(symbol)]);
  } catch (e) {
    return failBoth(`a data source failed: ${msg(e)}`);
  }
  if (!(spot.price > 0)) return failBoth("no usable spot price");
  if (expirations.length === 0) return failBoth("no option expirations returned");

  const { below, above } = bracketExpiries(expirations, deps.nowMs);
  const wanted = [...new Map([below, above].filter((x): x is NonNullable<typeof x> => x !== null).map((x) => [x.expiration, x])).values()];
  if (wanted.length === 0) return failBoth(`no expiry more than 1 day out (nearest to ${TARGET_DTE_DAYS} days could not be chosen)`);
  const got = await Promise.all(wanted.map(async (w) => ({ ...w, chain: await deps.fetchChain(symbol, w.expiration).catch(() => null) })));
  const slices = got.filter((g): g is typeof g & { chain: MarketOptionsChain } => g.chain !== null);
  if (slices.length === 0) return failBoth("every option chain request failed");
  const feed = slices[0].chain.feed ?? "unknown";
  const delayed = slices.some((s) => s.chain.delayed === true);
  const chainAsOf = Math.max(...slices.map((s) => s.chain.asOf ?? 0));
  const asOfIso = new Date(chainAsOf > 0 ? chainAsOf : deps.nowMs).toISOString();

  // ---- VRP
  let vrp: TickerResult<VrpCard>;
  const iv = iv30(slices, spot.price);
  const lr = logReturns(closes.map((c) => c.close));
  const rv = realizedVol(lr.returns, RV_WINDOW);
  if (!iv) {
    vrp = { status: "unavailable", ticker: symbol, reason: "no at-the-money implied vol in the chains (no contract within 3% of spot with an IV, common outside market hours)", source: srcChain };
  } else if (!rv) {
    vrp = { status: "unavailable", ticker: symbol, reason: `only ${lr.returns.length} daily returns are available; ${RV_WINDOW} are needed for the realised vol`, source: "Alpaca IEX daily bars" };
  } else {
    const rolling = rollingRealizedVol(lr.returns, RV_WINDOW);
    // closes[i + 1] is the close that ends return i, so a rolling window ending at return index k ends on closes[k + 1].
    const history = rolling.map((p) => ({ date: closes[p.index + 1].date, rv: p.vol }));
    const vrpPts = (iv.iv - rv.vol) * 100;
    const state = vrpState(vrpPts);
    vrp = {
      status: "ok",
      ticker: symbol,
      iv: iv.iv,
      ivMethod: iv.method,
      ivExpirations: iv.expirations,
      rv: rv.vol,
      rvWindow: RV_WINDOW,
      rvFrom: closes[closes.length - RV_WINDOW - 1].date,
      rvTo: closes[closes.length - 1].date,
      vrp: iv.iv - rv.vol,
      horizonMatch: `Implied vol is matched to ${TARGET_DTE_DAYS} calendar days (${iv.method === "interpolated" ? "interpolated between two expiries" : "single nearest expiry"}); realised vol is the last ${RV_WINDOW} trading days, which is about ${TARGET_DTE_DAYS} calendar days.${iv.horizonMatched ? "" : " Horizons are NOT well matched for this name today."}`,
      rvPercentile: percentileRank(history.map((h) => h.rv), rv.vol),
      rvHistoryN: history.length,
      vrpPercentile: null,
      vrpPercentileNote: "Not available: a percentile of the VRP needs a matched 30-day IV history. The logger records only IV for expiries within 10 days, and no historical IV source is connected yet. The percentile shown is for realised vol alone.",
      rvHistory: history.slice(-250),
      state,
      stateRule: VRP_RULE,
      feed,
      delayed,
      source: `${srcChain}; Alpaca IEX daily bars (split-adjusted closes)`,
      asOf: asOfIso,
      notes: [
        `ATM IV is the option-flow logger's measure (mean of the call and put IV at the strike nearest spot, within 3% of spot). ${iv.note}`,
        `Realised vol: close-to-close log returns on IEX closes, sample standard deviation times the square root of 252, last ${RV_WINDOW} returns (${closes[closes.length - RV_WINDOW - 1].date} to ${closes[closes.length - 1].date}).`,
        "Implied vol is risk-neutral and carries a variance premium; realised vol is backward-looking. Their gap is a gauge, not a forecast.",
        ...(delayed ? ["Option quotes are delayed about 15 minutes (sandbox feed)."] : []),
        ...(lr.dropped > 0 ? [`${lr.dropped} daily return(s) skipped for a missing or non-positive close.`] : []),
      ],
    };
  }

  // ---- 25-delta skew
  let skew: TickerResult<SkewCard>;
  const pick = pickExpiryNear(slices.map((s) => s.expiration), deps.nowMs);
  const chosen = pick ? slices.find((s) => s.expiration === pick.expiration) : undefined;
  if (!pick || !chosen) {
    skew = { status: "unavailable", ticker: symbol, reason: "no expiry chain loaded to compute skew", source: srcChain };
  } else {
    let rf: { rate: number; source: string };
    try {
      rf = await deps.riskFreeRate();
    } catch {
      rf = { rate: 0.04, source: "fallback 4.00% (the FRED rate could not be loaded)" };
    }
    const r = computeSkew25(chosen.chain, spot.price, daysToExpiry(chosen.expiration, deps.nowMs), rf.rate);
    if (!r.ok) {
      skew = { status: "unavailable", ticker: symbol, reason: `${chosen.expiration}: ${r.reason}`, source: srcChain };
    } else {
      const pts = r.value.skew * 100;
      const matched = Math.abs(pick.dte - TARGET_DTE_DAYS) <= 10;
      skew = {
        status: "ok",
        ticker: symbol,
        label: "25-delta IV skew",
        skew: r.value.skew,
        ivPut25: r.value.ivPut25,
        ivCall25: r.value.ivCall25,
        expiration: chosen.expiration,
        dte: pick.dte,
        horizonMatched: matched,
        nPuts: r.value.nPuts,
        nCalls: r.value.nCalls,
        smile: r.value.smile,
        state: skewState(pts),
        stateRule: SKEW_RULE,
        percentile: null,
        percentileNote: "Not available: no logged history of 25-delta skew exists yet, so there is no percentile or z-score. The state uses fixed thresholds.",
        feed: chosen.chain.feed ?? "unknown",
        delayed: chosen.chain.delayed === true,
        source: srcChain,
        asOf: new Date(chosen.chain.asOf ?? deps.nowMs).toISOString(),
        notes: [
          `Expiry used: ${chosen.expiration} (${pick.dte.toFixed(0)} calendar days), the loaded expiry closest to ${TARGET_DTE_DAYS} days.${matched ? "" : " That is not close to 30 days for this name, so compare with care."}`,
          "IV(25-delta put) minus IV(25-delta call), out-of-the-money contracts with a two-sided quote, IV interpolated linearly in delta between the two contracts around 25 delta.",
          `Delta is Black-Scholes delta at each contract's own IV, risk-free rate ${(rf.rate * 100).toFixed(2)}% (${rf.source}), dividends ignored (approximation, most visible on SPY and QQQ). Sandbox quotes carry no Greeks.`,
          "Different from the Options dashboard's 'Put/Call Flow Skew', which is a put/call VOLUME ratio.",
        ],
      };
    }
  }
  return { vrp, skew };
}

/** Runs the five names two at a time (the Tradier sandbox allows about 60 calls a minute; each name uses about 5). */
export async function computeVolSection(symbols: readonly string[], deps: VolDeps): Promise<VolSection> {
  const out: { vrp: TickerResult<VrpCard>; skew: TickerResult<SkewCard> }[] = new Array(symbols.length);
  let next = 0;
  const worker = async () => {
    while (next < symbols.length) {
      const i = next++;
      out[i] = await computeVolForTicker(symbols[i], deps).catch((e) => ({
        vrp: { status: "unavailable" as const, ticker: symbols[i], reason: msg(e), source: "see reason" },
        skew: { status: "unavailable" as const, ticker: symbols[i], reason: msg(e), source: "see reason" },
      }));
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, symbols.length) }, worker));
  return { section: "vol", generatedAt: new Date(deps.nowMs).toISOString(), vrp: out.map((o) => o.vrp), skew: out.map((o) => o.skew) };
}
