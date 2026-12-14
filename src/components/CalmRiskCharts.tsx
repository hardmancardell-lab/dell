"use client";

/**
 * Small hand-drawn SVG charts for the Market Calm & Risk tab, in the app's theme variables (no colour literals).
 * Every chart states its axis range in text, starts bars at zero, and carries a text alternative (role="img" + aria-label).
 */

const W = 360;
const H = 120;
const L = 44;
const R = 8;
const T = 8;
const B = 20;

function extent(vals: number[], include: number[] = []): [number, number] {
  const all = [...vals, ...include].filter((v) => Number.isFinite(v));
  if (all.length === 0) return [0, 1];
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (hi === lo) {
    hi += 1;
    lo -= 1;
  }
  const pad = (hi - lo) * 0.08;
  return [lo - pad, hi + pad];
}

export interface RefLine {
  value: number;
  label: string;
  /** Token colour variable, for example "var(--verdict)". */
  color: string;
}

/** A line over time with optional horizontal reference lines (for example the current implied vol over the realised-vol history). */
export function LineChart({
  points,
  unit,
  decimals = 1,
  refs = [],
  description,
}: {
  points: { x: string; y: number }[];
  unit: string;
  decimals?: number;
  refs?: RefLine[];
  description: string;
}) {
  if (points.length < 2) return <p className="text-xs" style={{ color: "var(--text-2)" }}>Not enough points to draw a chart.</p>;
  const [lo, hi] = extent(points.map((p) => p.y), refs.map((r) => r.value));
  const x = (i: number) => L + (i / (points.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const d = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join(" ");
  return (
    <figure style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={description} style={{ width: "100%", height: "auto", display: "block" }}>
        <line x1={L} y1={T} x2={L} y2={H - B} stroke="var(--line-bright)" />
        <line x1={L} y1={H - B} x2={W - R} y2={H - B} stroke="var(--line-bright)" />
        <text x={L - 4} y={T + 8} textAnchor="end" fontSize="9" fill="var(--text-2)">{hi.toFixed(decimals)}</text>
        <text x={L - 4} y={H - B} textAnchor="end" fontSize="9" fill="var(--text-2)">{lo.toFixed(decimals)}</text>
        <text x={L} y={H - 6} fontSize="9" fill="var(--text-2)">{points[0].x}</text>
        <text x={W - R} y={H - 6} textAnchor="end" fontSize="9" fill="var(--text-2)">{points[points.length - 1].x}</text>
        {refs.map((r) => (
          <g key={r.label}>
            <line x1={L} y1={y(r.value)} x2={W - R} y2={y(r.value)} stroke={r.color} strokeDasharray="4 3" />
            <text x={W - R - 2} y={y(r.value) - 3} textAnchor="end" fontSize="9" fill={r.color}>{r.label}</text>
          </g>
        ))}
        <path d={d} fill="none" stroke="var(--signal)" strokeWidth="1.6" />
      </svg>
      <figcaption className="text-xs" style={{ color: "var(--text-2)" }}>
        Axis in {unit}, {points[0].x} to {points[points.length - 1].x} ({points.length} points).
      </figcaption>
    </figure>
  );
}

/** IV against delta for the chosen expiry: puts on the left (negative delta), calls on the right, with the two 25-delta points marked. */
export function SmileChart({
  smile,
  ivPut25,
  ivCall25,
  description,
}: {
  smile: { delta: number; iv: number; right: "p" | "c" }[];
  ivPut25: number;
  ivCall25: number;
  description: string;
}) {
  if (smile.length < 4) return null;
  const [lo, hi] = extent(smile.map((s) => s.iv * 100), [ivPut25 * 100, ivCall25 * 100]);
  const x = (dl: number) => L + ((dl + 1) / 2) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  return (
    <figure style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={description} style={{ width: "100%", height: "auto", display: "block" }}>
        <line x1={L} y1={H - B} x2={W - R} y2={H - B} stroke="var(--line-bright)" />
        <line x1={L} y1={T} x2={L} y2={H - B} stroke="var(--line-bright)" />
        <line x1={x(-0.25)} y1={T} x2={x(-0.25)} y2={H - B} stroke="var(--line-bright)" strokeDasharray="3 3" />
        <line x1={x(0.25)} y1={T} x2={x(0.25)} y2={H - B} stroke="var(--line-bright)" strokeDasharray="3 3" />
        <text x={L - 4} y={T + 8} textAnchor="end" fontSize="9" fill="var(--text-2)">{hi.toFixed(0)}%</text>
        <text x={L - 4} y={H - B} textAnchor="end" fontSize="9" fill="var(--text-2)">{lo.toFixed(0)}%</text>
        <text x={x(-0.25)} y={H - 6} textAnchor="middle" fontSize="9" fill="var(--text-2)">-25 delta put</text>
        <text x={x(0.25)} y={H - 6} textAnchor="middle" fontSize="9" fill="var(--text-2)">25 delta call</text>
        {smile.map((s, i) => (
          <circle key={i} cx={x(s.delta)} cy={y(s.iv * 100)} r="1.8" fill="var(--text-1)" />
        ))}
        <circle cx={x(-0.25)} cy={y(ivPut25 * 100)} r="4" fill="var(--danger)" />
        <circle cx={x(0.25)} cy={y(ivCall25 * 100)} r="4" fill="var(--signal)" />
      </svg>
      <figcaption className="text-xs" style={{ color: "var(--text-2)" }}>
        Implied vol (%) of out-of-the-money contracts by delta, {smile.length} contracts. Large dots are the interpolated 25-delta put and call.
      </figcaption>
    </figure>
  );
}

/** Daily returns as bars from a zero baseline, with the next-day interval drawn as two dashed lines. */
export function ReturnBars({
  rows,
  band,
  bandLabel,
  description,
}: {
  rows: { date: string; retPct: number }[];
  band: number | null;
  bandLabel: string;
  description: string;
}) {
  if (rows.length < 2) return null;
  const m = Math.max(...rows.map((r) => Math.abs(r.retPct)), band ?? 0, 0.5) * 1.1;
  const x0 = (i: number) => L + (i / rows.length) * (W - L - R);
  const bw = Math.max(1, ((W - L - R) / rows.length) * 0.7);
  const y = (v: number) => T + (1 - (v + m) / (2 * m)) * (H - T - B);
  return (
    <figure style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={description} style={{ width: "100%", height: "auto", display: "block" }}>
        <line x1={L} y1={T} x2={L} y2={H - B} stroke="var(--line-bright)" />
        <line x1={L} y1={y(0)} x2={W - R} y2={y(0)} stroke="var(--line-bright)" />
        <text x={L - 4} y={T + 8} textAnchor="end" fontSize="9" fill="var(--text-2)">+{m.toFixed(1)}%</text>
        <text x={L - 4} y={H - B} textAnchor="end" fontSize="9" fill="var(--text-2)">-{m.toFixed(1)}%</text>
        <text x={L} y={H - 6} fontSize="9" fill="var(--text-2)">{rows[0].date}</text>
        <text x={W - R} y={H - 6} textAnchor="end" fontSize="9" fill="var(--text-2)">{rows[rows.length - 1].date}</text>
        {band !== null && (
          <>
            <line x1={L} y1={y(band)} x2={W - R} y2={y(band)} stroke="var(--verdict)" strokeDasharray="4 3" />
            <line x1={L} y1={y(-band)} x2={W - R} y2={y(-band)} stroke="var(--verdict)" strokeDasharray="4 3" />
            <text x={W - R - 2} y={y(band) - 3} textAnchor="end" fontSize="9" fill="var(--verdict)">{bandLabel}</text>
          </>
        )}
        {rows.map((r, i) => {
          const top = Math.min(y(0), y(r.retPct));
          return <rect key={r.date} x={x0(i)} y={top} width={bw} height={Math.abs(y(r.retPct) - y(0))} fill={r.retPct >= 0 ? "var(--signal)" : "var(--danger)"} />;
        })}
      </svg>
      <figcaption className="text-xs" style={{ color: "var(--text-2)" }}>
        Last {rows.length} daily returns (%), bars start at zero. Dashed lines: {bandLabel}, drawn at today&apos;s width for reference only (the width changes day to day).
      </figcaption>
    </figure>
  );
}
