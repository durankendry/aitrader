// Live tab: the bots, money helpers and a demo feed (trades + balances) for when the bot isn't running.
// Everything here is read-only: no keys, no orders, no signing.
import type { BotId, LiveAccount, LivePosition, LiveTrade, OfficeEvent, Unit } from "./office";

export interface BotInfo { id: BotId; name: string; icon: string; account: LiveAccount["id"]; blurb: string }

export const BOTS: BotInfo[] = [
  { id: "stocks", name: "Stocks", icon: "📈", account: "main", blurb: "EMA test strategy on US stocks, regular hours." },
  { id: "eu", name: "EU pre-market", icon: "🇪🇺", account: "main", blurb: "European names in US pre-market, limit orders only." },
  { id: "crypto", name: "Crypto 24/7", icon: "🪙", account: "main", blurb: "BTC, ETH, SOL on Alpaca, any hour." },
  { id: "options", name: "Options desk", icon: "🎯", account: "options", blurb: "Paper calls and puts on confirmed news." },
  { id: "swing", name: "Swing ETFs", icon: "🧭", account: "swing", blurb: "Trend + rotation, decides before the close." },
  { id: "pump", name: "pump.fun", icon: "🚀", account: "pump", blurb: "Momentum on busy coins, small SOL budget." },
];
export const BOT = Object.fromEntries(BOTS.map((b) => [b.id, b])) as Record<BotId, BotInfo>;

export function money(n: number | null | undefined, unit: Unit, sign = false): string {
  if (n == null || !Number.isFinite(n)) return "–";
  const s = sign ? (n > 0 ? "+" : n < 0 ? "−" : "") : n < 0 ? "−" : "";
  const a = Math.abs(n);
  return unit === "$" ? `${s}$${a.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : `${s}${a.toFixed(4)} SOL`;
}

export const tone = (n: number | null | undefined) => (n == null || n === 0 ? "" : n > 0 ? "up" : "down");

// ---------- Demo: fake trades and balances so the tab works without the bot ----------

const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
const DEMO: Record<BotId, [string, number][]> = {
  stocks: [["SPY", 598.4], ["QQQ", 521.7], ["NVDA", 141.2]],
  eu: [["ASML", 712.3], ["SAP", 268.1], ["NVO", 71.4]],
  crypto: [["BTC/USD", 104250], ["ETH/USD", 3890], ["SOL/USD", 212.5]],
  options: [["NVDA261218C00145000", 2.35], ["AAPL261218P00230000", 1.8]],
  swing: [["QQQ", 521.7], ["GLD", 241.5], ["EFA", 82.1]],
  pump: [["MOONCAT", 42], ["FROGGO", 31], ["BEANS", 58], ["ZAPPY", 27]],
};

export interface LiveDemo { stop(): void }

/** Opens and closes made-up positions every few seconds and refreshes made-up balances. */
export function startLiveDemo(emit: (e: OfficeEvent) => void): LiveDemo {
  const open = new Map<string, LivePosition>();
  const realized: Record<string, number> = { main: 0, options: 0, swing: 0, pump: 0 };
  const now = () => new Date().toISOString();

  function trade(t: LiveTrade) {
    emit({ type: "trade", t: now(), trade: t });
  }

  function step() {
    // Prices drift.
    for (const p of open.values()) {
      if (p.price == null || p.entry == null) continue;
      p.price = +(p.price * (1 + (Math.random() - 0.48) * (p.bot === "pump" ? 0.12 : 0.004))).toFixed(p.bot === "pump" ? 1 : 2);
      p.pnl = p.bot === "pump" ? 0.01 * (p.price / p.entry - 1) : ((p.price - p.entry) / p.entry) * 12;
    }
    const bot = pick(BOTS).id;
    const mine = [...open.values()].filter((p) => p.bot === bot);
    if (mine.length && Math.random() < 0.5) {
      const p = mine[0];
      open.delete(`${p.bot}|${p.symbol}`);
      const acct = BOT[bot].account;
      realized[acct] += p.pnl ?? 0;
      trade({
        bot, action: "close", symbol: p.symbol, size: p.size, price: p.price, pnl: p.pnl, unit: p.unit,
        account: bot === "pump" ? "practice" : "paper",
        reason: (p.pnl ?? 0) >= 0 ? pick(["take profit", "trailing stop", "EMA crossed down"]) : pick(["stop loss", "EMA crossed down", "dump detected"]),
      });
    } else if (!mine.length) {
      const [symbol, price] = pick(DEMO[bot]);
      const unit: Unit = bot === "pump" ? "SOL" : "$";
      const size = bot === "pump" ? "0.0100 SOL" : bot === "options" ? "1 contract" : `${(12 / price).toFixed(4)} ${bot === "crypto" ? "coins" : "sh"}`;
      const p: LivePosition = { bot, symbol, size, entry: price, price, pnl: 0, unit };
      open.set(`${bot}|${symbol}`, p);
      trade({ bot, action: "open", symbol, size, price, pnl: null, unit, account: bot === "pump" ? "practice" : "paper", reason: bot === "pump" ? "hot coin: 48 buyers in 5 min" : "new position" });
    }
    const pos = (id: LiveAccount["id"]) => [...open.values()].filter((p) => BOT[p.bot].account === id).map((p) => ({ ...p }));
    const unreal = (id: LiveAccount["id"]) => pos(id).reduce((a, p) => a + (p.pnl ?? 0), 0);
    const acct = (id: LiveAccount["id"], label: string, base: number): LiveAccount => ({
      id, label, kind: "alpaca", mode: "paper", unit: "$",
      equity: base + realized[id] + unreal(id), dayPnl: realized[id] + unreal(id), cash: Math.max(0, base - pos(id).length * 6), positions: pos(id), updated: now(),
    });
    emit({
      type: "accounts",
      t: now(),
      accounts: [
        acct("main", "Alpaca paper · stocks, EU, crypto", 20),
        acct("options", "Alpaca paper · options", 100000),
        acct("swing", "Alpaca paper · swing ETFs", 20),
        {
          id: "pump", label: "pump.fun wallet (practice)", kind: "solana", mode: "practice", unit: "SOL",
          equity: 0.25 + realized.pump, dayPnl: realized.pump, cash: 0.25 + realized.pump - pos("pump").length * 0.01, positions: pos("pump"), updated: now(),
        },
      ],
    });
  }

  step();
  const timer = setInterval(step, 2500);
  return { stop: () => clearInterval(timer) };
}
