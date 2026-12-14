// Live provider wiring for the Calm & Risk sections (server only). The pure logic and the offline tests never import this file.
import * as tradier from "@/lib/data/tradier";
import { fetchMinuteBars, fetchOptionsChain, fetchQuote } from "@/lib/data/market-data";
import { fetchTopOfBook } from "@/lib/data/alpaca";
import { getDailyBars } from "@/lib/agents/trading-agent/skills/daily-bars";
import { getCurrentRiskFreeRate } from "@/lib/agents/trading-agent/skills/options-calculator";
import { isRegularSession, sessionDateET } from "@/lib/agents/trading-agent/skills/option-flow-snapshot";
import { fetchFredSeries } from "@/lib/data/fred";
import { fetchReturnsFor } from "@/lib/agents/trading-agent/skills/portfolio-analytics";
import type { MacroDeps } from "./macro-service";
import type { RiskDeps } from "./risk-service";
import type { SpreadDeps } from "./spread-service";
import type { VpinDeps } from "./vpin-service";
import type { VolDeps } from "./vol-service";

function isMockMode(): boolean {
  return process.env.MARKET_DATA_MOCK_MODE === "true" || process.env.SCHWAB_MOCK_MODE === "true";
}

/** Daily closes, oldest first, minus today's bar while the session is still open (a mid-session close is not a close). */
export async function liveDailyBars(symbol: string, lookbackDays: number, nowMs: number) {
  const bars = await getDailyBars(symbol, lookbackDays);
  const today = sessionDateET(nowMs);
  const open = isRegularSession(nowMs);
  return bars.filter((b) => !(open && b.dateKey === today));
}

export function liveVolDeps(nowMs: number): VolDeps {
  return {
    nowMs,
    async getExpirations(symbol) {
      if (isMockMode()) {
        const c = await fetchOptionsChain(symbol);
        const e = c.calls[0]?.expirationDate ?? c.puts[0]?.expirationDate;
        return e ? [e] : [];
      }
      if (!process.env.TRADIER_ACCESS_TOKEN) throw new Error("Option expirations need Tradier; TRADIER_ACCESS_TOKEN is not set.");
      return tradier.getExpirations(symbol);
    },
    fetchChain: (symbol, expiration) => fetchOptionsChain(symbol, expiration),
    async fetchSpot(symbol) {
      const q = await fetchQuote(symbol);
      return { price: q.lastPrice, asOf: q.asOf };
    },
    async dailyCloses(symbol) {
      const bars = await liveDailyBars(symbol, 395, nowMs);
      return bars.map((b) => ({ date: b.dateKey, close: b.close }));
    },
    async riskFreeRate() {
      const r = await getCurrentRiskFreeRate();
      return { rate: r.ratePercent / 100, source: `FRED ${r.seriesId} ${r.asOfDate}` };
    },
  };
}

export function liveMacroDeps(nowMs: number): MacroDeps {
  return { nowMs, fetchSeries: (id, limit) => fetchFredSeries(id, limit) };
}

export function liveVpinDeps(nowMs: number): VpinDeps {
  return { nowMs, fetchMinuteBars: (symbol, start, end) => fetchMinuteBars(symbol, start, end, 300) };
}

export function liveSpreadDeps(nowMs: number): SpreadDeps {
  return { nowMs, fetchTopOfBook };
}

export function liveRiskDeps(nowMs: number): RiskDeps {
  return {
    nowMs,
    async dailyReturns(symbol) {
      const r = await fetchReturnsFor(symbol);
      if (r.error) throw new Error(r.error);
      const today = sessionDateET(nowMs);
      const open = isRegularSession(nowMs);
      return [...r.returnsByDate.entries()]
        .filter(([date]) => !(open && date === today))
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([date, ret]) => ({ date, ret }));
    },
  };
}
