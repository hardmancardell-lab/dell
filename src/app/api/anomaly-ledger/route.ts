import { NextResponse } from "next/server";
import { clientIp, SlidingWindowLimiter, tooManyRequests } from "@/lib/access/rate-limit";
import { LedgerUnavailable, listLedger } from "@/lib/data/anomaly-ledger-db";
import { LEDGER_DEDUP_RULE, LEDGER_RULES } from "@/lib/calm-risk/anomaly-rules";
import { runLiveEvaluation } from "@/lib/calm-risk/live-ledger";
import type { Severity } from "@/lib/calm-risk/types";

export const maxDuration = 60;

const readLimiter = new SlidingWindowLimiter(60, 60_000);
// Evaluating calls every data provider, so it is much tighter. Best effort, per server instance (see lib/access/rate-limit.ts).
const evalLimiter = new SlidingWindowLimiter(4, 60_000);

/**
 * GET /api/anomaly-ledger?severity=WARNING|CRITICAL&ticker=SPY&limit=100
 * Newest first. Answers 200 with { ready: false, reason } when the table does not exist yet, so the dashboard shows
 * "ledger not set up yet" instead of an error. Needs a signed-in session (src/middleware.ts).
 */
export async function GET(request: Request) {
  const d = readLimiter.hit(`ledger-read|${clientIp(request)}`);
  if (!d.allowed) return tooManyRequests(d, "Too many ledger requests. Wait a moment and try again.");
  const sp = new URL(request.url).searchParams;
  const severity = sp.get("severity");
  if (severity && severity !== "WARNING" && severity !== "CRITICAL") return NextResponse.json({ error: "severity must be WARNING or CRITICAL." }, { status: 400 });
  const ticker = sp.get("ticker")?.trim().toUpperCase() || undefined;
  if (ticker && !/^[A-Z0-9.\-]{1,12}$/.test(ticker)) return NextResponse.json({ error: "ticker must be 1 to 12 letters, digits, dots or dashes." }, { status: 400 });
  const limit = Number(sp.get("limit") ?? 100);
  const meta = { rules: LEDGER_RULES, dedupRule: LEDGER_DEDUP_RULE };
  try {
    const rows = await listLedger({ severity: (severity as Severity | null) ?? undefined, ticker, limit: Number.isFinite(limit) ? limit : 100 });
    return NextResponse.json({ ready: true, rows, ...meta });
  } catch (err) {
    if (err instanceof LedgerUnavailable) return NextResponse.json({ ready: false, reason: err.message, rows: [], ...meta });
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 500 });
  }
}

/**
 * POST /api/anomaly-ledger   (no body: nothing from the client ever becomes a ledger row)
 * Evaluates VRP, 25-delta skew, the FRED stress tiles, VPIN and the conformal interval, and writes a row for each stated threshold that
 * trips and is not already logged (see LEDGER_DEDUP_RULE). With no ledger table it still returns the breaches it found and says nothing was written.
 */
export async function POST(request: Request) {
  const d = evalLimiter.hit(`ledger-eval|${clientIp(request)}`);
  if (!d.allowed) return tooManyRequests(d, "Evaluating the ledger calls every data source; wait a minute before running it again.");
  try {
    const result = await runLiveEvaluation(Date.now());
    return NextResponse.json({ ...result, ready: !result.ledgerNotReady });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 500 });
  }
}
