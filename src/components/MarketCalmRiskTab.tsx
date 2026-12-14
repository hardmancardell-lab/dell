"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ResearchNotice } from "./ResearchNotice";
import { LineChart, ReturnBars, SmileChart } from "./CalmRiskCharts";
import type {
  CalmState,
  LedgerRow,
  MacroSection,
  MacroTile,
  RiskCard,
  RiskSection,
  Severity,
  SkewCard,
  SpreadRow,
  SpreadSection,
  TickerResult,
  VolSection,
  VpinCard,
  VpinSection,
  VrpCard,
} from "@/lib/calm-risk/types";
import { CALM_RISK_SYMBOLS } from "@/lib/calm-risk/types";

// Renders inside the .jarvis scope that page.tsx (NavScope) provides, like the News tab.

type Load<T> = { status: "loading" } | { status: "error"; message: string } | { status: "done"; data: T };

function useSection<T>(name: string) {
  const [state, setState] = useState<Load<T>>({ status: "loading" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch(`/api/calm-risk?section=${name}`);
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`);
        if (live) setState({ status: "done", data: json as T });
      } catch (e) {
        if (live) setState({ status: "error", message: e instanceof Error ? e.message : "Unknown error" });
      }
    })();
    return () => {
      live = false;
    };
  }, [name, tick]);
  const reload = useCallback(() => {
    setState({ status: "loading" });
    setTick((n) => n + 1);
  }, []);
  return { state, reload };
}

// ---------------------------------------------------------------- small shared pieces

const fmtWhen = (iso: string | null | undefined) =>
  iso ? `${new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })} ET` : "unknown time";
const pct1 = (frac: number) => `${(frac * 100).toFixed(1)}%`;
const pts1 = (frac: number) => `${frac >= 0 ? "+" : ""}${(frac * 100).toFixed(1)} pts`;

const STATE_LABEL: Record<CalmState | "context", string> = { calm: "Calm", watch: "Watch", stress: "Stress", context: "Context only" };

function StateBadge({ state }: { state: CalmState | "context" }) {
  const cls = state === "calm" ? "jv-badge c-signal" : state === "stress" ? "jv-badge c-danger" : "jv-badge c-neutral";
  return (
    <span className={cls} style={state === "watch" ? { color: "var(--verdict)", borderColor: "var(--verdict-dim)" } : undefined}>
      {STATE_LABEL[state]}
    </span>
  );
}

function SectionHeader({ title, onReload, loading, children }: { title: string; onReload?: () => void; loading?: boolean; children?: ReactNode }) {
  return (
    <div className="mb-3">
      <div className="flex items-center justify-between">
        <div className="jv-strip-title" style={{ margin: 0 }}>{title}</div>
        {onReload && (
          <button type="button" onClick={onReload} disabled={loading} className="jv-btn" style={{ padding: "6px 16px" }}>
            {loading ? "Loading…" : "Refresh"}
          </button>
        )}
      </div>
      {children && <p className="text-sm mt-2" style={{ color: "var(--text-2)" }}>{children}</p>}
    </div>
  );
}

function Provenance({ n, asOf, source }: { n?: string; asOf: string | null; source: string }) {
  return (
    <p className="text-xs mt-2" style={{ color: "var(--text-2)" }}>
      {n ? `${n}. ` : ""}As of {fmtWhen(asOf)}. Source: {source}.
    </p>
  );
}

function Notes({ notes, rule }: { notes: string[]; rule?: string }) {
  return (
    <details className="mt-2">
      <summary className="text-xs cursor-pointer" style={{ color: "var(--text-1)" }}>How this is built and what is approximate</summary>
      <ul className="text-xs mt-1 flex flex-col gap-1" style={{ color: "var(--text-2)", paddingLeft: 16, listStyle: "disc" }}>
        {rule && <li><b style={{ color: "var(--text-1)" }}>State rule:</b> {rule}</li>}
        {notes.map((n) => <li key={n.slice(0, 40)}>{n}</li>)}
      </ul>
    </details>
  );
}

function Unavailable({ ticker, reason, source }: { ticker?: string; reason: string; source?: string }) {
  return (
    <div className="jv-card">
      <div className="jv-br-b" />
      {ticker && <div className="text-sm font-mono font-medium mb-1" style={{ color: "var(--text-0)" }}>{ticker}</div>}
      <div className="text-sm" style={{ color: "var(--text-1)" }}><b>Not available:</b> {reason}</div>
      {source && <div className="text-xs mt-1" style={{ color: "var(--text-2)" }}>Source: {source}</div>}
    </div>
  );
}

function SectionBody<T>({ state, children }: { state: Load<T>; children: (data: T) => ReactNode }) {
  if (state.status === "loading") return <p className="text-sm" style={{ color: "var(--text-2)" }} role="status">Loading…</p>;
  if (state.status === "error") return <p className="text-sm" style={{ color: "var(--text-1)" }} role="alert"><b>Not available:</b> {state.message}</p>;
  return <>{children(state.data)}</>;
}

function Big({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <div className="jv-label">{label}</div>
      <div className="font-mono" style={{ color: "var(--text-0)", fontSize: 18 }}>{value}</div>
      {sub && <div className="text-xs" style={{ color: "var(--text-2)" }}>{sub}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- 1. VRP

function VrpTile({ c }: { c: TickerResult<VrpCard> }) {
  if (c.status !== "ok") return <Unavailable ticker={c.ticker} reason={c.reason} source={c.source} />;
  return (
    <div className="jv-card">
      <div className="jv-br-b" />
      <div className="flex items-center justify-between mb-2">
        <div className="text-sm font-mono font-medium" style={{ color: "var(--text-0)" }}>{c.ticker}</div>
        <StateBadge state={c.state} />
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Big label="VRP (IV minus RV)" value={pts1(c.vrp)} />
        <Big label="30-day ATM IV" value={pct1(c.iv)} sub={c.ivMethod === "interpolated" ? "interpolated" : "single expiry"} />
        <Big label="21-day realised" value={pct1(c.rv)} sub={`${c.rvFrom} to ${c.rvTo}`} />
      </div>
      <p className="text-xs mt-2" style={{ color: "var(--text-2)" }}>{c.horizonMatch}</p>
      <div className="mt-2">
        <LineChart
          points={c.rvHistory.map((h) => ({ x: h.date, y: h.rv * 100 }))}
          unit="percent, annualised"
          refs={[{ value: c.iv * 100, label: `30-day IV ${(c.iv * 100).toFixed(1)}%`, color: "var(--verdict)" }]}
          description={`${c.ticker} rolling 21-day realised volatility over the past year with today's 30-day implied volatility as a dashed line.`}
        />
      </div>
      <p className="text-xs mt-2" style={{ color: "var(--text-1)" }}>
        Realised vol is at the {c.rvPercentile === null ? "n/a" : c.rvPercentile.toFixed(0)}th percentile of its own past year (n = {c.rvHistoryN} rolling windows). {c.vrpPercentileNote}
      </p>
      {c.delayed && <p className="text-xs mt-1" style={{ color: "var(--verdict)" }}>Option quotes are delayed about 15 minutes ({c.feed}).</p>}
      <Provenance n={`n = ${c.rvWindow} daily returns for RV, ${c.ivExpirations.length} expir${c.ivExpirations.length === 1 ? "y" : "ies"} for IV`} asOf={c.asOf} source={c.source} />
      <Notes notes={c.notes} rule={c.stateRule} />
    </div>
  );
}

