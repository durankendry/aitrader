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

const list = (v: string) => v.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
const yes = (name: string, fallback = "no") => (process.env[name] || fallback).toLowerCase() === "yes";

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
    news: {
      enabled: yes("NEWS_ENABLED"),
      pollSec: num("NEWS_POLL_SEC", 60),
      minScore: num("NEWS_MIN_SCORE", 3),
      minMovePct: num("NEWS_MIN_MOVE_PCT", 1),
      maxSymbols: num("NEWS_MAX_SYMBOLS", 3),
      maxAlertsPerHour: num("NEWS_MAX_ALERTS_PER_HOUR", 8),
      confirmedOnly: yes("NEWS_CONFIRMED_ONLY", "yes"),
      watchlist: list(process.env.NEWS_WATCHLIST ?? process.env.SYMBOLS ?? "SPY,QQQ"),
      dir:
        (process.env.NEWS_DIR || "").toLowerCase() === "off"
          ? null
          : process.env.NEWS_DIR || (existsSync("D:\\obsid\\Kenai Vault") ? "D:\\obsid\\Kenai Vault\\AIBotTrader\\News" : null),
    },
    eu: euConfig(mode as "paper" | "live"),
    // Options run on a SECOND Alpaca paper account (its own keys) so they never touch the stock bot's limits.
    options: optionsConfig(),
    swing: swingConfig(),
    pump: {
      enabled: (process.env.PUMP_ENABLED || "no").toLowerCase() === "yes",
      mode: ((process.env.PUMP_MODE || "practice").toLowerCase() === "live" ? "live" : "practice") as "practice" | "live",
      apiKey: process.env.PUMP_API_KEY || "",
      walletAddress: process.env.PUMP_WALLET_ADDRESS || "",
      rpcUrl: process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com",
      dexes: (process.env.PUMP_DEXES || "pump-fun,pumpswap").split(",").map((d) => d.trim()).filter(Boolean),
      scanSec: num("PUMP_SCAN_SEC", 20),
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

// EU session: US-listed European stocks/ETFs during US pre-market (4:00-9:30 AM ET, Europe is open).
// Same Alpaca account and the same $20 limits (risk.ts) as the stock bot: EU trades count toward
// MAX_TRADES_PER_DAY and the daily/weekly loss limits. Paper only in this version.
function euConfig(mode: "paper" | "live") {
  const wanted = yes("EU_ENABLED");
  if (wanted && mode === "live") {
    console.log("EU session is paper only for now: it stays off while ALPACA_MODE=live.");
  }
  return {
    enabled: wanted && mode === "paper",
    symbols: list(process.env.EU_SYMBOLS || "ASML,SAP,NVO,SHEL,AZN,VGK,EZU"),
    feed: (process.env.EU_DATA_FEED || "iex").toLowerCase(),
    limitSlippagePct: num("EU_LIMIT_SLIPPAGE_PCT", 0.3), // how far past the last price a limit order may fill
    exitSlippagePct: num("EU_EXIT_SLIPPAGE_PCT", 1), // sells give up a bit more to make sure they fill
    fillWaitSec: num("EU_FILL_WAIT_SEC", 20), // unfilled buy orders are canceled after this
    minBarsLastHour: num("EU_MIN_BARS_LAST_HOUR", 6), // skip symbols with too little pre-market trading
    flatMinBeforeUsOpen: num("EU_FLAT_MIN_BEFORE_US_OPEN", 10), // sell EU positions before 9:30 AM ET
  };
}

function optionsConfig() {
  const enabled = yes("OPTIONS_ENABLED");
  const keyId = process.env.OPTIONS_ALPACA_KEY_ID || "";
  const secret = process.env.OPTIONS_ALPACA_SECRET_KEY || "";
  if (enabled && (!keyId || !secret)) {
    throw new Error(
      `OPTIONS_ENABLED=yes needs OPTIONS_ALPACA_KEY_ID and OPTIONS_ALPACA_SECRET_KEY from a second Alpaca PAPER account (put them in ${SECRETS_FILE}).`,
    );
  }
  if (enabled && keyId === process.env.ALPACA_KEY_ID) {
    throw new Error("Options must use a different paper account than the stock bot (OPTIONS_ALPACA_KEY_ID equals ALPACA_KEY_ID).");
  }
  return {
    enabled,
    // Paper only. There is no live switch for options in this version.
    alpaca: { keyId, secret, tradingUrl: "https://paper-api.alpaca.markets", dataUrl: "https://data.alpaca.markets" },
    symbols: list(process.env.OPTIONS_SYMBOLS || "SPY,QQQ,AAPL,MSFT,NVDA,TSLA,AMZN,META,GOOGL,AMD"),
    limits: {
      maxPremiumUsd: num("OPTIONS_MAX_PREMIUM_USD", 150),
      maxContracts: num("OPTIONS_MAX_CONTRACTS", 1),
      maxTradesPerDay: num("OPTIONS_MAX_TRADES_PER_DAY", 2),
      maxOpen: num("OPTIONS_MAX_OPEN", 1),
      dailyLossUsd: num("OPTIONS_DAILY_LOSS_USD", 100),
      stopLossPct: num("OPTIONS_STOP_LOSS_PCT", 30),
      takeProfitPct: num("OPTIONS_TAKE_PROFIT_PCT", 50),
      minDte: num("OPTIONS_MIN_DTE", 1),
      maxDte: num("OPTIONS_MAX_DTE", 10),
      minDelta: num("OPTIONS_MIN_DELTA", 0.3),
      maxDelta: num("OPTIONS_MAX_DELTA", 0.6),
      maxSpreadPct: num("OPTIONS_MAX_SPREAD_PCT", 10),
      minScore: num("OPTIONS_MIN_SCORE", 3),
      minMovePct: num("OPTIONS_MIN_MOVE_PCT", 1),
      signalMaxAgeMin: num("OPTIONS_SIGNAL_MAX_AGE_MIN", 10),
      flatMinBeforeClose: num("OPTIONS_FLAT_MIN_BEFORE_CLOSE", 15),
    },
  };
}

function frac(name: string, fallback: number): number {
  const n = num(name, fallback);
  if (n > 1) throw new Error(`${name} must be between 0 and 1, got ${n}`);
  return n;
}

function swingConfig() {
  const enabled = yes("SWING_ENABLED");
  const keyId = process.env.SWING_ALPACA_KEY_ID || "";
  const secret = process.env.SWING_ALPACA_SECRET_KEY || "";
  if (enabled && (!keyId || !secret)) {
    throw new Error(
      `SWING_ENABLED=yes needs SWING_ALPACA_KEY_ID and SWING_ALPACA_SECRET_KEY from its own Alpaca PAPER account (put them in ${SECRETS_FILE}).`,
    );
  }
  if (enabled && (keyId === process.env.ALPACA_KEY_ID || keyId === process.env.OPTIONS_ALPACA_KEY_ID)) {
    throw new Error("Swing must use its own paper account: the day bot would sell its holdings at the close (SWING_ALPACA_KEY_ID is reused).");
  }
  return {
    enabled,
    // Paper only. Going live needs a Risk Rules decision first (the swing worst drop was -10% to -23%).
    alpaca: { keyId, secret, tradingUrl: "https://paper-api.alpaca.markets", dataUrl: "https://data.alpaca.markets" },
    symbols: list(process.env.SWING_SYMBOLS || "SPY,QQQ,IWM,EFA,VGK,TLT,GLD"),
    capitalUsd: num("SWING_CAPITAL_USD", 20), // the slice of the paper account the swing bot manages
    trendSma: num("SWING_TREND_SMA", 150),
    rotationLookback: num("SWING_ROTATION_LOOKBACK", 63),
    rotationTop: num("SWING_ROTATION_TOP", 2),
    trendShare: frac("SWING_TREND_SHARE", 0.5), // rest goes to rotation
    runMinBeforeClose: num("SWING_RUN_MIN_BEFORE_CLOSE", 15),
    maxWeight: frac("SWING_MAX_WEIGHT", 0.4), // most of the slice in one ETF
    stopPct: num("SWING_STOP_PCT", 20), // emergency stop below the average entry
    maxDrawdownPct: num("SWING_MAX_DRAWDOWN_PCT", 25), // stop buying below this drop from the peak
    stateFile: process.env.SWING_STATE_FILE || "D:\\obsid\\data\\swing\\state.json",
  };
}

export type SwingConfig = ReturnType<typeof swingConfig>;
export type Config = ReturnType<typeof loadConfig>;
