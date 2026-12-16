// Swing ETF strategies, the same rules that passed bot/backtest/swing_test.py (walk-forward 2011-2026):
// - trend:    hold each ETF while today's price is above its N-day average (equal slices).
// - rotation: at each month end, hold the top K ETFs by past return, only if that return is positive.
// Decided a few minutes before the close; everything here is plain code with no I/O so it can be tested.

export const sma = (xs: number[], n: number): number | null =>
  xs.length >= n ? xs.slice(-n).reduce((a, b) => a + b, 0) / n : null;

/** closes: oldest first, today's latest price last. Returns weight per symbol (each 1/N or 0). */
export function trendWeights(closes: Record<string, number[]>, n: number): Record<string, number> {
  const syms = Object.keys(closes);
  const out: Record<string, number> = {};
  for (const s of syms) {
    const c = closes[s];
    const avg = sma(c, n);
    out[s] = avg !== null && c[c.length - 1] > avg ? 1 / syms.length : 0;
  }
  return out;
}

/** Momentum picks from closes ending at the decision day (oldest first). Each pick gets 1/topK. */
export function rotationWeights(closes: Record<string, number[]>, lookback: number, topK: number): Record<string, number> {
  const mom: [string, number][] = [];
  for (const [s, c] of Object.entries(closes)) {
    if (c.length > lookback) mom.push([s, c[c.length - 1] / c[c.length - 1 - lookback] - 1]);
  }
  const picks = mom.filter(([, m]) => m > 0).sort((a, b) => b[1] - a[1]).slice(0, topK).map(([s]) => s);
  return Object.fromEntries(Object.keys(closes).map((s) => [s, picks.includes(s) ? 1 / topK : 0]));
}

/** Blend the two sleeves: trendShare of the money follows trend, the rest follows rotation. */
export function blend(trend: Record<string, number>, rot: Record<string, number>, trendShare: number): Record<string, number> {
  const syms = new Set([...Object.keys(trend), ...Object.keys(rot)]);
  return Object.fromEntries([...syms].map((s) => [s, trendShare * (trend[s] ?? 0) + (1 - trendShare) * (rot[s] ?? 0)]));
}

/**
 * Index (into a list of trading days, oldest first) of the day the rotation picks were made:
 * today if today is the month's last trading day, else the last trading day of the previous month.
 * Matches the backtest, so a restart mid-month holds the same picks.
 */
export function rotationDecisionIndex(days: string[], todayIdx: number, nextTradingDay: string | null): number {
  const month = (d: string) => d.slice(0, 7);
  if (nextTradingDay && month(nextTradingDay) !== month(days[todayIdx])) return todayIdx;
  let i = todayIdx;
  while (i > 0 && month(days[i]) === month(days[todayIdx])) i--;
  return month(days[i]) === month(days[todayIdx]) ? -1 : i;
}

export interface Holding { symbol: string; qty: number; price: number; avgEntry: number }

export interface PlannedOrder {
  symbol: string;
  side: "buy" | "sell";
  notional: number; // $ for buys; for sells the $ amount to sell
  qty?: number; // shares to sell (sells only); undefined with closeAll = sell everything
  closeAll?: boolean;
  reason: string;
}

export interface PlanInput {
  weights: Record<string, number>;
  holdings: Holding[];
  prices: Record<string, number>;
  sliceEquity: number; // cash + holdings of the swing slice
  cash: number; // the slice's uninvested dollars
  stopPct: number; // emergency stop below average entry
  band: number; // only trade when off target by this share of the target (stops tiny churn)
  minOrderUsd?: number;
}

/**
 * Turn target weights into orders. Sells come first (they free cash and only lower risk).
 * Rules: never add to a losing position; never buy without cash; ignore changes under $1.
 */
export function planOrders(p: PlanInput): PlannedOrder[] {
  const min = p.minOrderUsd ?? 1;
  const sells: PlannedOrder[] = [];
  const buys: PlannedOrder[] = [];
  const held = new Map(p.holdings.map((h) => [h.symbol, h]));
  const stopped = new Set<string>(); // sold on the emergency stop: not bought back the same day
  let cash = p.cash;

  for (const h of p.holdings) {
    const value = h.qty * h.price;
    const target = (p.weights[h.symbol] ?? 0) * p.sliceEquity;
    if (h.avgEntry > 0 && h.price <= h.avgEntry * (1 - p.stopPct / 100)) {
      sells.push({ symbol: h.symbol, side: "sell", notional: value, closeAll: true, reason: `emergency stop: ${(((h.price / h.avgEntry) - 1) * 100).toFixed(1)}% below entry` });
      cash += value;
      held.delete(h.symbol);
      stopped.add(h.symbol);
    } else if (target < min) {
      sells.push({ symbol: h.symbol, side: "sell", notional: value, closeAll: true, reason: "out of the plan today" });
      cash += value;
      held.delete(h.symbol);
    } else if (value - target > Math.max(min, p.band * target)) {
      const usd = value - target;
      const qty = Math.floor((usd / h.price) * 1e4) / 1e4;
      if (qty > 0) {
        sells.push({ symbol: h.symbol, side: "sell", notional: qty * h.price, qty, reason: "trim back to its share" });
        cash += qty * h.price;
      }
    }
  }

  const wanted = Object.entries(p.weights)
    .filter(([, w]) => w > 0)
    .sort((a, b) => b[1] - a[1]);
  for (const [sym, w] of wanted) {
    if (stopped.has(sym)) continue;
    const target = w * p.sliceEquity;
    const h = held.get(sym);
    const value = h ? h.qty * h.price : 0;
    let usd = 0;
    let reason = "";
    if (!h) {
      usd = target;
      reason = "new position in the plan";
    } else if (target - value > Math.max(min, p.band * target)) {
      if (h.price < h.avgEntry) continue; // never add to a losing position
      usd = target - value;
      reason = "top up to its share";
    }
    usd = Math.floor(Math.min(usd, cash) * 100) / 100;
    if (usd < min || !(p.prices[sym] > 0)) continue;
    buys.push({ symbol: sym, side: "buy", notional: usd, reason });
    cash -= usd;
  }
  return [...sells, ...buys];
}

export interface SwingState {
  cash: number; // the slice's uninvested dollars
  peak: number; // highest slice equity seen
  lastRunDay: string;
  halted: boolean;
}

/** Hard swing rules (plain code): a reason not to buy, or null. Selling is always allowed. */
export function swingBlockReason(s: SwingState, sliceEquity: number, maxDrawdownPct: number, accountBlocked: boolean, notional: number): string | null {
  if (s.halted) return "swing desk is stopped";
  if (accountBlocked) return "account is blocked from trading";
  if (s.peak > 0 && sliceEquity <= s.peak * (1 - maxDrawdownPct / 100)) {
    return `down ${(((s.peak - sliceEquity) / s.peak) * 100).toFixed(1)}% from the peak (limit ${maxDrawdownPct}%)`;
  }
  if (notional > s.cash + 0.01) return `$${notional.toFixed(2)} is more than the $${s.cash.toFixed(2)} cash left`;
  return null;
}