function VrpSection({ state, reload }: { state: Load<VolSection>; reload: () => void }) {
  return (
    <section>
      <SectionHeader title="Volatility risk premium (VRP)" onReload={reload} loading={state.status === "loading"}>
        VRP is implied volatility minus realised volatility for each name: how much more the options market charges than the stock has actually moved.
        Positive is the usual state; negative means recent movement has outrun what options price.
      </SectionHeader>
      <SectionBody state={state}>
        {(d) => <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">{d.vrp.map((c) => <VrpTile key={c.ticker} c={c} />)}</div>}
      </SectionBody>
    </section>
  );
}

// ---------------------------------------------------------------- 2. 25-delta skew

function SkewTile({ c }: { c: TickerResult<SkewCard> }) {
  if (c.status !== "ok") return <Unavailable ticker={c.ticker} reason={c.reason} source={c.source} />;
  return (
    <div className="jv-card">
      <div className="jv-br-b" />
      <div className="flex items-center justify-between mb-2">
        <div className="text-sm font-mono font-medium" style={{ color: "var(--text-0)" }}>{c.ticker}</div>
        <StateBadge state={c.state} />
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Big label="25-delta IV skew" value={pts1(c.skew)} sub="put IV minus call IV" />
        <Big label="25-delta put IV" value={pct1(c.ivPut25)} />
        <Big label="25-delta call IV" value={pct1(c.ivCall25)} />
      </div>
      <p className="text-xs mt-2" style={{ color: "var(--text-1)" }}>
        Expiry used: {c.expiration} ({c.dte.toFixed(0)} calendar days){c.horizonMatched ? "" : ", not close to 30 days"}.
      </p>
      <div className="mt-2">
        <SmileChart smile={c.smile} ivPut25={c.ivPut25} ivCall25={c.ivCall25} description={`${c.ticker} implied volatility by delta for the ${c.expiration} expiry, with the 25-delta put and call marked.`} />
      </div>
      <p className="text-xs mt-2" style={{ color: "var(--text-1)" }}>{c.percentileNote}</p>
      {c.delayed && <p className="text-xs mt-1" style={{ color: "var(--verdict)" }}>Option quotes are delayed about 15 minutes ({c.feed}).</p>}
      <Provenance n={`n = ${c.nPuts} put and ${c.nCalls} call contracts`} asOf={c.asOf} source={c.source} />
      <Notes notes={c.notes} rule={c.stateRule} />
    </div>
  );
}

function SkewSection({ state, reload }: { state: Load<VolSection>; reload: () => void }) {
  return (
    <section>
      <SectionHeader title="25-delta IV skew" onReload={reload} loading={state.status === "loading"}>
        The implied vol of a 25-delta put minus that of a 25-delta call, from per-contract IV and a computed delta. This is NOT the Options dashboard&apos;s
        &quot;Put/Call Flow Skew&quot;, which is a ratio of put to call trading volume.
      </SectionHeader>
      <SectionBody state={state}>
        {(d) => <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">{d.skew.map((c) => <SkewTile key={c.ticker} c={c} />)}</div>}
      </SectionBody>
    </section>
  );
}

// ---------------------------------------------------------------- 3. VIX and funding / credit stress

function MacroCard({ tile }: { tile: MacroSection["tiles"][number] }) {
  if (tile.status !== "ok") return <Unavailable ticker={tile.fredSeries} reason={`${tile.label}: ${tile.reason}`} source="FRED" />;
  const t: MacroTile = tile;
  return (
    <div className="jv-card">
      <div className="jv-br-b" />
      <div className="flex items-start justify-between gap-2 mb-1">
        <div className="text-sm" style={{ color: "var(--text-0)" }}>{t.label}</div>
        <StateBadge state={t.state} />
      </div>
      <div className="font-mono" style={{ color: "var(--text-0)", fontSize: 20 }}>{t.latest.toFixed(2)}</div>
      <div className="text-xs" style={{ color: "var(--text-2)" }}>{t.unit}; {t.fredSeries} on {t.latestDate}</div>
      <div className="mt-2">
        <LineChart points={t.history.map((h) => ({ x: h.date, y: h.value }))} unit={t.unit} decimals={2} description={`${t.label}, ${t.history.length} observations to ${t.latestDate}.`} />
      </div>
      <p className="text-xs mt-2" style={{ color: "var(--text-1)" }}>
        {t.percentile === null ? "No percentile." : `${t.percentile.toFixed(0)}th percentile of its own trailing 3 years`}
        {t.stressDirection === "low" ? " (low is stress here)" : ""} (n = {t.n} observations since {t.windowFrom}).
      </p>
      <Provenance asOf={`${t.latestDate}T21:00:00Z`} source={`FRED ${t.fredSeries}${t.derivedFrom ? ` (derived: ${t.derivedFrom[0]} minus ${t.derivedFrom[1]})` : ""}`} />
      <Notes notes={t.note ? [t.note] : []} rule={t.stateRule} />
    </div>
  );
}

function MacroSectionView({ state, reload }: { state: Load<MacroSection>; reload: () => void }) {
  return (
    <section>
      <SectionHeader title="VIX and funding / credit stress" onReload={reload} loading={state.status === "loading"}>
        Each tile is read against its own last three years, in the stress direction. Daily FRED series arrive with a one business day lag.
      </SectionHeader>
      <SectionBody state={state}>
        {(d) => (
          <>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">{d.tiles.map((t) => <MacroCard key={t.id} tile={t} />)}</div>
            <p className="text-xs mt-3" style={{ color: "var(--text-2)" }}>{d.source}</p>
            <ul className="text-xs mt-1" style={{ color: "var(--text-2)", paddingLeft: 16, listStyle: "disc" }}>
              {d.notIncluded.map((n) => <li key={n.slice(0, 20)}>Left out on purpose: {n}</li>)}
            </ul>
          </>
        )}
      </SectionBody>
    </section>
  );
}

// ---------------------------------------------------------------- 4. VPIN

function VpinTile({ c }: { c: TickerResult<VpinCard> }) {
  if (c.status !== "ok") return <Unavailable ticker={c.ticker} reason={c.reason} source={c.source} />;
  return (
    <div className="jv-card">
      <div className="jv-br-b" />
      <div className="flex items-center justify-between mb-1">
        <div className="text-sm font-mono font-medium" style={{ color: "var(--text-0)" }}>{c.ticker}</div>
        <StateBadge state={c.state} />
      </div>
      <div className="text-xs mb-2" style={{ color: "var(--verdict)" }}>{c.label}</div>
      <div className="grid grid-cols-3 gap-3">
        <Big label="VPIN" value={c.current.toFixed(3)} sub="0 balanced, 1 one-sided" />
        <Big label="Percentile in window" value={c.percentile === null ? "n/a" : `${c.percentile.toFixed(0)}th`} sub={`of ${c.seriesN} overlapping values`} />
        <Big label="Buckets" value={`${c.buckets}`} sub={`${c.bucketsPerSession} per session`} />
      </div>
      <div className="mt-2">
        <LineChart points={c.series.map((s) => ({ x: new Date(s.endMs).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" }), y: s.vpin }))} unit="VPIN (0 to 1)" decimals={2} description={`${c.ticker} bar-approximated VPIN over ${c.sessions} sessions.`} />
      </div>
      <Provenance n={`n = ${c.sessions} sessions, ${c.buckets} equal-volume buckets, window ${c.window}`} asOf={c.asOf} source={c.source} />
      <Notes notes={c.notes} rule={c.stateRule} />
    </div>
  );
}

function VpinSectionView({ state, reload }: { state: Load<VpinSection>; reload: () => void }) {
  return (
    <section>
      <SectionHeader title="VPIN (bar-approximated, IEX volume only)" onReload={reload} loading={state.status === "loading"}>
        A volume-clock measure of how one-sided recent trading looks. This is a proxy built from one-minute bars on a single exchange, not tick-level VPIN, and it is a contested gauge, not a prediction.
      </SectionHeader>
      <SectionBody state={state}>
        {(d) => <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">{d.cards.map((c) => <VpinTile key={c.ticker} c={c} />)}</div>}
      </SectionBody>
    </section>
  );
}

// ---------------------------------------------------------------- 5. Quoted spread

function SpreadSectionView({ state, reload }: { state: Load<SpreadSection>; reload: () => void }) {
  return (
    <section>
      <SectionHeader title="Quoted spread (level)" onReload={reload} loading={state.status === "loading"}>
        The latest bid-ask spread in basis points of the mid. This is IEX top of book (one exchange), not the national best bid and offer, so it usually reads wider than the spread you would really face.
      </SectionHeader>
      <SectionBody state={state}>
        {(d) => (
          <>
            <div className="jv-card" style={{ overflowX: "auto" }}>
              <div className="jv-br-b" />
              <table className="text-sm w-full" style={{ borderCollapse: "collapse" }}>
                <caption className="sr-only">Quoted spread in basis points by ticker</caption>
                <thead>
                  <tr style={{ color: "var(--text-2)", textAlign: "left" }}>
                    <th scope="col" className="py-1 pr-3">Ticker</th>
                    <th scope="col" className="py-1 pr-3">Bid</th>
                    <th scope="col" className="py-1 pr-3">Ask</th>
                    <th scope="col" className="py-1 pr-3">Spread (bps)</th>
                    <th scope="col" className="py-1">Quote time</th>
                  </tr>
                </thead>
                <tbody>
                  {d.rows.map((r: TickerResult<SpreadRow>) =>
                    r.status === "ok" ? (
                      <tr key={r.ticker} style={{ borderTop: "1px solid var(--line)" }}>
                        <th scope="row" className="py-1 pr-3 font-mono" style={{ color: "var(--text-0)", textAlign: "left" }}>{r.ticker}</th>
                        <td className="py-1 pr-3 font-mono">{r.bid.toFixed(2)}</td>
                        <td className="py-1 pr-3 font-mono">{r.ask.toFixed(2)}</td>
                        <td className="py-1 pr-3 font-mono" style={{ color: "var(--text-0)" }}>{r.spreadBps.toFixed(2)}</td>
                        <td className="py-1 text-xs" style={{ color: r.stale ? "var(--verdict)" : "var(--text-2)" }}>{fmtWhen(r.quoteTime)}{r.stale ? " (stale: likely outside market hours)" : ""}</td>
                      </tr>
                    ) : (
                      <tr key={r.ticker} style={{ borderTop: "1px solid var(--line)" }}>
                        <th scope="row" className="py-1 pr-3 font-mono" style={{ color: "var(--text-0)", textAlign: "left" }}>{r.ticker}</th>
                        <td className="py-1" colSpan={4}><b>Not available:</b> {r.reason}</td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
              <p className="text-xs mt-2" style={{ color: "var(--text-2)" }}>n = 1 quote per ticker. Source: Alpaca IEX latest quote (top of book of one exchange, not the NBBO). Generated {fmtWhen(d.generatedAt)}.</p>
            </div>
            <div className="jv-card mt-3" style={{ borderColor: "var(--verdict-dim)" }}>
              <div className="jv-br-b" />
              <div className="text-sm" style={{ color: "var(--text-1)" }}><b>Spread resilience: not available.</b> {d.resilience.reason}</div>
            </div>
          </>
        )}
      </SectionBody>
    </section>
  );
}

// ---------------------------------------------------------------- 6. Risk level

function RiskTile({ c }: { c: TickerResult<RiskCard> }) {
  if (c.status !== "ok") return <Unavailable ticker={c.ticker} reason={c.reason} source={c.source} />;
  const c95 = c.conformal.find((x) => x.coverage === 0.95);
  return (
    <div className="jv-card">
      <div className="jv-br-b" />
      <div className="text-sm font-mono font-medium mb-2" style={{ color: "var(--text-0)" }}>{c.ticker}</div>
      <table className="text-sm w-full" style={{ borderCollapse: "collapse" }}>
        <caption className="sr-only">{c.ticker} one-day historical VaR and expected shortfall</caption>
        <thead>
          <tr style={{ color: "var(--text-2)", textAlign: "left" }}>
            <th scope="col" className="py-1 pr-3">1-day loss</th>
            <th scope="col" className="py-1 pr-3">VaR</th>
            <th scope="col" className="py-1 pr-3">Expected shortfall</th>
            <th scope="col" className="py-1">Tail days</th>
          </tr>
        </thead>
        <tbody>
          {c.tails.map((tl) => (
            <tr key={tl.level} style={{ borderTop: "1px solid var(--line)" }}>
              <th scope="row" className="py-1 pr-3 font-mono" style={{ textAlign: "left", color: "var(--text-1)" }}>{(tl.level * 100).toFixed(0)}%</th>
              <td className="py-1 pr-3 font-mono" style={{ color: "var(--text-0)" }}>{tl.var.toFixed(2)}%</td>
              <td className="py-1 pr-3 font-mono" style={{ color: "var(--text-0)" }}>{tl.es.toFixed(2)}%</td>
              <td className="py-1 font-mono">{tl.tailN}{tl.tailN <= 5 ? " (sparse)" : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs mt-2" style={{ color: "var(--text-1)" }}>
        Historical simulation, n = {c.n} daily returns, {c.from} to {c.to}. Tails are sparse: the 99% figures rest on {c.tails[1].tailN} day(s).
      </p>
      <div className="mt-3">
        <div className="jv-label">Next-day conformal interval around the EWMA volatility forecast</div>
        <div className="grid grid-cols-3 gap-3 mt-1">
          <Big label="EWMA 1-day vol" value={`${c.ewmaNextDayVolPct.toFixed(2)}%`} />
          {c.conformal.map((cf) => (
            <Big
              key={cf.coverage}
              label={`${(cf.coverage * 100).toFixed(0)}% interval`}
              value={cf.halfWidthPct === null ? "n/a" : `+/-${cf.halfWidthPct.toFixed(2)}%`}
              sub={cf.hitRate === null ? "no hit-rate yet" : `realised hit-rate ${(cf.hitRate * 100).toFixed(1)}% (n = ${cf.evaluated})`}
            />
          ))}
        </div>
        {c95?.lastDay && (
          <p className="text-xs mt-1" style={{ color: c95.lastDay.covered ? "var(--text-2)" : "var(--danger)" }}>
            Latest day ({c95.lastDay.date}): {c95.lastDay.scorePct.toFixed(2)}% against a 95% band of +/-{c95.lastDay.halfWidthPct.toFixed(2)}% ({c95.lastDay.covered ? "inside" : "outside"}; {c95.lastDay.sigma.toFixed(1)} sigma of the forecast).
          </p>
        )}
        <p className="text-xs mt-1" style={{ color: "var(--text-2)" }}>
          Coverage is approximate: the conformal guarantee assumes exchangeable data and returns are not. A hit-rate away from the nominal level means the interval is not delivering what it says.
        </p>
      </div>
      <div className="mt-2">
        <ReturnBars rows={c.recent} band={c95?.halfWidthPct ?? null} bandLabel="next-day 95% interval" description={`${c.ticker} last 60 daily returns with the next-day 95% interval as dashed lines.`} />
      </div>
      <Provenance n={`n = ${c.n} returns`} asOf={c.asOf} source={c.source} />
      <Notes notes={c.notes} />
    </div>
  );
}

function RiskSectionView({ state, reload }: { state: Load<RiskSection>; reload: () => void }) {
  return (
    <section>
      <SectionHeader title="Risk level: VaR, expected shortfall and conformal interval" onReload={reload} loading={state.status === "loading"}>
        How bad a bad day has been in the past year (VaR is the loss exceeded on 5% or 1% of days; expected shortfall is the average loss on those days), and a volatility-scaled band for tomorrow with its realised hit-rate.
      </SectionHeader>
      <SectionBody state={state}>
        {(d) => <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">{d.cards.map((c) => <RiskTile key={c.ticker} c={c} />)}</div>}
      </SectionBody>
    </section>
  );
}

// ---------------------------------------------------------------- 7. Anomaly ledger

interface LedgerResponse {
  ready: boolean;
  reason?: string;
  rows: LedgerRow[];
  rules: { module: string; rule: string }[];
  dedupRule: string;
}

interface EvalResponse {
  ready?: boolean;
  ledgerNotReady?: string;
  candidates?: { ticker: string; severity: Severity; metric_flagged: string }[];
  logged?: LedgerRow[];
  skippedDuplicates?: number;
  sections?: Record<string, { ok: boolean; error?: string }>;
  error?: string;
}

function AnomalyLedger() {
  const [severity, setSeverity] = useState<"" | Severity>("");
  const [ticker, setTicker] = useState("");
  const [data, setData] = useState<Load<LedgerResponse>>({ status: "loading" });
  const [evalState, setEvalState] = useState<{ status: "idle" } | { status: "running" } | { status: "done"; r: EvalResponse } | { status: "error"; message: string }>({ status: "idle" });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    (async () => {
      const q = new URLSearchParams();
      if (severity) q.set("severity", severity);
      if (ticker) q.set("ticker", ticker);
      try {
        const res = await fetch(`/api/anomaly-ledger?${q.toString()}`);
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`);
        if (live) setData({ status: "done", data: json as LedgerResponse });
      } catch (e) {
        if (live) setData({ status: "error", message: e instanceof Error ? e.message : "Unknown error" });
      }
    })();
    return () => {
      live = false;
    };
  }, [severity, ticker, tick]);
  const reloadLedger = () => {
    setData({ status: "loading" });
    setTick((n) => n + 1);
  };

  async function evaluate() {
    setEvalState({ status: "running" });
    try {
      const res = await fetch("/api/anomaly-ledger", { method: "POST" });
      const json = (await res.json()) as EvalResponse;
      if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`);
      setEvalState({ status: "done", r: json });
      reloadLedger();
    } catch (e) {
      setEvalState({ status: "error", message: e instanceof Error ? e.message : "Unknown error" });
    }
  }

  const tickers = useMemo(() => [...CALM_RISK_SYMBOLS, "MACRO"], []);
  return (
    <section>
      <SectionHeader title="Anomaly ledger">
        A row is written only when a stated threshold trips, and the same breach is not written again within 24 hours. Evaluating re-reads every source above, so it takes several seconds.
      </SectionHeader>
      <div className="flex flex-wrap items-end gap-3 mb-3">
        <button type="button" className="jv-btn" onClick={evaluate} disabled={evalState.status === "running"}>
          {evalState.status === "running" ? "Evaluating…" : "Evaluate signals and log new breaches"}
        </button>
        <div>
          <label htmlFor="ledger-severity" className="jv-label">Severity</label>
          <select id="ledger-severity" className="jv-select" value={severity} onChange={(e) => { setData({ status: "loading" }); setSeverity(e.target.value as "" | Severity); }}>
            <option value="">All</option>
            <option value="WARNING">WARNING</option>
            <option value="CRITICAL">CRITICAL</option>
          </select>
        </div>
        <div>
          <label htmlFor="ledger-ticker" className="jv-label">Ticker</label>
          <select id="ledger-ticker" className="jv-select" value={ticker} onChange={(e) => { setData({ status: "loading" }); setTicker(e.target.value); }}>
            <option value="">All</option>
            {tickers.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
      </div>

      {evalState.status === "error" && <p className="text-sm mb-2" role="alert" style={{ color: "var(--text-1)" }}><b>Evaluation failed:</b> {evalState.message}</p>}
      {evalState.status === "done" && (
        <div className="jv-card mb-3" role="status">
          <div className="jv-br-b" />
          <div className="text-sm" style={{ color: "var(--text-1)" }}>
            {evalState.r.candidates?.length ?? 0} threshold breach(es) found; {evalState.r.logged?.length ?? 0} new row(s) logged; {evalState.r.skippedDuplicates ?? 0} already in the ledger.
            {evalState.r.ledgerNotReady && <> <b>Nothing was written: ledger not set up yet.</b> The breaches found are listed below.</>}
          </div>
          {evalState.r.sections && Object.entries(evalState.r.sections).filter(([, s]) => !s.ok).map(([k, s]) => (
            <div key={k} className="text-xs mt-1" style={{ color: "var(--text-2)" }}>Not evaluated: {k} ({s.error ?? "unknown error"}).</div>
          ))}
          {evalState.r.ledgerNotReady && evalState.r.candidates && evalState.r.candidates.length > 0 && (
            <ul className="text-xs mt-1" style={{ color: "var(--text-2)", paddingLeft: 16, listStyle: "disc" }}>
              {evalState.r.candidates.map((c, i) => <li key={i}>{c.severity}: {c.ticker}, {c.metric_flagged}</li>)}
            </ul>
          )}
        </div>
      )}

      <SectionBody state={data}>
        {(d) =>
          !d.ready ? (
            <div className="jv-card" style={{ borderColor: "var(--verdict-dim)" }}>
              <div className="jv-br-b" />
              <div className="text-sm" style={{ color: "var(--text-1)" }}><b>Ledger not set up yet.</b> {d.reason}</div>
              <div className="text-xs mt-1" style={{ color: "var(--text-2)" }}>The signals above work without it. Nothing is stored until the migration is run.</div>
            </div>
          ) : d.rows.length === 0 ? (
            <p className="text-sm" style={{ color: "var(--text-2)" }}>No breaches logged{severity || ticker ? " for this filter" : " yet"}.</p>
          ) : (
            <div className="jv-card" style={{ overflowX: "auto" }}>
              <div className="jv-br-b" />
              <table className="text-sm w-full" style={{ borderCollapse: "collapse" }}>
                <caption className="sr-only">Anomaly ledger, newest first</caption>
                <thead>
                  <tr style={{ color: "var(--text-2)", textAlign: "left" }}>
                    <th scope="col" className="py-1 pr-3">Time</th>
                    <th scope="col" className="py-1 pr-3">Ticker</th>
                    <th scope="col" className="py-1 pr-3">Module</th>
                    <th scope="col" className="py-1 pr-3">Metric flagged</th>
                    <th scope="col" className="py-1 pr-3">Severity</th>
                    <th scope="col" className="py-1 pr-3">Distance</th>
                    <th scope="col" className="py-1">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {d.rows.map((r) => (
                    <tr key={r.id ?? r.dedup_key} style={{ borderTop: "1px solid var(--line)", verticalAlign: "top" }}>
                      <td className="py-1 pr-3 text-xs whitespace-nowrap">{fmtWhen(r.timestamp)}</td>
                      <td className="py-1 pr-3 font-mono" style={{ color: "var(--text-0)" }}>{r.ticker}</td>
                      <td className="py-1 pr-3 font-mono text-xs">{r.source_module}</td>
                      <td className="py-1 pr-3">{r.metric_flagged}</td>
                      <td className="py-1 pr-3"><span className={r.severity === "CRITICAL" ? "jv-badge c-danger" : "jv-badge c-neutral"} style={r.severity === "WARNING" ? { color: "var(--verdict)", borderColor: "var(--verdict-dim)" } : undefined}>{r.severity}</span></td>
                      <td className="py-1 pr-3 font-mono whitespace-nowrap">{r.statistical_distance === null ? "fixed rule" : `${r.statistical_distance.toFixed(1)} ${r.distance_unit === "sigma" ? "sigma" : "pctile"}`}</td>
                      <td className="py-1 text-xs" style={{ color: "var(--text-2)", minWidth: 240 }}>{r.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs mt-2" style={{ color: "var(--text-2)" }}>n = {d.rows.length} row(s) shown (newest first, up to 100). Source: the anomaly_ledger table in this app&apos;s database.</p>
            </div>
          )
        }
      </SectionBody>
      <SectionBody state={data}>
        {(d) => (
          <details className="mt-3">
            <summary className="text-sm cursor-pointer" style={{ color: "var(--text-1)" }}>Thresholds that write to the ledger</summary>
            <ul className="text-xs mt-1 flex flex-col gap-1" style={{ color: "var(--text-2)", paddingLeft: 16, listStyle: "disc" }}>
              {d.rules.map((r) => <li key={r.module}><b style={{ color: "var(--text-1)" }}>{r.module}:</b> {r.rule}</li>)}
              <li><b style={{ color: "var(--text-1)" }}>De-duplication:</b> {d.dedupRule}</li>
            </ul>
          </details>
        )}
      </SectionBody>
    </section>
  );
}

// ---------------------------------------------------------------- the tab

export function MarketCalmRiskTab() {
  const vol = useSection<VolSection>("vol");
  const macro = useSection<MacroSection>("macro");
  const vpin = useSection<VpinSection>("vpin");
  const spread = useSection<SpreadSection>("spread");
  const risk = useSection<RiskSection>("risk");
  return (
    <div className="flex flex-col gap-10">
      <ResearchNotice
        source="Tradier option chains (sandbox feed, delayed about 15 minutes), Alpaca IEX daily and minute bars and quotes (one exchange only), FRED"
        hypothetical={false}
      >
        Not advice, paper only: nothing on this tab sizes or places an order. Calm, watch and stress states come from the fixed or own-history rules written on each card, not from a validated model.
        Every figure shows its sample size, date and source; when a source is missing the card says &quot;Not available&quot; and why.
      </ResearchNotice>
      <VrpSection state={vol.state} reload={vol.reload} />
      <SkewSection state={vol.state} reload={vol.reload} />
      <MacroSectionView state={macro.state} reload={macro.reload} />
      <VpinSectionView state={vpin.state} reload={vpin.reload} />
      <SpreadSectionView state={spread.state} reload={spread.reload} />
      <RiskSectionView state={risk.state} reload={risk.reload} />
      <AnomalyLedger />
    </div>
  );
}
