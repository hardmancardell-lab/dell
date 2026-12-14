// VIX and the funding / credit stress tiles, from FRED. Fetching is injected (deps) so the offline tests run on a recorded fixture.
import { percentileRank } from "./math";
import type { MacroSection, MacroTile } from "./types";

export interface FredObs {
  date: string;
  value: number | null;
}

export interface MacroDeps {
  nowMs: number;
  /** Observations oldest first, `limit` counted back from the newest (same contract as fetchFredSeries in src/lib/data/fred.ts). */
  fetchSeries(seriesId: string, limit: number): Promise<FredObs[]>;
}

interface TileSpec {
  id: string;
  label: string;
  series: string;
  unit: string;
  dir: "high" | "low" | "none";
  limit: number;
  note?: string;
  /** Derived tile: first minus second, matched on identical dates. */
  derived?: [string, string];
}

/** Percentile (in the stress direction) at or above which a tile is "watch" and "stress". Stated on every tile. */
export const WATCH_PCT = 75;
export const STRESS_PCT = 90;
export const WINDOW_YEARS = 3;

export const MACRO_TILES: TileSpec[] = [
  { id: "vix", label: "VIX (S&P 500 30-day implied vol)", series: "VIXCLS", unit: "index points", dir: "high", limit: 900, note: "FRED VIXCLS is the Cboe close, available with a one business day lag. Cboe-sourced: display rights for other users are unconfirmed, so treat this as an internal view." },
  { id: "hy-oas", label: "High-yield credit spread (ICE BofA US HY OAS)", series: "BAMLH0A0HYM2", unit: "percentage points", dir: "high", limit: 900 },
  { id: "ig-oas", label: "Investment-grade credit spread (ICE BofA US Corporate OAS)", series: "BAMLC0A0CM", unit: "percentage points", dir: "high", limit: 900 },
  { id: "nfci", label: "Chicago Fed National Financial Conditions Index", series: "NFCI", unit: "index (0 = average; above 0 = tighter than average)", dir: "high", limit: 200, note: "Weekly." },
  { id: "stlfsi", label: "St. Louis Fed Financial Stress Index", series: "STLFSI4", unit: "index (0 = average stress)", dir: "high", limit: 200, note: "Weekly." },
  { id: "t10y2y", label: "Yield curve: 10-year minus 2-year Treasury", series: "T10Y2Y", unit: "percentage points", dir: "low", limit: 900, note: "Below 0 is an inverted curve; the stress direction here is LOW." },
  { id: "t10y3m", label: "Yield curve: 10-year minus 3-month Treasury", series: "T10Y3M", unit: "percentage points", dir: "low", limit: 900, note: "Below 0 is an inverted curve; the stress direction here is LOW." },
  { id: "dgs3mo", label: "3-month Treasury bill yield (constant maturity)", series: "DGS3MO", unit: "percent", dir: "none", limit: 900, note: "A level, not a stress gauge: no calm/watch/stress state is assigned." },
  { id: "sofr-bill", label: "Funding spread: SOFR minus 3-month T-bill (DTB3)", series: "SOFR-DTB3", unit: "percentage points", dir: "high", limit: 900, derived: ["SOFR", "DTB3"], note: "Secured overnight financing rate minus the 3-month bill rate, on matching dates. A high value means overnight repo funding is dearer than bills. SOFR also jumps around month-end, quarter-end and Treasury settlement dates, so a one-day spike can be calendar, not stress." },
];

export const NOT_INCLUDED = [
  "TED spread (TEDRATE): ended with LIBOR (discontinued 2022); not used.",
  "VVIX (vol of vol): not on FRED; a Cboe history file would be needed and display rights are unconfirmed.",
];

const msg = (e: unknown) => (e instanceof Error ? e.message : "unknown error");

