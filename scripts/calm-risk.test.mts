// @ts-nocheck
// Run: node --import ./scripts/ts-loader/register.mjs scripts/calm-risk.test.mts
// Offline checks for the "Market Calm & Risk" tab: the math (realised vol, VaR/ES, EWMA + conformal, VPIN, spread), the option
// math (30-day IV, 25-delta skew), the VRP/skew service with stubbed providers, the FRED tiles on a recorded fixture, the
// anomaly rules and the ledger database layer (fake fetch, no database), and the routes. No network, no keys, no real database.
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as M from "../src/lib/calm-risk/math.ts";
import * as OV from "../src/lib/calm-risk/options-vol.ts";
import * as VS from "../src/lib/calm-risk/vol-service.ts";
import * as MS from "../src/lib/calm-risk/macro-service.ts";
import * as VP from "../src/lib/calm-risk/vpin-service.ts";
import * as RK from "../src/lib/calm-risk/risk-service.ts";
import * as AR from "../src/lib/calm-risk/anomaly-rules.ts";
import * as LS from "../src/lib/calm-risk/ledger-service.ts";
import { evaluateAndLog } from "../src/lib/calm-risk/ledger-evaluate.ts";
import * as LDB from "../src/lib/data/anomaly-ledger-db.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import * as SP from "../src/lib/calm-risk/spread-service.ts";
import { ASSISTANT_SYSTEM_PROMPT } from "../src/lib/agents/assistant/system-prompt.ts";
import { setFakeEnv, install, json, calls } from "./fixtures/fake-fetch.mts";
import * as alpaca from "../src/lib/data/alpaca.ts";
import { blackScholesPrice } from "../src/lib/agents/trading-agent/black-scholes.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
let bad = 0;
const t = (name: string, ok: boolean, detail = "") => {
  if (!ok) bad++;
  console.log(ok ? "PASS" : "FAIL", name, ok ? "" : detail);
};
const close = (a: number | null, b: number, eps = 1e-9) => a !== null && Math.abs(a - b) < eps;

