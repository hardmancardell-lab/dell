// Live wiring for the ledger evaluation (server only): the real section loaders and the Supabase store.
import { insertIgnoringDuplicates, recentSince } from "@/lib/data/anomaly-ledger-db";
import { computeMacroSection } from "./macro-service";
import { computeRiskSection } from "./risk-service";
import { computeVolSection } from "./vol-service";
import { computeVpinSection } from "./vpin-service";
import { liveMacroDeps, liveRiskDeps, liveVolDeps, liveVpinDeps } from "./live-deps";
import { evaluateAndLog } from "./ledger-evaluate";
import { CALM_RISK_SYMBOLS } from "./types";

export function runLiveEvaluation(nowMs: number) {
  return evaluateAndLog(
    nowMs,
    {
      vol: () => computeVolSection(CALM_RISK_SYMBOLS, liveVolDeps(nowMs)),
      macro: () => computeMacroSection(liveMacroDeps(nowMs)),
      vpin: () => computeVpinSection(CALM_RISK_SYMBOLS, liveVpinDeps(nowMs)),
      risk: () => computeRiskSection(CALM_RISK_SYMBOLS, liveRiskDeps(nowMs)),
    },
    { recentSince, insertIgnoringDuplicates },
  );
}
