// EU session: trade European companies that are listed in the US (ADRs like ASML, SAP, NVO,
// and Europe ETFs like VGK) during US pre-market, 4:00-9:30 AM ET, while Europe's exchanges are open.
// Alpaca only takes LIMIT orders with extended_hours=true outside regular hours, and there are
// fewer buyers and sellers, so this file also holds the "is it too thin to trade?" check.
// Everything here is plain rules; the risk limits come from risk.ts like every other trade.
import type { Bar, Clock } from "../alpaca.ts";

/** US pre-market is 5.5 hours: 4:00 to 9:30 AM ET. */
export const PREMARKET_MIN = 330;

export interface EuWindow {
  /** True while US pre-market of a trading day is running (holidays and weekends are false). */
  active: boolean;
  /** Minutes since 4:00 AM ET. */
  minutesSinceStart: number;
  /** Minutes until the US regular open at 9:30 AM ET. */
  minutesToUsOpen: number;
}

/** Where we are in the EU (US pre-market) window, from Alpaca's clock. */
export function euWindow(clock: Clock): EuWindow {
  if (clock.isOpen) return { active: false, minutesSinceStart: 0, minutesToUsOpen: 0 };
  const minutesToUsOpen = (clock.nextOpen.getTime() - clock.now.getTime()) / 60_000;
  const active = minutesToUsOpen > 0 && minutesToUsOpen <= PREMARKET_MIN;
  return { active, minutesSinceStart: active ? PREMARKET_MIN - minutesToUsOpen : 0, minutesToUsOpen };
}

/**
 * Limit price for an extended-hours order: a little through the last price so it fills like a
 * market order would, but never worse than slipPct. Alpaca wants 2 decimals at $1 and up.
 */
export function limitPrice(side: "buy" | "sell", last: number, slipPct: number): number {
  const p = side === "buy" ? last * (1 + slipPct / 100) : last * (1 - slipPct / 100);
  // The 1e-9 keeps float noise (100.3 stored as 100.2999...) from losing a cent.
  return side === "buy" ? Math.floor(p * 100 + 1e-9) / 100 : Math.ceil(p * 100 - 1e-9) / 100;
}

/**
 * Pre-market is thin. Returns a reason to skip the symbol, or null if there is enough trading:
 * at least minBars 5-minute bars in the last hour, and the newest bar no older than 15 minutes.
 */
export function thinReason(bars: Bar[], now: Date, minBars: number): string | null {
  const hourAgo = now.getTime() - 60 * 60_000;
  const recent = bars.filter((b) => new Date(b.t).getTime() >= hourAgo);
  if (recent.length < minBars) return `only ${recent.length} 5-min bars in the last hour (need ${minBars})`;
  const newest = new Date(bars[bars.length - 1].t).getTime();
  if (now.getTime() - newest > 15 * 60_000) return "no trades in the last 15 minutes";
  return null;
}
