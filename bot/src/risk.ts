// Hard safety rules. These are plain code on purpose: no AI decides whether they apply.
import type { Limits } from "./config.ts";
import type { Account, Position } from "./alpaca.ts";

export interface BotState { halted: boolean; haltReason?: string }

export function dayPnl(account: Account): number {
  return account.equity - account.lastEquity;
}

/** Returns a reason the bot must not open new trades, or null if it may. */
export function blockReason(
  state: BotState,
  account: Account,
  openPositions: number,
  limits: Limits,
  minutesToClose: number,
  minutesSinceOpen: number,
): string | null {
  if (state.halted) return `halted${state.haltReason ? `: ${state.haltReason}` : ""}`;
  if (account.tradingBlocked) return "account is blocked from trading";
  if (dayPnl(account) <= -limits.dailyLossLimitUsd) return "daily loss limit reached";
  if (openPositions >= limits.maxOpenPositions) return "max open positions reached";
  if (minutesSinceOpen < 15) return "first 15 minutes after the open";
  if (minutesToClose < 30) return "last 30 minutes before the close";
  return null;
}

/** Whole shares to buy, capped by the per-position limit and buying power. */
export function sharesFor(price: number, limits: Limits, buyingPower: number): number {
  if (!(price > 0)) return 0;
  const budget = Math.min(limits.maxPositionUsd, buyingPower * 0.95);
  return Math.max(0, Math.floor(budget / price));
}

/** Crypto quantity (fractional, 6 decimals), same caps. Returns 0 under Alpaca's ~$10 practical minimum. */
export function cryptoQtyFor(price: number, limits: Limits, buyingPower: number): number {
  if (!(price > 0)) return 0;
  const budget = Math.min(limits.maxPositionUsd, buyingPower * 0.95);
  if (budget < 10) return 0;
  return Math.floor((budget / price) * 1e6) / 1e6;
}

/** Positions report crypto as "BTCUSD"; config uses "BTC/USD". Compare with this. */
export const normSymbol = (s: string) => s.replace("/", "").toUpperCase();

/** Exit reason for an open position from stop-loss / take-profit, or null to keep it. */
export function exitReason(p: Position, limits: Limits): string | null {
  if (!(p.avgEntry > 0)) return null;
  const changePct = ((p.price - p.avgEntry) / p.avgEntry) * 100;
  if (changePct <= -limits.stopLossPct) return `stop-loss (${changePct.toFixed(2)}%)`;
  if (changePct >= limits.takeProfitPct) return `take-profit (+${changePct.toFixed(2)}%)`;
  return null;
}