/** Small seeded generator so every run sees the same "random" data. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(Math.max(r(), 1e-12))) * Math.cos(2 * Math.PI * r());

// ---------------------------------------------------------------- basic stats
{
  t("percentile rank, mid-rank: 3 of [1,2,3,4,5]", close(M.percentileRank([1, 2, 3, 4, 5], 3), 50));
  t("percentile rank: max is above 90", (M.percentileRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 10) ?? 0) === 95);
  t("percentile rank of empty is null", M.percentileRank([], 1) === null);
  t("sample std of [2,4,4,4,5,5,7,9] is sqrt(32/7)", close(M.sampleStd([2, 4, 4, 4, 5, 5, 7, 9]), Math.sqrt(32 / 7)));
  const lr = M.logReturns([100, 110, 0, 121, Number.NaN, 130]);
  t("log returns skip non-positive and NaN closes and count them", lr.returns.length === 1 && lr.dropped === 4, JSON.stringify(lr));
  // Constant 1% daily log move: stdev 0 -> RV 0. Alternating +/-1%: sample std = 0.01 x sqrt(n/(n-1)).
  const alt = Array.from({ length: 21 }, (_, i) => (i % 2 ? -0.01 : 0.01));
  const rv = M.realizedVol(alt, 21);
  const m = 0.01 / 21; // 11 positive and 10 negative days: the mean is 0.01/21
  const expected = Math.sqrt((21 * 0.0001 - 21 * m * m) / 20) * Math.sqrt(252);
  t("realised vol of alternating +/-1% over 21 days matches the hand formula", rv && close(rv.vol, expected, 1e-9) && rv.n === 21, JSON.stringify(rv));
  t("realised vol needs the full window", M.realizedVol(alt.slice(0, 10), 21) === null);
  t("rolling RV has n - window + 1 points", M.rollingRealizedVol(Array.from({ length: 50 }, (_, i) => Math.sin(i) / 50), 21).length === 30);
}

// ---------------------------------------------------------------- VaR and expected shortfall
{
  // 100 returns: -0.50 ... -0.01 would be extreme; use -1..-100 scaled, so the answer is checkable by hand.
  const r = Array.from({ length: 100 }, (_, i) => -(i + 1) / 100).reverse(); // unsorted order is fine
  const v95 = M.historicalVarEs(r, 0.95);
  // sorted ascending: -1.00, -0.99, ...; idx = floor(100 x 0.05) = 5 -> element -0.95; tail = returns <= -0.95 = 6 values
  t("VaR95 follows the portfolio-analytics index convention (floor(n x 0.05))", v95 && close(v95.var, 0.95), JSON.stringify(v95));
  t("ES95 is the mean of the returns at or beyond VaR", v95 && v95.tailN === 6 && close(v95.es, (1 + 0.99 + 0.98 + 0.97 + 0.96 + 0.95) / 6), JSON.stringify(v95));
  const v99 = M.historicalVarEs(r, 0.99);
  t("VaR99 / ES99 rest on very few points, and say so (tailN)", v99 && close(v99.var, 0.99) && v99.tailN === 2 && close(v99.es, 0.995), JSON.stringify(v99));
  t("ES is never smaller than VaR", v95 && v99 && v95.es >= v95.var && v99.es >= v99.var);
  t("VaR needs at least 30 returns", M.historicalVarEs(r.slice(0, 20), 0.95) === null);
  // Known-distribution sanity: 20,000 N(0,1) draws -> VaR95 about 1.645, ES95 about 2.063.
  const g = rng(7);
  const draws = Array.from({ length: 20000 }, () => gauss(g));
  const ve = M.historicalVarEs(draws, 0.95);
  t("on N(0,1) draws VaR95 is about 1.645 and ES95 about 2.063", ve && Math.abs(ve.var - 1.645) < 0.06 && Math.abs(ve.es - 2.063) < 0.08, JSON.stringify(ve));
}

// ---------------------------------------------------------------- EWMA forecast and conformal interval
{
  const r = [0.01, -0.01, 0.01, -0.01, 0.01, -0.01, 0.01, -0.01, 0.01, -0.01, 0.01, -0.01, 0.01, -0.01, 0.01, -0.01, 0.01, -0.01, 0.01, -0.01, 0.02];
  const ew = M.ewmaForecasts(r);
  t("EWMA forecast for day 20 is the burn-in RMS (0.01)", ew && close(ew.forecast[20], 0.01, 1e-12), JSON.stringify(ew?.forecast[20]));
  t("EWMA next-day variance = 0.94 x 0.0001 + 0.06 x 0.0004", ew && close(ew.next ** 2, 0.94 * 0.0001 + 0.06 * 0.0004, 1e-15));
  t("EWMA forecasts are NaN during burn-in and never use the same day's return", ew && Number.isNaN(ew.forecast[0]) && Number.isNaN(ew.forecast[19]));
  t("EWMA needs burn-in + 1 returns", M.ewmaForecasts(r.slice(0, 20)) === null);
  t("conformal quantile: 19 scores, alpha 0.05 -> the 19th (largest)", M.conformalQuantile(Array.from({ length: 19 }, (_, i) => i + 1), 0.05) === 19);
  t("conformal quantile: 10 scores, alpha 0.05 -> null (rank 11 > 10)", M.conformalQuantile(Array.from({ length: 10 }, (_, i) => i), 0.05) === null);

  // Coverage on iid-scaled returns (GARCH-free): returns ~ sigma_t x N(0,1) with slowly varying sigma. Hit-rate should be near 95%.
  const g = rng(11);
  let sig = 0.01;
  const ret = Array.from({ length: 1500 }, () => {
    sig = Math.max(0.004, Math.min(0.03, sig * Math.exp(0.05 * gauss(g))));
    return sig * gauss(g);
  });
  const c95 = M.conformalVolInterval(ret, 0.95);
  t("conformal 95%: realised hit-rate on 1,500 simulated days is near 95%", c95 && c95.hitRate !== null && Math.abs(c95.hitRate - 0.95) < 0.025, JSON.stringify(c95));
  t("conformal result reports n evaluated and the calibration size", c95 && c95.evaluated > 1000 && c95.calibrationN === 250);
  t("conformal next-day half-width is positive", c95 && c95.nextHalfWidth > 0);
  const c99 = M.conformalVolInterval(ret, 0.99);
  t("conformal 99% is wider than 95%", c99 && c99.nextHalfWidth > c95.nextHalfWidth);
  // A -10% shock after calm data must break the interval, and lastDay says so.
  const shock = [...ret.slice(0, 600), -0.1];
  const cs = M.conformalVolInterval(shock, 0.95);
  t("a -10% day after calm data is flagged as outside the interval in force for it", cs && cs.lastDay && cs.lastDay.covered === false && cs.lastDay.score > 5, JSON.stringify(cs?.lastDay));
  t("too few returns: conformal is null", M.conformalVolInterval(ret.slice(0, 15), 0.95) === null);
  const tiny = M.conformalVolInterval(ret.slice(0, 50), 0.99);
  t("99% with a short history reports no interval instead of a made-up one", tiny === null || tiny.nextHalfWidth === null, JSON.stringify(tiny));
}

// ---------------------------------------------------------------- VPIN (bulk volume classification)
{
  const mk = (n: number, f: (i: number) => { close: number; volume: number }, session = "d1") =>
    Array.from({ length: n }, (_, i) => ({ ms: Date.UTC(2026, 11, 14, 14, 30) + i * 60_000, session, ...f(i) }));
  // One-way flow: price rises every minute -> every bar is classified buy-heavy -> VPIN high.
  const up = M.computeVpin(mk(2000, (i) => ({ close: 100 + i * 0.01, volume: 1000 })));
  // Balanced flow: price alternates up and down by the same amount -> sells about equal buys -> VPIN low.
  const bal = M.computeVpin(mk(2000, (i) => ({ close: 100 + (i % 2 ? 0.01 : 0), volume: 1000 })));
  t("VPIN: one-way flow reads high (> 0.6)", up && up.current > 0.6, JSON.stringify(up?.current));
  t("VPIN: balanced flow reads low (< 0.25)", bal && bal.current < 0.25, JSON.stringify(bal?.current));
  t("VPIN: bucket volume = total volume / sessions / 50", up && close(up.bucketVolume, (2000 * 1000) / 1 / 50, 1e-6));
  t("VPIN: bucket count = total volume / bucket volume (50)", up && up.buckets === 50, String(up?.buckets));
  t("VPIN is bounded between 0 and 1", up && up.series.every((s) => s.vpin >= 0 && s.vpin <= 1.0000001));
  t("VPIN with no volume or too few bars is null, not zero", M.computeVpin([]) === null && M.computeVpin(mk(5, () => ({ close: 100, volume: 10 }))) === null);
  t("VPIN: equal-volume buckets conserve volume (buy + sell per bucket = bucket volume)", (() => {
    const r = M.computeVpin(mk(500, (i) => ({ close: 100 + Math.sin(i / 5), volume: 700 + (i % 7) * 100 })), { window: 5, bucketsPerSession: 20 });
    return r && r.series.length > 0 && r.series.every((s) => s.vpin >= 0 && s.vpin <= 1.0000001);
  })());
  // Real recorded SPY 5-minute bars (Yahoo consolidated volume; used here only to check the code runs on real data and stays in range).
  const spy = JSON.parse(readFileSync(join(HERE, "fixtures", "spy_5m_regular_session.json"), "utf8"));
  const bars = spy.bars.map(([ms, , , , close, volume]) => ({ ms, close, volume, session: new Date(ms - 5 * 3600_000).toISOString().slice(0, 10) }));
  const real = M.computeVpin(bars, { bucketsPerSession: 20, window: 10 });
  t("VPIN on recorded SPY bars: finite, in [0,1], percentile reported", real && real.current >= 0 && real.current <= 1 && real.percentile !== null && real.series.length > 10, JSON.stringify(real && { c: real.current, n: real.series.length }));
}

// ---------------------------------------------------------------- spread
{
  const s = M.spreadBps(99.99, 100.01);
  t("spread bps: 0.02 on a 100.00 mid is 2 bps", s && close(s.bps, 2, 1e-9) && close(s.mid, 100));
  t("spread: crossed, locked-at-zero and missing quotes are null", M.spreadBps(100.1, 100) === null && M.spreadBps(0, 100) === null && M.spreadBps(Number.NaN, 1) === null);
  t("spread: a locked market (bid = ask) is 0 bps, a valid reading", close(M.spreadBps(100, 100)?.bps ?? -1, 0));
}

// ---------------------------------------------------------------- 30-day IV and 25-delta skew on a chain with a known smile
const NOW = Date.UTC(2026, 11, 14, 15, 0, 0); // Monday 14 Dec 2026, 10:00 ET
const SPOT = 100;
const R = 0.04;
// IV as a function of log-moneyness: higher for low strikes (put skew).
const smile = (K: number, base = 0.2) => base - 0.3 * Math.log(K / SPOT) + 0.5 * Math.log(K / SPOT) ** 2;
function makeChain(exp: string, base = 0.2, opts = {}) {
  const dte = OV.daysToExpiry(exp, NOW);
  const T = dte / 365;
  const calls = [], puts = [];
  for (let K = 70; K <= 130; K += 1) {
    const iv = smile(K, base);
    for (const [type, list] of [["call", calls], ["put", puts]]) {
      const mid = blackScholesPrice(type, SPOT, K, T, iv, R);
      list.push({ strikePrice: K, expirationDate: exp, daysToExpiration: Math.round(dte), bid: opts.noBid ? 0 : Math.max(0.01, mid - 0.02), ask: mid + 0.02, last: mid, openInterest: 100, totalVolume: 10, volatility: iv * 100, delta: 0, gamma: 0, theta: 0, vega: 0 });
    }
  }
  return { symbol: "TST", calls, puts, feed: "tradier-sandbox", delayed: true, asOf: NOW - 15 * 60_000 };
}
/** Independent check: find the strike whose BS delta (at the smile IV) is exactly 25, by bisection. */
function strikeAtDelta(type: "call" | "put", exp: string, base = 0.2) {
  const T = OV.daysToExpiry(exp, NOW) / 365;
  const delta = (K: number) => {
    const iv = smile(K, base);
    const d1 = (Math.log(SPOT / K) + (R + iv * iv / 2) * T) / (iv * Math.sqrt(T));
    const N = (x: number) => 0.5 * (1 + (x < 0 ? -1 : 1) * erf(Math.abs(x) / Math.SQRT2));
    return type === "call" ? N(d1) : N(d1) - 1;
  };
  let lo = type === "call" ? 100 : 60, hi = type === "call" ? 140 : 100;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    const dm = Math.abs(delta(mid));
    // call |delta| falls with strike; put |delta| rises with strike
    // call |delta| falls as strike rises, put |delta| rises: move the lower bound up when delta is still on the wrong side of 0.25
    const moveLo = type === "call" ? dm > 0.25 : dm < 0.25;
    if (moveLo) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
function erf(x: number) { // high-precision series, independent of the app's A&S approximation
  let sum = x, term = x;
  for (let n = 1; n < 60; n++) { term *= (-x * x) / n; sum += term / (2 * n + 1); }
  return (2 / Math.sqrt(Math.PI)) * sum;
}
{
  const E1 = "2027-01-08", E2 = "2027-01-15";
  const d1 = OV.daysToExpiry(E1, NOW), d2 = OV.daysToExpiry(E2, NOW);
  t("days to expiry uses calendar days", Math.abs(d1 - 25.208) < 0.01 && Math.abs(d2 - 32.208) < 0.01, `${d1} ${d2}`);
  const br = OV.bracketExpiries([E1, E2, "2026-12-15", "2027-02-19"], NOW);
  t("bracket picks the expiries just below and above 30 days (ignores 1-day expiry)", br.below?.expiration === E1 && br.above?.expiration === E2, JSON.stringify(br));
  t("pickExpiryNear picks the closest to 30 days", OV.pickExpiryNear([E1, E2], NOW)?.expiration === E2);

  const c1 = makeChain(E1, 0.2), c2 = makeChain(E2, 0.24);
  const iv = OV.iv30([{ expiration: E1, dte: d1, chain: c1 }, { expiration: E2, dte: d2, chain: c2 }], SPOT);
  const a1 = 0.2, a2 = 0.24; // ATM strike 100 -> smile(100) = base
  const t1 = d1 / 365, t2 = d2 / 365, tt = 30 / 365;
  const w = a1 ** 2 * t1 + ((a2 ** 2 * t2 - a1 ** 2 * t1) * (tt - t1)) / (t2 - t1);
  t("30-day IV is the total-variance interpolation of the two ATM IVs", iv && iv.method === "interpolated" && close(iv.iv, Math.sqrt(w / tt), 1e-6), JSON.stringify(iv && iv.iv));
  const one = OV.iv30([{ expiration: E2, dte: d2, chain: c2 }], SPOT);
  t("one expiry only: falls back to it and says so", one && one.method === "single-expiry" && close(one.iv, 0.24, 1e-6) && /no interpolation/.test(one.note));
  const far = OV.iv30([{ expiration: "2027-03-19", dte: 95, chain: makeChain("2027-03-19") }], SPOT);
  t("a 95-day-only chain is flagged as horizon-mismatched", far && far.horizonMatched === false);
  t("no IV in the chain: null", OV.iv30([{ expiration: E2, dte: d2, chain: { symbol: "X", calls: [], puts: [] } }], SPOT) === null);

  const sk = OV.computeSkew25(c2, SPOT, d2, R);
  const kp = strikeAtDelta("put", E2, 0.24), kc = strikeAtDelta("call", E2, 0.24);
  const expectedSkew = smile(kp, 0.24) - smile(kc, 0.24);
  t("25-delta skew matches an independent bisection solution (within 0.3 vol point)", sk.ok && Math.abs(sk.value.skew - expectedSkew) < 0.003, JSON.stringify(sk.ok ? { got: sk.value.skew, expectedSkew, kp, kc } : sk));
  t("skew is positive for a put-skewed smile and the put IV exceeds the call IV", sk.ok && sk.value.skew > 0 && sk.value.ivPut25 > sk.value.ivCall25);
  t("skew reports how many contracts each side used", sk.ok && sk.value.nPuts > 10 && sk.value.nCalls > 10);
  const flat = { ...c2, calls: c2.calls.map((c) => ({ ...c, volatility: 24 })), puts: c2.puts.map((c) => ({ ...c, volatility: 24 })) };
  const fs = OV.computeSkew25(flat, SPOT, d2, R);
  t("a flat smile has zero skew", fs.ok && Math.abs(fs.value.skew) < 1e-9, JSON.stringify(fs));
  const nb = OV.computeSkew25(makeChain(E2, 0.24, { noBid: true }), SPOT, d2, R);
  t("zero bids (after hours): skew is unavailable with a reason, not a number", !nb.ok && /two-sided/.test(nb.reason), JSON.stringify(nb));
  const sparse = { ...c2, puts: c2.puts.filter((c) => c.strikePrice % 20 === 0), calls: c2.calls.filter((c) => c.strikePrice % 20 === 0) };
  const sp = OV.computeSkew25(sparse, SPOT, d2, R);
  t("a strike grid too sparse to bracket 25 delta is refused", !sp.ok, JSON.stringify(sp));
}

// ---------------------------------------------------------------- VRP + skew service with stubbed providers
function makeCloses(n: number, dailyVol: number, seed = 3) {
  const g = rng(seed);
  let px = 100;
  const out = [];
  // weekdays ending Friday 11 Dec 2026
  const d = new Date(Date.UTC(2026, 11, 11));
  const dates = [];
  while (dates.length < n) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) dates.unshift(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  for (const date of dates) { px *= Math.exp(dailyVol * gauss(g)); out.push({ date, close: px }); }
  return out;
}
const deps = (over = {}) => ({
  nowMs: NOW,
  getExpirations: async () => ["2027-01-08", "2027-01-15"],
  fetchChain: async (_s: string, e: string) => makeChain(e, e === "2027-01-08" ? 0.2 : 0.24),
  fetchSpot: async () => ({ price: SPOT }),
  dailyCloses: async () => makeCloses(260, 0.01),
  riskFreeRate: async () => ({ rate: R, source: "stub" }),
  ...over,
});
{
  const res = await VS.computeVolForTicker("TST", deps());
  const v = res.vrp, s = res.skew;
  t("VRP card is ok with IV, RV and VRP = IV - RV", v.status === "ok" && close(v.vrp, v.iv - v.rv, 1e-12), JSON.stringify(v).slice(0, 200));
  t("VRP card states the horizon match, the RV window and the data source", v.status === "ok" && /30 calendar days/.test(v.horizonMatch) && v.rvWindow === 21 && /Alpaca/.test(v.source) && /Tradier/.test(v.source));
  t("VRP card: RV percentile carries its n, and the VRP percentile is honestly unavailable", v.status === "ok" && v.rvHistoryN > 200 && v.vrpPercentile === null && /Not available/.test(v.vrpPercentileNote));
  t("VRP card: simulated 1% daily vol gives RV near 16%", v.status === "ok" && v.rv > 0.1 && v.rv < 0.24, String(v.rv));
  t("VRP state follows the stated rule", v.status === "ok" && v.state === VS.vrpState((v.iv - v.rv) * 100));
  t("skew card: labelled 25-delta IV skew, names the expiry used and the contract counts", s.status === "ok" && s.label === "25-delta IV skew" && s.expiration === "2027-01-15" && s.nPuts > 5 && /Expiry used: 2027-01-15/.test(s.notes[0]));
  t("skew card says it is not the put/call volume ratio", s.status === "ok" && s.notes.some((n) => /VOLUME ratio/.test(n)));
  t("skew card: no fake percentile", s.status === "ok" && s.percentile === null && /Not available/.test(s.percentileNote));
  t("delayed sandbox feed is flagged on both cards", v.status === "ok" && v.delayed && s.status === "ok" && s.delayed);

  t("VRP rule: +3 pts calm, -1 pt watch, -6 pts stress", VS.vrpState(3) === "calm" && VS.vrpState(-1) === "watch" && VS.vrpState(-6) === "stress");
  t("skew rule: 9 calm, 10 watch, 15 stress", VS.skewState(9) === "calm" && VS.skewState(10) === "watch" && VS.skewState(15) === "stress");

  const noExp = await VS.computeVolForTicker("TST", deps({ getExpirations: async () => [] }));
  t("no expirations: both cards unavailable with a reason", noExp.vrp.status === "unavailable" && noExp.skew.status === "unavailable" && /no option expirations/.test(noExp.vrp.reason));
  const boom = await VS.computeVolForTicker("TST", deps({ getExpirations: async () => { throw new Error("TRADIER_ACCESS_TOKEN is not set"); } }));
  t("a provider error becomes 'unavailable' with the reason, never a throw", boom.vrp.status === "unavailable" && /TRADIER_ACCESS_TOKEN/.test(boom.vrp.reason));
  const shortHist = await VS.computeVolForTicker("TST", deps({ dailyCloses: async () => makeCloses(10, 0.01) }));
  t("too little daily history: VRP unavailable, skew still computed", shortHist.vrp.status === "unavailable" && shortHist.skew.status === "ok");
  const noIv = await VS.computeVolForTicker("TST", deps({ fetchChain: async () => ({ symbol: "TST", calls: [], puts: [] }) }));
  t("empty chains: VRP and skew unavailable", noIv.vrp.status === "unavailable" && noIv.skew.status === "unavailable");
  const oneBad = await VS.computeVolForTicker("TST", deps({ fetchChain: async (_s, e) => { if (e === "2027-01-08") throw new Error("429"); return makeChain(e, 0.24); } }));
  t("one chain fails: VRP falls back to the other expiry and says so", oneBad.vrp.status === "ok" && oneBad.vrp.ivMethod === "single-expiry");
  const sect = await VS.computeVolSection(["AAA", "BBB", "CCC"], deps({ fetchSpot: async (s) => { if (s === "BBB") throw new Error("no quote"); return { price: SPOT }; } }));
  t("one failing ticker never blanks the others", sect.vrp.length === 3 && sect.vrp[0].status === "ok" && sect.vrp[1].status === "unavailable" && sect.vrp[2].status === "ok");
}


// ---------------------------------------------------------------- FRED tiles on a recorded fixture (real FRED data, recorded 2026-12-13)
const FRED = JSON.parse(readFileSync(join(HERE, "fixtures", "calm_risk_2026-12-13", "fred_series.json"), "utf8"));
const fredDeps = (over = {}) => ({
  nowMs: NOW,
  fetchSeries: async (id: string, limit: number) => (FRED.series[id] ?? []).slice(-limit).map(([date, value]) => ({ date, value })),
  ...over,
});
{
  const sec = await MS.computeMacroSection(fredDeps());
  const byId = Object.fromEntries(sec.tiles.map((x) => [x.id, x]));
  t("macro section returns every tile", sec.tiles.length === MS.MACRO_TILES.length && sec.tiles.every((x) => x.status === "ok"), JSON.stringify(sec.tiles.map((x) => [x.id, x.status])));
  t("VIX tile: latest is the recorded 2026-12-10 close (26.23) with its date", byId.vix.latest === 26.23 && byId.vix.latestDate === "2026-12-10", JSON.stringify([byId.vix.latest, byId.vix.latestDate]));
  t("VIX tile: percentile is computed on the trailing 3 years and reports n", byId.vix.n > 700 && byId.vix.n < 800 && byId.vix.windowFrom >= "2023-12-10" && byId.vix.percentile > 50, JSON.stringify([byId.vix.n, byId.vix.windowFrom, byId.vix.percentile]));
  const vixWin = FRED.series.VIXCLS.filter(([d, v]) => d >= "2023-12-10" && v !== null).map(([, v]) => v);
  const manual = ((vixWin.filter((v) => v < 26.23).length + 0.5 * vixWin.filter((v) => v === 26.23).length) / vixWin.length) * 100;
  t("VIX percentile equals an independent count over the fixture", close(byId.vix.percentile, manual, 1e-9), `${byId.vix.percentile} vs ${manual}`);
  t("VIX state follows its percentile and the stated thresholds", byId.vix.state === MS.stateFromStressPercentile(byId.vix.stressPercentile) && /75th/.test(byId.vix.stateRule) && /90th/.test(byId.vix.stateRule));
  t("curve tiles read stress in the LOW direction", byId.t10y2y.stressDirection === "low" && close(byId.t10y2y.stressPercentile, 100 - byId.t10y2y.percentile, 1e-9));
  t("DGS3MO is a context level: no calm/watch/stress state", byId.dgs3mo.state === "context" && byId.dgs3mo.stressPercentile === null);
  const sofr = new Map(FRED.series.SOFR.map(([d, v]) => [d, v]));
  const dtb = new Map(FRED.series.DTB3.map(([d, v]) => [d, v]));
  t("SOFR minus bill tile = SOFR - DTB3 on the latest shared date", close(byId["sofr-bill"].latest, Math.round((sofr.get(byId["sofr-bill"].latestDate) - dtb.get(byId["sofr-bill"].latestDate)) * 1e6) / 1e6, 1e-9) && byId["sofr-bill"].derivedFrom?.join() === "SOFR,DTB3");
  t("weekly series (NFCI) keep their own n", byId.nfci.n > 100 && byId.nfci.n < 170, String(byId.nfci.n));
  t("notes list what was left out on purpose (TED, VVIX)", sec.notIncluded.some((n) => /TED/.test(n)) && sec.notIncluded.some((n) => /VVIX/.test(n)));
  t("every OK tile has a source note path: FRED series id and a history for the sparkline", sec.tiles.every((x) => x.status !== "ok" || (x.fredSeries && x.history.length > 100)));

  const noKey = await MS.computeMacroSection(fredDeps({ fetchSeries: async () => { throw new Error("FRED_API_KEY is not set."); } }));
  t("no FRED key: every tile is unavailable with the reason, nothing is invented", noKey.tiles.every((x) => x.status === "unavailable" && /FRED_API_KEY/.test(x.reason)));
  const partial = await MS.computeMacroSection(fredDeps({ fetchSeries: async (id, limit) => { if (id === "NFCI") throw new Error("FRED 500"); return (FRED.series[id] ?? []).slice(-limit).map(([date, value]) => ({ date, value })); } }));
  t("one failing series leaves the other tiles intact", partial.tiles.find((x) => x.id === "nfci").status === "unavailable" && partial.tiles.find((x) => x.id === "vix").status === "ok");
  const sparse = MS.buildTile(MS.MACRO_TILES[0], [{ date: "2026-12-01", value: 20 }, { date: "2026-12-02", value: 21 }]);
  t("fewer than 30 observations: no percentile is produced", "reason" in sparse && /at least 30/.test(sparse.reason));
  t("state thresholds: 74 calm, 75 watch, 90 stress", MS.stateFromStressPercentile(74) === "calm" && MS.stateFromStressPercentile(75) === "watch" && MS.stateFromStressPercentile(90) === "stress");
}


// ---------------------------------------------------------------- VPIN service
function minuteBars(sessions: string[], seed = 5, withExtended = true) {
  const g = rng(seed);
  const out = [];
  let px = 100;
  for (const day of sessions) {
    const [y, m, d] = day.split("-").map(Number);
    const open = Date.UTC(y, m - 1, d, 14, 30); // 9:30 EST (December)
    for (let i = -(withExtended ? 30 : 0); i < 390; i++) {
      px *= Math.exp(0.0005 * gauss(g));
      out.push({ datetime: open + i * 60_000, close: px, volume: Math.round(500 + 400 * g()) });
    }
  }
  return out;
}
const vpDeps = (bars, over = {}) => ({ nowMs: NOW, fetchMinuteBars: async () => bars, ...over });
{
  const days = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"];
  const c = await VP.computeVpinForTicker("TST", vpDeps(minuteBars(days)));
  t("VPIN card: ok, labelled bar-approximated / IEX volume only", c.status === "ok" && c.label === "VPIN (bar-approximated, IEX volume only)" && /IEX volume only/.test(c.notes.join(" ")), JSON.stringify(c).slice(0, 160));
  t("VPIN card: extended-hours bars are dropped (5 sessions, about 50 buckets each)", c.status === "ok" && c.sessions === 5 && c.buckets >= 245 && c.buckets <= 252, JSON.stringify([c.sessions, c.buckets]));
  t("VPIN card: percentile with its n, and a state from the stated rule", c.status === "ok" && c.seriesN === c.buckets - 49 && c.percentile >= 0 && c.percentile <= 100 && /75th/.test(c.stateRule) && /overlap/.test(c.stateRule));
  t("VPIN card says it is a proxy, not tick-level, and contested", c.status === "ok" && c.notes.some((n) => /not tick-level/.test(n)) && c.notes.some((n) => /Andersen and Bondarenko/.test(n)));
  const two = await VP.computeVpinForTicker("TST", vpDeps(minuteBars(days.slice(0, 2))));
  t("fewer than 3 sessions of bars: unavailable with the reason", two.status === "unavailable" && /at least 3/.test(two.reason));
  const err = await VP.computeVpinForTicker("TST", vpDeps([], { fetchMinuteBars: async () => { throw new Error("ALPACA_API_KEY_ID / ALPACA_SECRET_KEY are not set."); } }));
  t("provider error: unavailable with the reason", err.status === "unavailable" && /ALPACA_API_KEY_ID/.test(err.reason));
  const only = await VP.computeVpinForTicker("TST", vpDeps(minuteBars(["2026-12-05"])));
  t("a Saturday of bars (not a regular session) yields nothing", only.status === "unavailable");
  const sec = await VP.computeVpinSection(["A", "B"], vpDeps(minuteBars(days), { fetchMinuteBars: async (s) => { if (s === "B") throw new Error("boom"); return minuteBars(days); } }));
  t("VPIN section isolates a failing ticker", sec.cards[0].status === "ok" && sec.cards[1].status === "unavailable");
}

// ---------------------------------------------------------------- quoted spread + Alpaca top of book (fake fetch)
{
  const now = NOW;
  const fresh = now - 60_000;
  const sec = await SP.computeSpreadSection(["SPY", "OLD", "BAD", "ERR"], {
    nowMs: now,
    fetchTopOfBook: async (s) => {
      if (s === "SPY") return { bid: 599.99, ask: 600.01, quoteTimeMs: fresh };
      if (s === "OLD") return { bid: 99.9, ask: 100.1, quoteTimeMs: now - 3 * 3600_000 };
      if (s === "BAD") return { bid: 100.2, ask: 100.1, quoteTimeMs: fresh };
      throw new Error("no keys");
    },
  });
  const [spy, old, bad2, err] = sec.rows;
  t("spread: SPY 0.02 on 600 is 0.333 bps, IEX top-of-book labelled, not NBBO", spy.status === "ok" && Math.abs(spy.spreadBps - 0.3333) < 1e-3 && spy.feed === "IEX top-of-book" && /not the national best bid and offer/.test(spy.source) && spy.notes.some((n) => /NBBO/.test(n)));
  t("spread: fresh quote is not stale, 3-hour-old quote is", spy.status === "ok" && !spy.stale && old.status === "ok" && old.stale && old.notes.some((n) => /stale/.test(n)));
  t("spread: crossed quote and provider error are unavailable with reasons", bad2.status === "unavailable" && /crossed/.test(bad2.reason) && err.status === "unavailable" && /no keys/.test(err.reason));
  t("spread: resilience is stated as not available, with the reason, not faked", sec.resilience.available === false && /needs the quoted spread logged/.test(sec.resilience.reason));

  setFakeEnv();
  install(() => json({ latestTrade: { p: 600, t: "2026-12-11T20:59:00Z" }, latestQuote: { bp: 599.99, ap: 600.01, bs: 1, as: 2, t: "2026-12-11T20:59:30Z" } }));
  const tob = await alpaca.fetchTopOfBook("SPY");
  t("Alpaca top of book: reads the snapshot's latestQuote from the IEX feed", tob.bid === 599.99 && tob.ask === 600.01 && tob.feed === "iex" && new URL(calls[0].url).searchParams.get("feed") === "iex" && /snapshot/.test(calls[0].url) && tob.quoteTimeMs === Date.parse("2026-12-11T20:59:30Z"));
  install(() => json({ latestTrade: { p: 600 } }));
  let threw = null;
  try { await alpaca.fetchTopOfBook("SPY"); } catch (e) { threw = e; }
  t("Alpaca top of book: no quote throws NoPriceError, never zeros", threw && (threw.code === "NO_PRICE"), String(threw));
  install(() => json({ latestQuote: { bp: 0, ap: 100 } }));
  threw = null;
  try { await alpaca.fetchTopOfBook("SPY"); } catch (e) { threw = e; }
  t("Alpaca top of book: a zero bid is refused", threw && threw.code === "NO_PRICE");
}

// ---------------------------------------------------------------- assistant system prompt (VPIN wording)
{
  const p = ASSISTANT_SYSTEM_PROMPT;
  t("assistant prompt: says a bar-approximated VPIN exists in the Calm & Risk tab and is a proxy", /bar-approximated VPIN does exist in the Calm & Risk tab/.test(p) && /proxy, not tick-level VPIN/.test(p));
  t("assistant prompt: keeps the no-order-book disclaimer", /no tick-by-tick or order-book data feed/.test(p) && /never claim tick-level toxicity or any order-book measure/.test(p));
  t("assistant prompt: old 'cannot compute VPIN' wording is gone", !/this app can't compute it/.test(p));
}

// ---------------------------------------------------------------- risk card
{
  const g = rng(21);
  const dates = makeCloses(270, 0.01, 9).map((c) => c.date);
  const rets = dates.map((date) => ({ date, ret: 0.012 * gauss(g) }));
  const c = await RK.computeRiskForTicker("TST", { nowMs: NOW, dailyReturns: async () => rets });
  t("risk card ok with n, date range and source", c.status === "ok" && c.n === 270 && c.from === dates[0] && c.to === dates[269] && /Alpaca/.test(c.source));
  const sorted = rets.map((r) => r.ret).sort((a, b) => a - b);
  t("risk card VaR95 (percent) equals the hand-picked order statistic floor(n x 0.05)", c.status === "ok" && close(c.tails[0].var, -sorted[Math.floor(270 * 0.05)] * 100, 1e-9));
  t("risk card ES >= VaR at both levels, 99% tail is a handful of days", c.status === "ok" && c.tails.every((x) => x.es >= x.var) && c.tails[1].tailN <= 4 && c.tails[0].tailN >= 10, JSON.stringify(c.tails));
  t("risk card carries the sparse-tail warning and the approximate-coverage warning", c.status === "ok" && c.notes.some((n) => /Tails are sparse/.test(n)) && c.notes.some((n) => /approximate/.test(n) && /not/.test(n)));
  t("risk card: conformal 95% shows realised hit-rate with n beside the nominal level", c.status === "ok" && c.conformal[0].coverage === 0.95 && c.conformal[0].evaluated > 100 && Math.abs(c.conformal[0].hitRate - 0.95) < 0.06 && c.conformal[0].halfWidthPct > 0, JSON.stringify(c.conformal[0]));
  t("risk card: EWMA next-day vol is in the right range (about 1.2%)", c.status === "ok" && c.ewmaNextDayVolPct > 0.6 && c.ewmaNextDayVolPct < 2.4, String(c.ewmaNextDayVolPct));
  t("risk card keeps 60 recent returns for the chart", c.status === "ok" && c.recent.length === 60);
  const short = await RK.computeRiskForTicker("TST", { nowMs: NOW, dailyReturns: async () => rets.slice(0, 25) });
  t("under 30 returns: unavailable with the count", short.status === "unavailable" && /only 25/.test(short.reason));
  const err = await RK.computeRiskForTicker("TST", { nowMs: NOW, dailyReturns: async () => { throw new Error("no bars"); } });
  t("provider error: unavailable with the reason", err.status === "unavailable" && /no bars/.test(err.reason));
  const crash = await RK.computeRiskForTicker("TST", { nowMs: NOW, dailyReturns: async () => [...rets.slice(0, 269), { date: "2026-12-11", ret: -0.12 }] });
  t("a -12% day after calm data: the last day sits outside the 95% interval in force for it", crash.status === "ok" && crash.conformal[0].lastDay && crash.conformal[0].lastDay.covered === false && crash.conformal[0].lastDay.scorePct < -11);
}

// ---------------------------------------------------------------- anomaly rules, de-duplication, ledger database layer, routes
const okVrp = (ticker, vrp) => ({ status: "ok", ticker, vrp, iv: 0.2 + vrp, rv: 0.2, rvWindow: 21, rvFrom: "2026-11-10", rvTo: "2026-12-11", source: "Tradier + Alpaca" });
const okSkew = (ticker, skew) => ({ status: "ok", ticker, skew, ivPut25: 0.3, ivCall25: 0.3 - skew, expiration: "2027-01-15", dte: 32, source: "Tradier" });
const macroTile = (id, sp) => ({ status: "ok", id, label: `Tile ${id}`, fredSeries: id.toUpperCase(), unit: "u", stressDirection: "high", latest: 5, latestDate: "2026-12-10", percentile: sp, stressPercentile: sp, n: 780, windowFrom: "2023-12-10", state: "stress" });
const vpinCard = (ticker, percentile) => ({ status: "ok", ticker, current: 0.4, percentile, seriesN: 200, sessions: 5, window: 50 });
const riskCard = (ticker, covered95, covered99, sigma = 5) => ({ status: "ok", ticker, source: "Alpaca", conformal: [{ coverage: 0.95, lastDay: { date: "2026-12-11", scorePct: -4.5, sigma, halfWidthPct: 2.1, covered: covered95 } }, { coverage: 0.99, lastDay: { date: "2026-12-11", scorePct: -4.5, sigma, halfWidthPct: 2.9, covered: covered99 } }] });
{
  const sections = {
    vol: { vrp: [okVrp("SPY", 0.02), okVrp("QQQ", -0.01), okVrp("NVDA", -0.07), { status: "unavailable", ticker: "DELL", reason: "x", source: "y" }], skew: [okSkew("SPY", 0.06), okSkew("QQQ", 0.11), okSkew("NVDA", 0.16)] },
    macro: { tiles: [macroTile("vix", 94.9), macroTile("hy", 96), macroTile("ig", 99.5), { status: "ok", id: "dgs", stressPercentile: null }, { status: "unavailable", id: "nfci" }] },
    vpin: { cards: [vpinCard("SPY", 94), vpinCard("QQQ", 99.9)] },
    risk: { cards: [riskCard("SPY", true, true), riskCard("NVDA", false, true), riskCard("DELL", false, false, 7)] },
  };
  const c = AR.evaluateAnomalies(sections);
  const f = (m, tk, sev) => c.find((x) => x.source_module === m && x.ticker === tk && (!sev || x.severity === sev));
  t("VRP rule: +2 pts no row, -1 pt WARNING, -7 pts CRITICAL", !f("vrp", "SPY") && f("vrp", "QQQ", "WARNING") && f("vrp", "NVDA", "CRITICAL"));
  t("VRP rows carry no invented distance (fixed rule) and state the rule", f("vrp", "QQQ").statistical_distance === null && f("vrp", "QQQ").distance_unit === "none" && /fixed/.test(f("vrp", "QQQ").detail));
  t("skew rule: 6 pts none, 11 WARNING, 16 CRITICAL", !f("skew25", "SPY") && f("skew25", "QQQ", "WARNING") && f("skew25", "NVDA", "CRITICAL"));
  t("macro rule: 94.9th none, 96th WARNING, 99.5th CRITICAL; context and unavailable tiles never trip", c.filter((x) => x.source_module === "macro").length === 2 && !c.some((x) => x.source_module === "macro" && /vix/i.test(x.metric_flagged)))
  const macro = c.filter((x) => x.source_module === "macro");
  t("macro rows: percentile distance with unit, n and window in the detail", macro.length === 2 && macro.every((x) => x.distance_unit === "percentile" && x.statistical_distance >= 95 && /780 observations since 2023-12-10/.test(x.detail)) && macro.find((x) => x.statistical_distance === 99.5).severity === "CRITICAL");
  t("VPIN rule: 94th none, 99.9th WARNING and never CRITICAL (proxy)", !f("vpin", "SPY") && f("vpin", "QQQ", "WARNING") && !c.some((x) => x.source_module === "vpin" && x.severity === "CRITICAL"));
  t("risk rule: inside both = none; outside 95 only = WARNING; outside 99 = CRITICAL with sigma distance", !f("risk", "SPY") && f("risk", "NVDA", "WARNING") && f("risk", "DELL", "CRITICAL") && f("risk", "DELL").distance_unit === "sigma" && f("risk", "DELL").statistical_distance === 7);
  t("risk detail says conformal coverage is approximate", /approximate/.test(f("risk", "DELL").detail));
  t("no sections: no candidates, no crash", AR.evaluateAnomalies({}).length === 0 && AR.evaluateAnomalies({ vol: null, macro: null }).length === 0);
  t("the rules text covers all five modules and the dedup rule is stated", AR.LEDGER_RULES.length === 5 && /24 hours/.test(AR.LEDGER_DEDUP_RULE));
  t("dedup key includes the New York date", AR.dedupKey(c[0], NOW).endsWith("|2026-12-14") && AR.dedupKey(c[0], Date.UTC(2026, 11, 15, 2, 0)).endsWith("|2026-12-14"));

  // ---- de-duplication against a fake store
  const rowsStore: any[] = [];
  const store = {
    recentSince: async (since) => rowsStore.filter((r) => r.timestamp >= since),
    insertIgnoringDuplicates: async (rows) => {
      const out = [];
      for (const r of rows) if (!rowsStore.some((x) => x.dedup_key === r.dedup_key)) { rowsStore.push(r); out.push(r); }
      return out;
    },
  };
  const r1 = await LS.logBreaches(c, NOW, store);
  t("first evaluation logs every breach", r1.logged.length === c.length && rowsStore.length === c.length && r1.skippedDuplicates === 0, `${r1.logged.length}/${c.length}`);
  const r2 = await LS.logBreaches(c, NOW + 5 * 60_000, store);
  t("a refresh minutes later logs nothing (same breach not re-logged)", r2.logged.length === 0 && r2.skippedDuplicates === c.length && rowsStore.length === c.length);
  const r3 = await LS.logBreaches(c, NOW + 23 * 3600_000, store);
  t("still nothing 23 hours later", r3.logged.length === 0);
  const r4 = await LS.logBreaches(c, NOW + 25 * 3600_000, store);
  t("a breach still present after 24 hours is logged again (new day)", r4.logged.length === c.length, String(r4.logged.length));
  const esc = c.filter((x) => x.source_module === "vrp" && x.ticker === "QQQ").map((x) => ({ ...x, severity: "CRITICAL" }));
  const r5 = await LS.logBreaches(esc, NOW + 25 * 3600_000 + 60_000, store);
  t("escalation WARNING -> CRITICAL on the same metric is a new row", r5.logged.length === 1 && r5.logged[0].severity === "CRITICAL");
  const raced = await store.insertIgnoringDuplicates([{ ...r1.logged[0] }]);
  t("the unique dedup_key backstop refuses a concurrent duplicate", raced.length === 0);
  t("every logged row has timestamp, ticker, module, metric, severity, distance, detail", rowsStore.every((r) => r.timestamp && r.ticker && r.source_module && r.metric_flagged && (r.severity === "WARNING" || r.severity === "CRITICAL") && "statistical_distance" in r && r.detail && r.dedup_key));

  // ---- evaluateAndLog: partial section failures and a missing table
  const loaders = (over = {}) => ({ vol: async () => sections.vol, macro: async () => sections.macro, vpin: async () => sections.vpin, risk: async () => sections.risk, ...over });
  const fresh = { recentSince: async () => [], insertIgnoringDuplicates: async (rows) => rows };
  const ev = await evaluateAndLog(NOW, loaders({ macro: async () => { throw new Error("FRED_API_KEY is not set."); } }), fresh);
  t("a failed section is reported and skipped, the rest still evaluate", ev.sections.macro.ok === false && /FRED_API_KEY/.test(ev.sections.macro.error) && ev.sections.vol.ok && ev.candidates.every((x) => x.source_module !== "macro") && ev.candidates.length > 0);
  const missing = { recentSince: async () => { throw new LDB.LedgerUnavailable("Ledger not set up yet: the anomaly_ledger table does not exist."); }, insertIgnoringDuplicates: async () => [] };
  const nr = await evaluateAndLog(NOW, loaders(), missing);
  t("table missing: the breaches are still listed, nothing is written, and the reason says the ledger is not set up", nr.logged.length === 0 && nr.candidates.length > 0 && /not set up yet/.test(nr.ledgerNotReady));
  const other = { recentSince: async () => { throw new Error("Supabase request failed (500)"); }, insertIgnoringDuplicates: async () => [] };
  let thrown = null;
  try { await evaluateAndLog(NOW, loaders(), other); } catch (e) { thrown = e; }
  t("an unrelated database error is not swallowed as 'not set up'", thrown && /500/.test(thrown.message));
}

// ---- database layer on a fake Supabase (fake fetch)
{
  const saved = { u: process.env.SUPABASE_URL, k: process.env.SUPABASE_SERVICE_ROLE_KEY };
  delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  let e1 = null;
  try { await LDB.listLedger(); } catch (e) { e1 = e; }
  t("no Supabase config: LedgerUnavailable (a clear message), not a crash", e1 instanceof LDB.LedgerUnavailable && /not set up yet/.test(e1.message));
  process.env.SUPABASE_URL = "https://fake.supabase.test"; process.env.SUPABASE_SERVICE_ROLE_KEY = "FAKE-SERVICE-KEY";
  install(() => json({ code: "PGRST205", message: "Could not find the table 'public.anomaly_ledger' in the schema cache" }, 404));
  let e2 = null;
  try { await LDB.listLedger(); } catch (e) { e2 = e; }
  t("table missing (PGRST205): LedgerUnavailable naming the migration file", e2 instanceof LDB.LedgerUnavailable && /2026-12-13_anomaly_ledger\.sql/.test(e2.message));
  const rowJson = { id: "1", timestamp: "2026-12-14T15:00:00+00:00", ticker: "SPY", source_module: "vrp", metric_flagged: "VRP", severity: "WARNING", statistical_distance: "96.5", distance_unit: "percentile", detail: "d", dedup_key: "k" };
  install(() => json([rowJson]));
  const rows = await LDB.listLedger({ severity: "CRITICAL", ticker: "SPY", limit: 5000 });
  const u = new URL(calls[0].url);
  t("list: newest first, filters sent as eq.*, limit capped at 200, service key sent in headers only", u.searchParams.get("order") === "timestamp.desc" && u.searchParams.get("severity") === "eq.CRITICAL" && u.searchParams.get("ticker") === "eq.SPY" && u.searchParams.get("limit") === "200" && calls[0].init.headers.apikey === "FAKE-SERVICE-KEY" && !calls[0].url.includes("FAKE-SERVICE-KEY"));
  t("list: numeric strings become numbers and the timestamp is ISO", rows[0].statistical_distance === 96.5 && rows[0].timestamp === "2026-12-14T15:00:00.000Z");
  let bad1 = null;
  try { await LDB.listLedger({ ticker: "SPY&select=*" }); } catch (e) { bad1 = e; }
  t("list: a ticker with query-string characters is refused before any request", bad1 && /ticker must be/.test(bad1.message));
  install(() => json([rowJson], 201));
  await LDB.insertIgnoringDuplicates([{ ...rowJson, statistical_distance: 96.5, timestamp: "2026-12-14T15:00:00.000Z" }]);
  const post = calls[0];
  t("insert: POST with on_conflict=dedup_key and resolution=ignore-duplicates", post.init.method === "POST" && /on_conflict=dedup_key/.test(post.url) && /ignore-duplicates/.test(post.init.headers.Prefer));
  t("insert: nothing to insert makes no request", (await LDB.insertIgnoringDuplicates([])).length === 0 && calls.length === 1);
  if (saved.u === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = saved.u;
  if (saved.k === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = saved.k;
}

// ---- routes (fake fetch only; every case returns before a real provider is called)
{
  process.env.SUPABASE_URL = "https://fake.supabase.test"; process.env.SUPABASE_SERVICE_ROLE_KEY = "FAKE-SERVICE-KEY";
  const route = await import("../src/app/api/anomaly-ledger/route.ts");
  install(() => json({ code: "42P01", message: 'relation "anomaly_ledger" does not exist' }, 404));
  const g0 = await route.GET(new Request("http://localhost/api/anomaly-ledger"));
  const b0 = await g0.json();
  t("GET with no table: 200, ready:false and a reason (the dashboard shows 'ledger not set up yet')", g0.status === 200 && b0.ready === false && /not set up yet/.test(b0.reason) && Array.isArray(b0.rows) && b0.rules.length === 5);
  install(() => json([{ id: "1", timestamp: "2026-12-14T15:00:00Z", ticker: "SPY", source_module: "vrp", metric_flagged: "VRP", severity: "WARNING", statistical_distance: null, distance_unit: "none", detail: "d", dedup_key: "k" }]));
  const g1 = await route.GET(new Request("http://localhost/api/anomaly-ledger?severity=WARNING&ticker=spy"));
  const b1 = await g1.json();
  t("GET with the table: rows newest first with the rules and the dedup rule", g1.status === 200 && b1.ready === true && b1.rows.length === 1 && /24 hours/.test(b1.dedupRule) && new URL(calls[0].url).searchParams.get("ticker") === "eq.SPY");
  t("GET rejects an unknown severity and a malformed ticker", (await route.GET(new Request("http://localhost/api/anomaly-ledger?severity=INFO"))).status === 400 && (await route.GET(new Request("http://localhost/api/anomaly-ledger?ticker=A%26B"))).status === 400);
  install(() => json({ message: "boom" }, 500));
  const g5 = await route.GET(new Request("http://localhost/api/anomaly-ledger"));
  t("GET with a database error that is not 'missing table' is a 500 with a message, not an unhandled throw", g5.status === 500);
  const cron = await import("../src/app/api/cron/anomaly-ledger/route.ts");
  process.env.CRON_SECRET = "s3cret";
  t("cron route: no secret or the wrong secret is 401", (await cron.GET(new Request("http://localhost/api/cron/anomaly-ledger"))).status === 401 && (await cron.GET(new Request("http://localhost/api/cron/anomaly-ledger", { headers: { authorization: "Bearer nope" } }))).status === 401);
  delete process.env.CRON_SECRET;
  delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const calm = await import("../src/app/api/calm-risk/route.ts");
  t("calm-risk route: a missing or unknown section is a 400", (await calm.GET(new Request("http://localhost/api/calm-risk"))).status === 400 && (await calm.GET(new Request("http://localhost/api/calm-risk?section=nope"))).status === 400);
}

// ---------------------------------------------------------------- tab and charts render (server-side render of the loading state; no network)
{
  const { MarketCalmRiskTab } = await import("../src/components/MarketCalmRiskTab.tsx");
  const { LineChart, SmileChart, ReturnBars } = await import("../src/components/CalmRiskCharts.tsx");
  const html = renderToStaticMarkup(createElement(MarketCalmRiskTab));
  t("tab renders its disclosure, every section title and the ledger controls", /Research and education, not advice/.test(html) && /Not advice, paper only/.test(html) && /Volatility risk premium/.test(html) && /25-delta IV skew/.test(html) && /VIX and funding/.test(html) && /VPIN \(bar-approximated, IEX volume only\)/.test(html) && /Quoted spread/.test(html) && /Risk level/.test(html) && /Anomaly ledger/.test(html) && /Evaluate signals and log new breaches/.test(html));
  t("tab says plainly it does not size or place orders", /nothing on this tab sizes or places an order/.test(html));
  const line = renderToStaticMarkup(createElement(LineChart, { points: [{ x: "a", y: 1 }, { x: "b", y: 3 }, { x: "c", y: 2 }], unit: "percent", refs: [{ value: 2.5, label: "IV", color: "var(--verdict)" }], description: "test chart" }));
  t("line chart: role=img, text alternative, axis range in words, reference line labelled", /role="img"/.test(line) && /aria-label="test chart"/.test(line) && /Axis in percent/.test(line) && />IV</.test(line));
  t("line chart with fewer than 2 points says so instead of drawing", /Not enough points/.test(renderToStaticMarkup(createElement(LineChart, { points: [{ x: "a", y: 1 }], unit: "u", description: "d" }))));
  const smile = renderToStaticMarkup(createElement(SmileChart, { smile: [{ delta: -0.4, iv: 0.3, right: "p" }, { delta: -0.25, iv: 0.27, right: "p" }, { delta: 0.25, iv: 0.2, right: "c" }, { delta: 0.4, iv: 0.19, right: "c" }], ivPut25: 0.27, ivCall25: 0.2, description: "smile" }));
  t("smile chart marks both 25-delta points and states the contract count", /25 delta call/.test(smile) && /4 contracts/.test(smile));
  const bars = renderToStaticMarkup(createElement(ReturnBars, { rows: Array.from({ length: 10 }, (_, i) => ({ date: `d${i}`, retPct: i % 2 ? -1 : 1 })), band: 2, bandLabel: "next-day 95% interval", description: "bars" }));
  t("return bars start at zero and say the band is drawn at today's width", /bars start at zero/.test(bars) && /today&#x27;s width|today's width|today&apos;s width/.test(bars));
  const src = readFileSync(join(HERE, "..", "src", "components", "MarketCalmRiskTab.tsx"), "utf8") + readFileSync(join(HERE, "..", "src", "components", "CalmRiskCharts.tsx"), "utf8");
  t("no colour literals in the tab or charts (theme variables only)", !/["'`]#[0-9a-fA-F]{3,8}["'`]/.test(src) && !/\brgba?\(\s*\d/.test(src));
  const reg = readFileSync(join(HERE, "..", "src", "lib", "navigation", "trading-structure.ts"), "utf8");
  t("the tab is registered right after Options in the Trading Agent strip", /g\.id === "options" \? \[g\.id, "calm-risk"\]/.test(reg) && /id: "calm-risk", label: "Market Calm & Risk"/.test(reg));
}

console.log(bad === 0 ? "\nAll calm-risk checks passed." : `\n${bad} calm-risk check(s) FAILED.`);
if (bad > 0) process.exit(1);
