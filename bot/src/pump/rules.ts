// pump.fun momentum rules: which hot coins to buy, and when to get out. Plain code, no AI.

export interface PumpLimits {
  buySol: number;
  maxOpen: number;
  cooldownSec: number;
  minBalanceSol: number;
  dailyLossSol: number;
  // entry filter
  minBuyers5m: number;
  minBuySellRatio: number;
  minChange5mPct: number;
  maxChange5mPct: number;
  minMcapUsd: number;
  maxMcapUsd: number;
  minAgeMin: number;
  // exits
  stopLossPct: number;
  takeProfitPct: number;
  trailStartPct: number;
  trailPct: number;
  dumpPct: number;
  maxHoldMin: number;
}

export interface HotCoin {
  mint: string;
  name: string;
  dex: string;
  buys5m: number;
  sells5m: number;
  buyers5m: number;
  change5mPct: number;
  mcapUsd: number;
  ageMin: number;
}

/** Why a scanned coin is not worth buying, or null if it is. */
export function rejectReason(c: HotCoin, l: PumpLimits): string | null {
  if (c.buyers5m < l.minBuyers5m) return `only ${c.buyers5m} buyers in 5m`;
  if (c.buys5m < c.sells5m * l.minBuySellRatio) return "more selling than buying";
  if (c.change5mPct < l.minChange5mPct) return "not rising";
  if (c.change5mPct > l.maxChange5mPct) return "already pumped too far";
  if (c.mcapUsd < l.minMcapUsd) return "market cap too small";
  if (c.mcapUsd > l.maxMcapUsd) return "market cap too big";
  if (c.ageMin < l.minAgeMin) return "too new";
  return null;
}

/** Hot coins that pass the filter, busiest first. */
export function pickCoins(coins: HotCoin[], l: PumpLimits, skip: (mint: string) => boolean): HotCoin[] {
  const seen = new Set<string>();
  return coins
    .filter((c) => {
      if (seen.has(c.mint)) return false;
      seen.add(c.mint);
      return !skip(c.mint) && rejectReason(c, l) === null;
    })
    .sort((a, b) => b.buyers5m - a.buyers5m);
}

export interface PriceState {
  entry: number; // market cap when we got in
  peak: number; // highest market cap since
  last: number; // latest trade
  prev: number; // the trade before that
  heldMs: number;
}

/** Why to sell right now, or null to keep holding. Checked on every trade. */
export function exitReason(s: PriceState, l: PumpLimits): string | null {
  if (s.entry > 0 && s.last > 0) {
    const pnl = (s.last / s.entry - 1) * 100;
    const fromPeak = (s.last / s.peak - 1) * 100;
    const peakGain = (s.peak / s.entry - 1) * 100;
    if (s.prev > 0 && (s.last / s.prev - 1) * 100 <= -l.dumpPct) return `dump detected (${((s.last / s.prev - 1) * 100).toFixed(0)}% in one trade)`;
    if (pnl <= -l.stopLossPct) return `stop-loss (${pnl.toFixed(0)}%)`;
    if (pnl >= l.takeProfitPct) return `take-profit (+${pnl.toFixed(0)}%)`;
    if (peakGain >= l.trailStartPct && fromPeak <= -l.trailPct) return `trailing stop (peak +${peakGain.toFixed(0)}%, now ${pnl >= 0 ? "+" : ""}${pnl.toFixed(0)}%)`;
  }
  if (s.heldMs >= l.maxHoldMin * 60_000) return `time limit (${l.maxHoldMin} min)`;
  return null;
}