function windowStart(latestDate: string): string {
  const d = new Date(`${latestDate}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() - WINDOW_YEARS);
  return d.toISOString().slice(0, 10);
}

export function stateFromStressPercentile(p: number): "calm" | "watch" | "stress" {
  return p >= STRESS_PCT ? "stress" : p >= WATCH_PCT ? "watch" : "calm";
}

const RULE = `Own-history rule: the latest value's percentile within the trailing ${WINDOW_YEARS} years of the same series, read in the stress direction. Calm below the ${WATCH_PCT}th percentile, watch from the ${WATCH_PCT}th, stress from the ${STRESS_PCT}th. Percentiles describe how unusual a reading is against recent history, not how risky it is in absolute terms.`;

export function buildTile(spec: TileSpec, obs: FredObs[]): MacroTile | { reason: string } {
  const clean = obs.filter((o): o is { date: string; value: number } => o.value !== null && Number.isFinite(o.value)).sort((a, b) => a.date.localeCompare(b.date));
  if (clean.length === 0) return { reason: "FRED returned no usable observations" };
  const last = clean[clean.length - 1];
  const from = windowStart(last.date);
  const win = clean.filter((o) => o.date >= from);
  if (win.length < 30) return { reason: `only ${win.length} observations in the trailing ${WINDOW_YEARS} years; at least 30 are needed for a percentile` };
  const p = percentileRank(win.map((o) => o.value), last.value);
  const stressP = p === null ? null : spec.dir === "low" ? 100 - p : spec.dir === "high" ? p : null;
  return {
    id: spec.id,
    label: spec.label,
    fredSeries: spec.series,
    unit: spec.unit,
    stressDirection: spec.dir,
    status: "ok",
    latest: last.value,
    latestDate: last.date,
    percentile: p,
    n: win.length,
    windowFrom: win[0].date,
    stressPercentile: stressP,
    state: stressP === null ? "context" : stateFromStressPercentile(stressP),
    stateRule: spec.dir === "none" ? "No state assigned: this series is a level with no stress direction." : RULE,
    history: win.slice(-260).map((o) => ({ date: o.date, value: o.value })),
    ...(spec.derived ? { derivedFrom: spec.derived } : {}),
    ...(spec.note ? { note: spec.note } : {}),
  };
}

/** a - b on dates present in both series. */
export function differenceSeries(a: FredObs[], b: FredObs[]): FredObs[] {
  const bm = new Map(b.filter((o) => o.value !== null).map((o) => [o.date, o.value as number]));
  const out: FredObs[] = [];
  for (const o of a) {
    const bv = bm.get(o.date);
    if (o.value !== null && bv !== undefined) out.push({ date: o.date, value: Math.round((o.value - bv) * 1e6) / 1e6 });
  }
  return out;
}

export async function computeMacroSection(deps: MacroDeps): Promise<MacroSection> {
  const cache = new Map<string, Promise<FredObs[]>>();
  const get = (id: string, limit: number) => {
    if (!cache.has(id)) cache.set(id, deps.fetchSeries(id, limit));
    return cache.get(id)!;
  };
  const tiles = await Promise.all(
    MACRO_TILES.map(async (spec): Promise<MacroSection["tiles"][number]> => {
      try {
        const obs = spec.derived ? differenceSeries(await get(spec.derived[0], spec.limit), await get(spec.derived[1], spec.limit)) : await get(spec.series, spec.limit);
        const r = buildTile(spec, obs);
        return "reason" in r ? { status: "unavailable", id: spec.id, label: spec.label, fredSeries: spec.series, reason: r.reason } : r;
      } catch (e) {
        return { status: "unavailable", id: spec.id, label: spec.label, fredSeries: spec.series, reason: msg(e) };
      }
    }),
  );
  return {
    section: "macro",
    generatedAt: new Date(deps.nowMs).toISOString(),
    source: "FRED (St. Louis Fed). Daily series carry a one business day lag; NFCI and STLFSI4 are weekly. Series IDs were checked against FRED on 2026-12-13.",
    tiles,
    notIncluded: NOT_INCLUDED,
  };
}
