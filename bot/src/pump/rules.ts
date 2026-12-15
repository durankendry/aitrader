// Entry filter and exit rules for pump.fun coins. Plain code, no AI.
export interface PumpLimits {
  buySol: number;
  maxOpen: number;
  takeProfitPct: number;
  stopLossPct: number;
  maxHoldMin: number;
  minBalanceSol: number;
  cooldownSec: number;
}

export interface NewToken {
  mint: string;
  name?: string;
  symbol?: string;
  txType?: string;
  solAmount?: number; // creator's first buy, in SOL
  marketCapSol?: number;
  bondingCurveKey?: string;
}

/** Why we skip a freshly launched coin, or null to buy it. */
export function skipReason(t: NewToken, open: number, lastBuyMs: number, nowMs: number, balanceSol: number, l: PumpLimits): string | null {
  if (t.txType && t.txType !== "create") return "not a launch";
  if (!t.name?.trim() || !t.symbol?.trim()) return "no name";
  if (open >= l.maxOpen) return "max open";
  if (nowMs - lastBuyMs < l.cooldownSec * 1000) return "cooldown";
  if (balanceSol - l.buySol < l.minBalanceSol) return "low balance";
  const devBuy = t.solAmount ?? 0;
  if (devBuy < 0.2 || devBuy > 3) return "creator buy outside 0.2–3 SOL";
  if ((t.marketCapSol ?? 0) > 60) return "market cap too high";
  return null;
}

/** Why we sell an open coin now, or null to keep holding. */
export function exitReason(costSol: number, valueSol: number | null, heldMs: number, l: PumpLimits, graduated = false): string | null {
  if (graduated) return "graduated off pump.fun";
  if (valueSol != null && costSol > 0) {
    const pct = (valueSol / costSol - 1) * 100;
    if (pct >= l.takeProfitPct) return `take-profit (+${pct.toFixed(0)}%)`;
    if (pct <= -l.stopLossPct) return `stop-loss (${pct.toFixed(0)}%)`;
  }
  if (heldMs >= l.maxHoldMin * 60_000) return `time limit (${l.maxHoldMin} min)`;
  return null;
}
