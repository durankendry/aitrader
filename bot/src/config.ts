import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Settings come from (first one wins): real environment variables, bot/.env, then the
// locked-down secrets file (AITRADER_SECRETS, default D:\obsid\secrets\aitrader.env).
function loadEnvFile(path: string) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
export const SECRETS_FILE = process.env.AITRADER_SECRETS || "D:\\obsid\\secrets\\aitrader.env";
loadEnvFile(SECRETS_FILE);

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name}: put it in ${SECRETS_FILE} or bot/.env (see .env.example)`);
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
      apiKey: process.env.PUMP_API_KEY || "",
      walletAddress: process.env.PUMP_WALLET_ADDRESS || "",
      rpcUrl: process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com",
      dexes: (process.env.PUMP_DEXES || "pump-fun,pumpswap").split(",").map((d) => d.trim()).filter(Boolean),
      scanSec: num("PUMP_SCAN_SEC", 15),
      buySlippagePct: num("PUMP_BUY_SLIPPAGE_PCT", 15),
      sellSlippagePct: num("PUMP_SELL_SLIPPAGE_PCT", 40),
      buyPriorityFeeSol: num("PUMP_BUY_PRIORITY_FEE_SOL", 0.0001),
      sellPriorityFeeSol: num("PUMP_SELL_PRIORITY_FEE_SOL", 0.0003),
      practiceStartSol: num("PUMP_PRACTICE_START_SOL", 0.06),
      limits: {
        buySol: num("PUMP_BUY_SOL", 0.01),
        maxOpen: num("PUMP_MAX_OPEN", 3),
        cooldownSec: num("PUMP_COOLDOWN_SEC", 20),
        minBalanceSol: num("PUMP_MIN_BALANCE_SOL", 0.01),
        dailyLossSol: num("PUMP_DAILY_LOSS_SOL", 0.03),
        minBuyers5m: num("PUMP_MIN_BUYERS_5M", 30),
        minBuySellRatio: num("PUMP_MIN_BUY_SELL_RATIO", 1.2),
        minChange5mPct: num("PUMP_MIN_CHANGE_5M_PCT", 3),
        maxChange5mPct: num("PUMP_MAX_CHANGE_5M_PCT", 100),
        minMcapUsd: num("PUMP_MIN_MCAP_USD", 8000),
        maxMcapUsd: num("PUMP_MAX_MCAP_USD", 2000000),
        minAgeMin: num("PUMP_MIN_AGE_MIN", 3),
        stopLossPct: num("PUMP_STOP_LOSS_PCT", 15),
        takeProfitPct: num("PUMP_TAKE_PROFIT_PCT", 100),
        trailStartPct: num("PUMP_TRAIL_START_PCT", 15),
        trailPct: num("PUMP_TRAIL_PCT", 10),
        dumpPct: num("PUMP_DUMP_PCT", 12),
        maxHoldMin: num("PUMP_MAX_HOLD_MIN", 4),
      },
    },
  };
}

export type Config = ReturnType<typeof loadConfig>;
