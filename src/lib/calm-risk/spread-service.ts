// Quoted spread LEVEL from the latest IEX top-of-book quote. Resilience (how fast the spread recovers after a shock) needs logged history and is not available.
import { spreadBps } from "./math";
import type { SpreadRow, SpreadSection, TickerResult } from "./types";

export interface SpreadDeps {
  nowMs: number;
  fetchTopOfBook(symbol: string): Promise<{ bid: number; ask: number; quoteTimeMs: number | null }>;
}

export const STALE_QUOTE_MS = 15 * 60_000;
const SOURCE = "Alpaca IEX latest quote (top of book of ONE exchange, not the national best bid and offer)";
export const RESILIENCE_UNAVAILABLE =
  "Not available yet: spread resilience (how quickly the spread narrows after a shock) needs the quoted spread logged at regular intervals over weeks, and nothing is logging it. Only the current level is shown. The option-flow logger does not store equity quotes.";

const msg = (e: unknown) => (e instanceof Error ? e.message : "unknown error");

export async function computeSpreadSection(symbols: readonly string[], deps: SpreadDeps): Promise<SpreadSection> {
  const rows = await Promise.all(
    symbols.map(async (symbol): Promise<TickerResult<SpreadRow>> => {
      try {
        const q = await deps.fetchTopOfBook(symbol);
        const s = spreadBps(q.bid, q.ask);
        if (!s) return { status: "unavailable", ticker: symbol, reason: `the quote is not usable (bid ${q.bid}, ask ${q.ask}: missing, zero or crossed)`, source: SOURCE };
        const stale = q.quoteTimeMs === null ? true : deps.nowMs - q.quoteTimeMs > STALE_QUOTE_MS;
        return {
          status: "ok",
          ticker: symbol,
          bid: q.bid,
          ask: q.ask,
          mid: s.mid,
          spreadBps: s.bps,
          quoteTime: q.quoteTimeMs === null ? null : new Date(q.quoteTimeMs).toISOString(),
          stale,
          feed: "IEX top-of-book",
          source: SOURCE,
          asOf: q.quoteTimeMs === null ? null : new Date(q.quoteTimeMs).toISOString(),
          notes: [
            "IEX top of book only: the spread across all exchanges (the NBBO) is usually tighter, so this overstates the spread you would actually face.",
            ...(stale ? ["The quote is older than 15 minutes or has no timestamp (typically outside market hours): the level is stale."] : []),
          ],
        };
      } catch (e) {
        return { status: "unavailable", ticker: symbol, reason: msg(e), source: SOURCE };
      }
    }),
  );
  return { section: "spread", generatedAt: new Date(deps.nowMs).toISOString(), rows, resilience: { available: false, reason: RESILIENCE_UNAVAILABLE } };
}
