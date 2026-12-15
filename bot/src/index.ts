// AItrader bot: runs during market hours, trades the test strategy on paper,
// enforces hard safety limits, and reports to Telegram.
import { Alpaca, type Order } from "./alpaca.ts";
import { loadConfig } from "./config.ts";
import { blockReason, dayPnl, exitReason, sharesFor, type BotState } from "./risk.ts";
import { emaCrossSignal } from "./strategy.ts";
import { Telegram } from "./telegram.ts";

const cfg = loadConfig();
const alpaca = new Alpaca(cfg.alpaca);
const tg = cfg.telegram?.chatId ? new Telegram(cfg.telegram.token, cfg.telegram.chatId) : null;
const state: BotState = { halted: false };
const LOOP_MS = 60_000;
let lastSummaryDay = "";
let flattenedForDay = "";

const usd = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;
const log = (msg: string) => console.log(`${new Date().toLocaleTimeString()}  ${msg}`);
async function notify(msg: string) {
  log(msg);
  await tg?.send(msg);
}

async function reportFill(order: Order, why: string) {
  await new Promise((r) => setTimeout(r, 3000));
  const o = await alpaca.getOrder(order.id).catch(() => order);
  const price = o.filled_avg_price ? ` @ $${Number(o.filled_avg_price).toFixed(2)}` : ` (${o.status})`;
  await notify(`${o.side === "buy" ? "🟢 Bought" : "🔴 Sold"} ${o.qty} ${o.symbol}${price}. ${why}`);
}

async function statusText(): Promise<string> {
  const [acct, positions, clock] = await Promise.all([alpaca.account(), alpaca.positions(), alpaca.clock()]);
  const lines = [
    `${cfg.mode.toUpperCase()} · ${state.halted ? "⛔ STOPPED" : "▶️ running"} · market ${clock.isOpen ? "open" : "closed"}`,
    `Equity ${usd(acct.equity)} · today ${usd(dayPnl(acct))}`,
  ];
  if (positions.length === 0) lines.push("No open positions.");
  for (const p of positions) {
    lines.push(`${p.symbol}: ${p.qty} @ $${p.avgEntry.toFixed(2)} → $${p.price.toFixed(2)} (${usd(p.unrealizedPl)})`);
  }
  return lines.join("\n");
}

async function handleCommand(text: string) {
  const cmd = text.toLowerCase().split(/\s+/)[0].replace(/^\//, "").replace(/@.*/, "");
  switch (cmd) {
    case "status":
    case "positions":
      return tg?.send(await statusText());
    case "stop":
      state.halted = true;
      state.haltReason = "stopped from phone";
      return notify("⛔ Stopped. No new trades. Open positions are kept; send /flatten to sell everything.");
    case "start":
    case "resume":
      state.halted = false;
      state.haltReason = undefined;
      return notify("▶️ Resumed. The bot may open new trades again.");
    case "flatten":
    case "panic":
      state.halted = true;
      state.haltReason = "flattened from phone";
      await alpaca.closeAll();
      return notify("🧯 Cancelled all orders, sold all positions, and stopped. Send /start to resume.");
    default:
      return tg?.send(
        "Commands:\n/status – account and positions\n/stop – no new trades\n/start – resume\n/flatten – sell everything and stop",
      );
  }
}

async function tick() {
  const clock = await alpaca.clock();
  const day = clock.now.toISOString().slice(0, 10);
  if (!clock.isOpen) {
    if (lastSummaryDay !== day && flattenedForDay === day) {
      lastSummaryDay = day;
      await notify(`📊 Close summary\n${await statusText()}`);
    }
    return;
  }
  const minutesToClose = (clock.nextClose.getTime() - clock.now.getTime()) / 60_000;
  const openTime = new Date(clock.nextClose.getTime() - 390 * 60_000); // regular session is 6.5h
  const minutesSinceOpen = (clock.now.getTime() - openTime.getTime()) / 60_000;

  // Day trading: never hold overnight.
  if (minutesToClose <= 10) {
    if (flattenedForDay !== day) {
      flattenedForDay = day;
      const positions = await alpaca.positions();
      if (positions.length) {
        await alpaca.closeAll();
        await notify(`🔔 Closing ${positions.length} position(s) before the bell.`);
      }
    }
    return;
  }

  const [acct, positions] = await Promise.all([alpaca.account(), alpaca.positions()]);

  // Daily loss limit trips a halt and closes everything.
  if (!state.halted && dayPnl(acct) <= -cfg.limits.dailyLossLimitUsd) {
    state.halted = true;
    state.haltReason = "daily loss limit";
    await alpaca.closeAll();
    await notify(
      `⛔ Daily loss limit hit (${usd(dayPnl(acct))}). Sold everything and stopped. Send /start to override.`,
    );
    return;
  }

  // Exits: stop-loss / take-profit, then strategy sell signals.
  const held = new Set<string>();
  for (const p of positions) {
    const why = exitReason(p, cfg.limits);
    if (why) {
      await reportFill(await alpaca.closePosition(p.symbol), why);
      continue;
    }
    held.add(p.symbol);
    if (cfg.symbols.includes(p.symbol) && emaCrossSignal(await alpaca.bars(p.symbol)) === "sell") {
      await reportFill(await alpaca.closePosition(p.symbol), "EMA crossed down.");
      held.delete(p.symbol);
    }
  }

  // Entries.
  let openCount = held.size;
  for (const symbol of cfg.symbols) {
    if (held.has(symbol)) continue;
    const block = blockReason(state, acct, openCount, cfg.limits, minutesToClose, minutesSinceOpen);
    if (block) return;
    const bars = await alpaca.bars(symbol);
    if (emaCrossSignal(bars) !== "buy") continue;
    const qty = sharesFor(bars[bars.length - 1].c, cfg.limits, acct.buyingPower);
    if (qty < 1) continue;
    await reportFill(await alpaca.submitMarket(symbol, qty, "buy"), "EMA crossed up.");
    openCount++;
  }
}

async function tradingLoop() {
  for (;;) {
    try {
      await tick();
    } catch (e) {
      log(`Error: ${e instanceof Error ? e.message : e}`);
    }
    await new Promise((r) => setTimeout(r, LOOP_MS));
  }
}

async function commandLoop() {
  if (!tg) return;
  for (;;) {
    try {
      for (const c of await tg.commands()) await handleCommand(c);
    } catch (e) {
      log(`Telegram error: ${e instanceof Error ? e.message : e}`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

await notify(`🤖 AItrader started (${cfg.mode}). Watching ${cfg.symbols.join(", ")}. Send /help for commands.`);
await Promise.all([tradingLoop(), commandLoop()]);
