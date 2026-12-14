// One evaluation pass: compute the sections that feed the ledger, find the breaches, log the new ones.
import { logBreaches, type LedgerStore, type LogResult } from "./ledger-service";
import { evaluateAnomalies } from "./anomaly-rules";
import type { MacroSection, RiskSection, VolSection, VpinSection } from "./types";

export interface SectionLoaders {
  vol(): Promise<VolSection>;
  macro(): Promise<MacroSection>;
  vpin(): Promise<VpinSection>;
  risk(): Promise<RiskSection>;
}

export interface EvaluationResult extends LogResult {
  /** Which sections loaded; a failed one is simply not evaluated and is listed here, never guessed. */
  sections: Record<"vol" | "macro" | "vpin" | "risk", { ok: boolean; error?: string }>;
  /** Set when the ledger table (or Supabase config) is missing: the breaches are still listed in `candidates`, but nothing was written. */
  ledgerNotReady?: string;
}

const settle = async <T>(p: () => Promise<T>): Promise<{ value: T | null; error?: string }> => {
  try {
    return { value: await p() };
  } catch (e) {
    return { value: null, error: e instanceof Error ? e.message : "unknown error" };
  }
};

export async function evaluateAndLog(nowMs: number, load: SectionLoaders, store: LedgerStore): Promise<EvaluationResult> {
  const [vol, macro, vpin, risk] = await Promise.all([settle(load.vol), settle(load.macro), settle(load.vpin), settle(load.risk)]);
  const candidates = evaluateAnomalies({ vol: vol.value, macro: macro.value, vpin: vpin.value, risk: risk.value });
  const sections = {
    vol: { ok: vol.value !== null, error: vol.error },
    macro: { ok: macro.value !== null, error: macro.error },
    vpin: { ok: vpin.value !== null, error: vpin.error },
    risk: { ok: risk.value !== null, error: risk.error },
  };
  try {
    const r = await logBreaches(candidates, nowMs, store);
    return { ...r, sections };
  } catch (e) {
    if (e instanceof Error && (e as { code?: string }).code === "LEDGER_UNAVAILABLE") {
      return { candidates, logged: [], skippedDuplicates: 0, sections, ledgerNotReady: e.message };
    }
    throw e;
  }
}
