import { NextResponse } from "next/server";
import { clientIp, SlidingWindowLimiter, tooManyRequests } from "@/lib/access/rate-limit";
import { CALM_RISK_SYMBOLS, SECTION_NAMES, type SectionName } from "@/lib/calm-risk/types";
import { computeVolSection } from "@/lib/calm-risk/vol-service";
import { computeMacroSection } from "@/lib/calm-risk/macro-service";
import { computeVpinSection } from "@/lib/calm-risk/vpin-service";
import { computeSpreadSection } from "@/lib/calm-risk/spread-service";
import { computeRiskSection } from "@/lib/calm-risk/risk-service";
import { liveMacroDeps, liveRiskDeps, liveSpreadDeps, liveVolDeps, liveVpinDeps } from "@/lib/calm-risk/live-deps";

export const maxDuration = 60;

// Best effort, per server instance (see lib/access/rate-limit.ts). Each section is cached by the data layer for minutes.
const limiter = new SlidingWindowLimiter(30, 60_000);

/**
 * GET /api/calm-risk?section=vol|macro|vpin|spread|risk
 * One section per call so a slow or failing source never blanks the other cards. Read-only: nothing here places or sizes an order.
 * Needs a signed-in session like every other app route (src/middleware.ts).
 */
export async function GET(request: Request) {
  const d = limiter.hit(`calm-risk|${clientIp(request)}`);
  if (!d.allowed) return tooManyRequests(d, "Too many Calm & Risk requests. Wait a moment and try again.");
  const section = new URL(request.url).searchParams.get("section") as SectionName | null;
  if (!section || !SECTION_NAMES.includes(section)) {
    return NextResponse.json({ error: `Query param 'section' must be one of ${SECTION_NAMES.join(", ")}.` }, { status: 400 });
  }
  try {
    const nowMs = Date.now();
    switch (section) {
      case "vol":
        return NextResponse.json(await computeVolSection(CALM_RISK_SYMBOLS, liveVolDeps(nowMs)), { headers: { "cache-control": "private, max-age=60" } });
      case "macro":
        return NextResponse.json(await computeMacroSection(liveMacroDeps(nowMs)), { headers: { "cache-control": "private, max-age=300" } });
      case "vpin":
        return NextResponse.json(await computeVpinSection(CALM_RISK_SYMBOLS, liveVpinDeps(nowMs)), { headers: { "cache-control": "private, max-age=120" } });
      case "spread":
        return NextResponse.json(await computeSpreadSection(CALM_RISK_SYMBOLS, liveSpreadDeps(nowMs)), { headers: { "cache-control": "private, max-age=30" } });
      case "risk":
        return NextResponse.json(await computeRiskSection(CALM_RISK_SYMBOLS, liveRiskDeps(nowMs)), { headers: { "cache-control": "private, max-age=300" } });
      default:
        return NextResponse.json({ error: `Section ${section} is not built yet.` }, { status: 501 });
    }
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unknown error" }, { status: 500 });
  }
}
