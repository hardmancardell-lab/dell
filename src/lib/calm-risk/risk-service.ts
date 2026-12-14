// Risk level per ticker: historical VaR and expected shortfall, plus a rolling conformal interval around an EWMA volatility forecast.
import { conformalVolInterval, ewmaForecasts, historicalVarEs } from "./math";
import type { ConformalSummary, RiskCard, RiskSection, TickerResult } from "./types";

export interface RiskDeps {
  nowMs: number;
  /** Daily SIMPLE returns (fractions), oldest first, with the in-progress session removed. Same series and convention as fetchReturnsFor in portfolio-analytics.ts. */
  dailyReturns(symbol: string): Promise<{ date: string; ret: number }[]>;
}

const SOURCE = "Alpaca IEX daily bars (split-adjusted closes), simple daily returns, same series as the Portfolio Tracker's risk figures (about 1 year)";
const msg = (e: unknown) => (e instanceof Error ? e.message : "unknown error");
const pct = (x: number) => x * 100;

export async function computeRiskForTicker(symbol: string, deps: RiskDeps): Promise<TickerResult<RiskCard>> {
  const fail = (reason: string): TickerResult<RiskCard> => ({ status: "unavailable", ticker: symbol, reason, source: SOURCE });
  let rows: { date: string; ret: number }[];
  try {
    rows = (await deps.dailyReturns(symbol)).filter((r) => Number.isFinite(r.ret));
  } catch (e) {
    return fail(`daily returns could not be loaded: ${msg(e)}`);
  }
  const returns = rows.map((r) => r.ret);
  const v95 = historicalVarEs(returns, 0.95);
  const v99 = historicalVarEs(returns, 0.99);
  if (!v95 || !v99) return fail(`only ${returns.length} daily returns; at least 30 are needed for a historical VaR`);
  const ew = ewmaForecasts(returns);
  if (!ew) return fail(`only ${returns.length} daily returns; the EWMA forecast needs 21`);

  const conformal: ConformalSummary[] = [0.95, 0.99].map((cov) => {
    const c = conformalVolInterval(returns, cov);
    return {
      coverage: cov,
      halfWidthPct: c?.nextHalfWidth == null ? null : pct(c.nextHalfWidth),
      quantile: c?.quantile ?? null,
      hitRate: c?.hitRate ?? null,
      evaluated: c?.evaluated ?? 0,
      calibrationN: c?.calibrationN ?? 0,
      lastDay: c?.lastDay ? { date: rows[rows.length - 1].date, scorePct: pct(returns[returns.length - 1]), sigma: c.lastDay.score, halfWidthPct: pct(c.lastDay.halfWidth), covered: c.lastDay.covered } : null,
    };
  });

  return {
    status: "ok",
    ticker: symbol,
    n: returns.length,
    from: rows[0].date,
    to: rows[rows.length - 1].date,
    tails: [
      { level: 0.95, var: pct(v95.var), es: pct(v95.es), tailN: v95.tailN },
      { level: 0.99, var: pct(v99.var), es: pct(v99.es), tailN: v99.tailN },
    ],
    ewmaNextDayVolPct: pct(ew.next),
    conformal,
    recent: rows.slice(-60).map((r) => ({ date: r.date, retPct: pct(r.ret) })),
    source: SOURCE,
    asOf: `${rows[rows.length - 1].date}T21:00:00.000Z`,
    notes: [
      `Historical simulation on ${returns.length} daily returns (${rows[0].date} to ${rows[rows.length - 1].date}): VaR is the empirical return at index floor(n x (1 - level)) in the sorted sample, ES the average of every return at or beyond it. No distribution is assumed.`,
      `Tails are sparse: 99% rests on the worst ${v99.tailN} day(s) and 95% on ${v95.tailN}, so these move a lot when one new bad day arrives. A calm year understates tail risk.`,
      "1-day horizon, simple returns, not scaled to a holding period. VaR is the loss exceeded on about 5% (or 1%) of days in this sample, not a worst case.",
      "Interval: EWMA volatility forecast (RiskMetrics, decay 0.94) times the conformal quantile of past |return| / forecast over the last 250 days. Each past day is scored using only earlier scores, so the hit-rate is out of sample.",
      "Conformal coverage is approximate: the guarantee needs exchangeable data, and returns are not (volatility clusters, jumps, regime shifts). Compare the nominal coverage with the realised hit-rate shown beside it; a gap means the interval is not delivering what it says.",
    ],
  };
}

export async function computeRiskSection(symbols: readonly string[], deps: RiskDeps): Promise<RiskSection> {
  const cards = await Promise.all(symbols.map((s) => computeRiskForTicker(s, deps).catch((e): TickerResult<RiskCard> => ({ status: "unavailable", ticker: s, reason: msg(e), source: SOURCE }))));
  return { section: "risk", generatedAt: new Date(deps.nowMs).toISOString(), cards };
}
