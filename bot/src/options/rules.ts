// Options rules (paper): buy one call on strong bullish news, one put on strong bearish news,
// only when the stock is already moving that way. Plain code limits, no AI decides them.
import type { OptionSnap } from "../alpaca.ts";

export interface OptionLimits {
  maxPremiumUsd: number; // most paid for one trade (price x 100 x contracts)
  maxContracts: number;
  maxTradesPerDay: number;
  maxOpen: number;
  dailyLossUsd: number;
  stopLossPct: number;
  takeProfitPct: number;
  minDte: number; // days to expiry
  maxDte: number;
  minDelta: number; // |delta| range: near the money
  maxDelta: number;
  maxSpreadPct: number; // bid/ask spread as % of the mid price
  minScore: number; // news score needed
  minMovePct: number; // stock already moving this % the news' way
  signalMaxAgeMin: number;
  flatMinBeforeClose: number;
}

export interface OccParts { underlying: string; expiry: string; type: "call" | "put"; strike: number }

/** Parses an OCC option symbol like SPY261218C00600000. */
export function parseOcc(sym: string): OccParts | null {
  const m = sym.match(/^([A-Z]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/);
  if (!m) return null;
  return { underlying: m[1], expiry: `20${m[2]}-${m[3]}-${m[4]}`, type: m[5] === "C" ? "call" : "put", strike: Number(m[6]) / 1000 };
}

export const isOptionSymbol = (s: string) => parseOcc(s) !== null;

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export function expiryWindow(now: Date, l: OptionLimits): { gte: string; lte: string } {
  return { gte: isoDay(new Date(now.getTime() + l.minDte * 86400_000)), lte: isoDay(new Date(now.getTime() + l.maxDte * 86400_000)) };
}

/** Options prices tick in $0.01 under $3 and $0.05 from $3 (penny-pilot names). Rounds up for buys. */
export function tickUp(price: number): number {
  const tick = price < 3 ? 0.01 : 0.05;
  return Math.round(Math.ceil(price / tick - 1e-9) * tick * 100) / 100;
}

/**
 * Picks the contract to buy: liquid (tight spread), near the money (|delta| in range, or strike
 * within 3% when the feed has no greeks), affordable. Prefers |delta| closest to 0.45, then cheaper.
 */
export function pickContract(chain: OptionSnap[], underlyingPrice: number, l: OptionLimits): OptionSnap | null {
  const ok = chain.filter((c) => {
    if (!(c.bid > 0 && c.ask > 0 && c.ask >= c.bid)) return false;
    const mid = (c.bid + c.ask) / 2;
    if (((c.ask - c.bid) / mid) * 100 > l.maxSpreadPct) return false;
    if (c.ask * 100 > l.maxPremiumUsd) return false;
    if (c.delta != null) {
      const d = Math.abs(c.delta);
      return d >= l.minDelta && d <= l.maxDelta;
    }
    const p = parseOcc(c.symbol);
    return !!p && Math.abs(p.strike - underlyingPrice) / underlyingPrice <= 0.03;
  });
  const dist = (c: OptionSnap) => (c.delta != null ? Math.abs(Math.abs(c.delta) - 0.45) : 0.5);
  ok.sort((a, b) => dist(a) - dist(b) || a.ask - b.ask);
  return ok[0] ?? null;
}

export function contractsFor(ask: number, l: OptionLimits): number {
  return Math.max(0, Math.min(l.maxContracts, Math.floor(l.maxPremiumUsd / (ask * 100))));
}

export interface OptState { halted: boolean; tradesToday: number; open: number; dayPnl: number }

export function optionBlockReason(s: OptState, l: OptionLimits, minutesSinceOpen: number, minutesToClose: number): string | null {
  if (s.halted) return "options bot stopped";
  if (s.dayPnl <= -l.dailyLossUsd) return "options daily loss limit reached";
  if (s.tradesToday >= l.maxTradesPerDay) return "max options trades for today";
  if (s.open >= l.maxOpen) return "max open options positions";
  if (minutesSinceOpen < 15) return "first 15 minutes after the open";
  if (minutesToClose < 60) return "last hour before the close";
  return null;
}

/** Exit reason for an option position (prices per share of premium), or null to keep it. */
export function optionExitReason(avgEntry: number, price: number, l: OptionLimits, minutesToClose: number): string | null {
  if (minutesToClose <= l.flatMinBeforeClose) return "flat before the close (day trade)";
  if (!(avgEntry > 0)) return null;
  const pct = ((price - avgEntry) / avgEntry) * 100;
  if (pct <= -l.stopLossPct) return `stop-loss (${pct.toFixed(0)}%)`;
  if (pct >= l.takeProfitPct) return `take-profit (+${pct.toFixed(0)}%)`;
  return null;
}
