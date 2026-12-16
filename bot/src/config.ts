import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Load bot/.env without extra dependencies. Real environment variables win.
function loadEnvFile(path: string) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} in bot/.env (see .env.example)`);
  return v;
}
function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (!v) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number, got "${v}"`);
  return n;
}

export interface Limits {
  riskPerTradeUsd: number;
  maxTradesPerDay: number;
  weeklyLossLimitUsd: number;
  maxPositionUsd: number;
  maxOpenPositions: number;
  dailyLossLimitUsd: number;
  stopLossPct: number;
  takeProfitPct: number;
}

export function loadConfig() {
  const mode = (process.env.ALPACA_MODE || "paper").toLowerCase();
  if (mode !== "paper" && mode !== "live") throw new Error(`ALPACA_MODE must be paper or live`);
  if (mode === "live" && process.env.ALLOW_LIVE !== "yes") {
    throw new Error("Live trading is locked. Set ALLOW_LIVE=yes only after weeks of paper results you trust.");
  }
  // Defaults follow AIBotTrader/Risk Rules.md in the Kenai vault ($20 capital).
  const limits: Limits = {
    riskPerTradeUsd: num("RISK_PER_TRADE_USD", 0.2),
    maxTradesPerDay: num("MAX_TRADES_PER_DAY", 3),
    weeklyLossLimitUsd: num("WEEKLY_LOSS_LIMIT_USD", 1.2),
    maxPositionUsd: num("MAX_POSITION_USD", 15),
    maxOpenPositions: num("MAX_OPEN_POSITIONS", 1),
    dailyLossLimitUsd: num("DAILY_LOSS_LIMIT_USD", 0.6),
    stopLossPct: num("STOP_LOSS_PCT", 1),
    takeProfitPct: num("TAKE_PROFIT_PCT", 2),
  };
  return {
    mode: mode as "paper" | "live",
    alpaca: {
      keyId: req("ALPACA_KEY_ID"),
      secret: req("ALPACA_SECRET_KEY"),
      tradingUrl: mode === "live" ? "https://api.alpaca.markets" : "https://paper-api.alpaca.markets",
      dataUrl: "https://data.alpaca.markets",
    },
    telegram: process.env.TELEGRAM_BOT_TOKEN
      ? { token: process.env.TELEGRAM_BOT_TOKEN, chatId: process.env.TELEGRAM_CHAT_ID || "" }
      : null,
    symbols: (process.env.SYMBOLS || "SPY,QQQ")
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean),
    // Crypto trades 24/7. Leave CRYPTO_SYMBOLS empty to turn crypto off.
    cryptoSymbols: (process.env.CRYPTO_SYMBOLS ?? "BTC/USD,ETH/USD,SOL/USD")
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean),
    limits,
    pump: {
      enabled: (process.env.PUMP_ENABLED || "no").toLowerCase() === "yes",
      mode: ((process.env.PUMP_MODE || "practice").toLowerCase() === "live" ? "live" : "practice") as "practice" | "live",
      rpcUrl: process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com",
      slippagePct: num("PUMP_SLIPPAGE_PCT", 15),
      priorityFeeSol: num("PUMP_PRIORITY_FEE_SOL", 0.0001),
      practiceStartSol: num("PUMP_PRACTICE_START_SOL", 0.06),
      limits: {
        buySol: num("PUMP_BUY_SOL", 0.01),
        maxOpen: num("PUMP_MAX_OPEN", 2),
        takeProfitPct: num("PUMP_TAKE_PROFIT_PCT", 50),
        stopLossPct: num("PUMP_STOP_LOSS_PCT", 25),
        maxHoldMin: num("PUMP_MAX_HOLD_MIN", 5),
        minBalanceSol: num("PUMP_MIN_BALANCE_SOL", 0.01),
        cooldownSec: num("PUMP_COOLDOWN_SEC", 120),
      },
    },
  };
}

export type Config = ReturnType<typeof loadConfig>;
