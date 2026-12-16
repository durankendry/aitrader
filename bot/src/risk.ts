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
  tradesToday = 0,
  weekPnl = 0,
): string | null {
  if (state.halted) return `halted${state.haltReason ? `: ${state.haltReason}` : ""}`;
  if (account.tradingBlocked) return "account is blocked from trading";
  if (dayPnl(account) <= -limits.dailyLossLimitUsd) return "daily loss limit reached";
  if (weekPnl <= -limits.weeklyLossLimitUsd) return "weekly loss limit reached";
  if (tradesToday >= limits.maxTradesPerDay) return "max trades for today reached";
  if (openPositions >= limits.maxOpenPositions) return "max open positions reached";
  if (minutesSinceOpen < 15) return "first 15 minutes after the open";
  if (minutesToClose < 30) return "last 30 minutes before the close";
  return null;
}

/**
 * Dollars to put into one trade: the most you can lose at the stop-loss is riskPerTradeUsd,
 * capped by maxPositionUsd and buying power. E.g. $0.20 risk / 1% stop = $20, capped at $15.
 */
export function positionBudget(limits: Limits, buyingPower: number): number {
  const byRisk = limits.riskPerTradeUsd / (limits.stopLossPct / 100);
  return Math.min(byRisk, limits.maxPositionUsd, buyingPower * 0.95);
}

/** Fractional quantity for a trade (4 decimals for stocks, 6 for crypto). 0 if under the $1 minimum. */
export function qtyFor(price: number, limits: Limits, buyingPower: number, decimals = 4): number {
  if (!(price > 0)) return 0;
  const budget = positionBudget(limits, buyingPower);
  if (budget < 1) return 0;
  const f = 10 ** decimals;
  return Math.floor((budget / price) * f) / f;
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
