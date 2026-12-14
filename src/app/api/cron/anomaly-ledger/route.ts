import { NextResponse } from "next/server";
import { bearerMatches } from "@/lib/access/tokens";
import { runLiveEvaluation } from "@/lib/calm-risk/live-ledger";

export const maxDuration = 60;

/**
 * Same evaluation as POST /api/anomaly-ledger, for a scheduler. NOT scheduled by anything yet (the owner decides whether and how, for example
 * a daily call after the close). Same Bearer CRON_SECRET check as the other /api/cron routes, which src/middleware.ts also verifies.
 */
export async function GET(request: Request) {
  if (!(await bearerMatches(request.headers.get("authorization"), process.env.CRON_SECRET))) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  try {
    const r = await runLiveEvaluation(Date.now());
    return NextResponse.json({ ok: true, ledgerReady: !r.ledgerNotReady, ledgerNotReady: r.ledgerNotReady, candidates: r.candidates.length, logged: r.logged.length, skippedDuplicates: r.skippedDuplicates, sections: r.sections });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Unknown error" }, { status: 500 });
  }
}
