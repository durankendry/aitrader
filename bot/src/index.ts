// AItrader bot: runs during market hours, trades the test strategy on paper,
// enforces hard safety limits, and reports to Telegram.
import "./config.ts";
import "./logging.ts";
import { Alpaca, type Order } from "./alpaca.ts";
import { loadConfig } from "./config.ts";
import { blockReason, dayPnl, exitReason, normSymbol, qtyFor, type BotState } from "./risk.ts";
import { emaCrossSignal } from "./strategy.ts";
import { Telegram } from "./telegram.ts";
import { PumpTrader } from "./pump/trader.ts";
import { Journal } from "./journal.ts";
import { NewsScanner } from "./news/scanner.ts";
import { OptionsTrader } from "./options/trader.ts";
import type { Position } from "./alpaca.ts";
import { Office, officeConfigFromEnv } from "./office/office.ts";
import { analystTicket, kenaiReview, newDeskMemory, recordExit, runChain, type KenaiContext, type Review } from "./office/chain.ts";
import type { AgentId, Ticket } from "./office/types.ts";
import type { Limits } from "./config.ts";
import { SwingTrader } from "./swing/trader.ts";

const cfg = loadConfig();
const alpaca = new Alpaca(cfg.alpaca);
const tg = cfg.telegram?.chatId ? new Telegram(cfg.telegram.token, cfg.telegram.chatId) : null;
const state: BotState = { halted: false };
let pump: PumpTrader | null = null;
let news: NewsScanner | null = null;
let options: OptionsTrader | null = null;
let swing: SwingTrader | null = null;
const journal = Journal.fromEnv();
const entryTimes = new Map<string, Date>(); // normalized symbol -> when the bot bought it
const cryptoSet = new Set(cfg.cryptoSymbols.map(normSymbol));
const STRATEGY = "EMA 9/21 crossover (test)";
// KenAI: every new trade walks the chain of command (see office/chain.ts); the office view streams it.
const office = new Office(officeConfigFromEnv(), cfg.mode);
const deskMemory = newDeskMemory();

/** Log a closed Alpaca position to the vault journal. */
function journalClose(p: Position, exitPrice: number | null, why: string, approx = false) {
  const sym = normSymbol(p.symbol);
  const exit = exitPrice && exitPrice > 0 ? exitPrice : p.price;
  recordExit(deskMemory, sym, (exit - p.avgEntry) * p.qty, new Date()); // Head Trader cools off after losses
  office.say("auditor", `Closed ${p.symbol} on the books (${why}).`);
  if (!journal) return;
  const crypto = cryptoSet.has(sym);
  journal.record({
    bot: crypto ? "crypto" : "stocks",
    symbol: p.symbol,
    account: cfg.mode,
    strategy: STRATEGY,
    entryTime: entryTimes.get(sym) ?? null,
    exitTime: new Date(),
    entry: p.avgEntry,
    exit,
    size: `${p.qty} ${crypto ? "coins" : "sh"}`,
    pnl: (exit - p.avgEntry) * p.qty,
    unit: "$",
    riskUsd: (p.avgEntry * p.qty * cfg.limits.stopLossPct) / 100,
    stop: p.avgEntry * (1 - cfg.limits.stopLossPct / 100),
    target: p.avgEntry * (1 + cfg.limits.takeProfitPct / 100),
    entryReason: "9-bar EMA crossed above the 21-bar EMA on 5-minute bars (long only).",
    exitReason: why,
    approx,
  });
  entryTimes.delete(sym);
}
const LOOP_MS = 60_000;
let lastSummaryDay = "";
let flattenedForDay = "";

const usd = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;
const log = (msg: string) => console.log(`${new Date().toLocaleTimeString()}  ${msg}`);
async function notify(msg: string) {
  log(msg);
  await tg?.send(msg);
}
/** Same as notify, and the message shows up as that agent talking in the office. */
const notifyAs = (agent: AgentId) => (msg: string) => {
  office.say(agent, msg);
  return notify(msg);
};

/** Final sign-off: Kenai's rules, or kendry by Telegram when the CEO is the approver (silence = veto). */
async function signOffTicket(t: Ticket, ctx: KenaiContext, limits: Limits, rules?: { maxFillsPerHour: number; dayLossShare: number }, label: string = cfg.mode): Promise<Review> {
  if (t.approver === "kenai") return kenaiReview(t, ctx, limits, rules);
  const target = t.target > 0 ? `target $${t.target.toFixed(2)}` : "no fixed target";
  await tg?.send(
    `🧾 Ticket #${t.id} needs your sign-off (${label}): buy ${t.qty} ${t.symbol} ~$${t.notional.toFixed(2)}, ` +
      `stop $${t.stop.toFixed(2)}, ${target}.\nHead Trader ✅ Risk ✅. ` +
      `Reply /approve ${t.id} or /veto ${t.id} (no answer in ${office.cfg.ceoTimeoutSec}s = veto).`,
  );
  return office.askCeo(t);
}

async function reportFill(order: Order, why: string): Promise<Order> {
  await new Promise((r) => setTimeout(r, 3000));
  const o = await alpaca.getOrder(order.id).catch(() => order);
  const price = o.filled_avg_price ? ` @ $${Number(o.filled_avg_price).toFixed(2)}` : ` (${o.status})`;
  await notifyAs("execution")(`${o.side === "buy" ? "🟢 Bought" : "🔴 Sold"} ${o.qty} ${o.symbol}${price}. ${why}`);
  if (o.side === "buy") entryTimes.set(normSymbol(o.symbol), new Date());
  return o;
}

/** Sell everything at Alpaca and journal each position (exit prices estimated). */
async function closeAllAndJournal(why: string) {
  const positions = await alpaca.positions().catch(() => [] as Position[]);
  await alpaca.closeAll();
  for (const p of positions) journalClose(p, p.price, why, true);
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
      await tg?.send(await statusText());
      if (options) await tg?.send(await options.status());
      if (swing) await tg?.send(await swing.status());
      return pump && tg?.send(pump.status());
    case "news":
      return tg?.send(news ? news.status() : "News scanner is off (NEWS_ENABLED=no).");
    case "newsoff":
      if (news) news.paused = true;
      return notify("🔕 News alerts paused. /newson turns them back on.");
    case "newson":
      if (news) news.paused = false;
      return notify("📰 News alerts on.");
    case "options":
      return tg?.send(options ? await options.status() : "Options bot is off (OPTIONS_ENABLED=no).");
    case "optionsstop":
      if (options) options.halted = true;
      return notify("⛔ Options: no new trades. Open options still follow their stop, target and close-out.");
    case "optionsstart":
      if (options) options.halted = false;
      return notify("▶️ Options: trading news again.");
    case "swing":
      return tg?.send(swing ? await swing.status() : "Swing bot is off (SWING_ENABLED=no).");
    case "swingstop":
      if (swing) swing.halted = true;
      return notify("⛔ Swing: no new buys. Holdings stay; sells and the emergency stop still run.");
    case "swingstart":
      if (swing) swing.halted = false;
      return notify("▶️ Swing: buying again at the next rebalance.");
    case "pump":
      return tg?.send(pump ? pump.status() : "Pump.fun trading is off (PUMP_ENABLED=no).");
    case "pumpstop":
      if (pump) pump.paused = true;
      return notify("⛔ Pump.fun: no new buys. Open coins still sell on their rules; /pumpsell sells them now.");
    case "pumpstart":
      if (pump) pump.paused = false;
      return notify("▶️ Pump.fun: hunting again.");
    case "pumpsell":
      await pump?.sellAll();
      return notify("🧯 Pump.fun: sold all coins.");
    case "stop":
      if (pump) pump.paused = true;
      if (options) options.halted = true;
      if (swing) swing.halted = true;
      state.halted = true;
      state.haltReason = "stopped from phone";
      return notify("⛔ Stopped. No new trades. Open positions are kept; send /flatten to sell everything.");
    case "start":
    case "resume":
      if (pump) pump.paused = false;
      if (options) options.halted = false;
      if (swing) swing.halted = false;
      state.halted = false;
      state.haltReason = undefined;
      return notify("▶️ Resumed. The bot may open new trades again.");
    case "approve":
    case "veto": {
      const id = Number(text.trim().split(/\s+/)[1]?.replace("#", ""));
      const waiting = office.waitingIds;
      const target = Number.isInteger(id) && id > 0 ? id : waiting.length === 1 ? waiting[0] : NaN;
      if (!office.decide(target, cmd === "approve", "Telegram")) {
        return tg?.send(
          waiting.length
            ? `Tickets waiting for you: ${waiting.map((w) => `#${w}`).join(", ")}. Send /${cmd} <number>.`
            : "No tickets are waiting for you.",
        );
      }
      return;
    }
    case "office": {
      const waiting = office.waitingIds;
      const tail = waiting.length ? ` Waiting for you: ${waiting.map((w) => `#${w}`).join(", ")}.` : "";
      return tg?.send(`🏢 KenAI: ${office.standup()}${tail}`);
    }
    case "flatten":
    case "panic":
      state.halted = true;
      state.haltReason = "flattened from phone";
      if (pump) pump.paused = true;
      await pump?.sellAll();
      if (options) {
        options.halted = true;
        await options.closeAll("sell-everything from phone (/flatten)");
      }
      if (swing) {
        swing.halted = true;
        await swing.closeAll("sell-everything from phone (/flatten)");
      }
      await closeAllAndJournal("sell-everything from phone (/flatten)");
      return notify("🧯 Cancelled all orders, sold all positions, and stopped. Send /start to resume.");
    default:
      return tg?.send(
        "Commands:\n/status – account and positions\n/office – KenAI ticket count\n/approve <n> · /veto <n> – sign off on a ticket\n/stop – no new trades\n/start – resume\n/flatten – sell everything and stop\n" +
          "/news – latest scored headlines\n/newsoff · /newson – pause or resume news alerts\n" +
          "/options – options paper bot\n/optionsstop · /optionsstart – options on or off\n" +
          "/swing – swing ETF paper bot\n/swingstop · /swingstart – swing buys off or on\n" +
          "/pump – pump.fun status\n/pumpstop – no new pump.fun buys\n/pumpstart – resume pump.fun\n/pumpsell – sell all pump.fun coins",
      );
  }
}

async function tick() {
  const clock = await alpaca.clock();
  const day = clock.now.toISOString().slice(0, 10);
  const stocks = new Set(cfg.symbols.map(normSymbol));
  const cryptos = new Map(cfg.cryptoSymbols.map((s) => [normSymbol(s), s]));
  const isCrypto = (sym: string) => cryptos.has(normSymbol(sym));

  if (!clock.isOpen && lastSummaryDay !== day && flattenedForDay === day) {
    lastSummaryDay = day;
    await notifyAs("kenai")(`📊 Stock market close summary\n${await statusText()}\n🏢 KenAI: ${office.standup()}`);
  }
  const minutesToClose = clock.isOpen ? (clock.nextClose.getTime() - clock.now.getTime()) / 60_000 : 0;
  const openTime = new Date(clock.nextClose.getTime() - 390 * 60_000); // regular session is 6.5h
  const minutesSinceOpen = clock.isOpen ? (clock.now.getTime() - openTime.getTime()) / 60_000 : 0;
  const stocksActive = clock.isOpen && minutesToClose > 10;
  if (!stocksActive && cryptos.size === 0) return;

  let [acct, positions] = await Promise.all([alpaca.account(), alpaca.positions()]);

  // Day trading stocks: never hold them overnight. Crypto positions are left alone.
  if (clock.isOpen && minutesToClose <= 10 && flattenedForDay !== day) {
    flattenedForDay = day;
    const stockPositions = positions.filter((p) => !isCrypto(p.symbol));
    for (const p of stockPositions) {
      await alpaca.closePosition(p.symbol);
      journalClose(p, p.price, "flat before the close", true);
    }
    if (stockPositions.length) await notify(`🔔 Closing ${stockPositions.length} stock position(s) before the bell.`);
    positions = positions.filter((p) => isCrypto(p.symbol));
  }

  // Daily loss limit trips a halt and closes everything.
  if (!state.halted && dayPnl(acct) <= -cfg.limits.dailyLossLimitUsd) {
    state.halted = true;
    state.haltReason = "daily loss limit";
    await closeAllAndJournal("daily loss limit hit");
    office.status("risk", "blocked", "daily loss limit");
    await notifyAs("risk")(
      `⛔ Daily loss limit hit (${usd(dayPnl(acct))}). Sold everything and stopped. Send /start to override.`,
    );
    return;
  }

  const barsFor = (sym: string) => (isCrypto(sym) ? alpaca.cryptoBars(cryptos.get(normSymbol(sym))!) : alpaca.bars(sym));

  // Exits: stop-loss / take-profit, then strategy sell signals.
  const held = new Set<string>();
  for (const p of positions) {
    const crypto = isCrypto(p.symbol);
    held.add(normSymbol(p.symbol));
    if (!crypto && !stocksActive) continue;
    const why = exitReason(p, cfg.limits);
    const tracked = crypto || stocks.has(normSymbol(p.symbol));
    const signalSell = !why && tracked && emaCrossSignal(await barsFor(p.symbol)) === "sell";
    if (why || signalSell) {
      const reason = why ?? "EMA crossed down";
      const o = await reportFill(await alpaca.closePosition(p.symbol), reason);
      journalClose(p, o.filled_avg_price ? Number(o.filled_avg_price) : null, reason, !o.filled_avg_price);
      held.delete(normSymbol(p.symbol));
    }
  }

  // Entries: crypto any time, stocks only inside the regular session window.
  let openCount = held.size;
  const midnight = new Date(clock.now);
  midnight.setHours(0, 0, 0, 0);
  let tradesToday = await alpaca.buysSince(midnight);
  const weekPnl = await alpaca.weekPnl(acct.equity);
  const candidates = [...cfg.cryptoSymbols, ...(stocksActive ? cfg.symbols : [])];
  const blockFor = (crypto: boolean) =>
    crypto
      ? blockReason(state, acct, openCount, cfg.limits, Infinity, Infinity, tradesToday, weekPnl)
      : blockReason(state, acct, openCount, cfg.limits, minutesToClose, minutesSinceOpen, tradesToday, weekPnl);
  const deskBlock = candidates.length ? blockFor(isCrypto(candidates[0])) : "markets closed";
  office.status("risk", deskBlock ? "blocked" : "idle", deskBlock ?? "desk open");
  office.status("scout", candidates.length ? "working" : "idle", candidates.length ? `watching ${candidates.join(", ")}` : "markets closed");
  for (const symbol of candidates) {
    if (held.has(normSymbol(symbol))) continue;
    const crypto = isCrypto(symbol);
    if (blockFor(crypto)) continue;
    const bars = await barsFor(symbol);
    if (emaCrossSignal(bars) !== "buy") continue;
    const price = bars[bars.length - 1].c;
    const qty = qtyFor(price, cfg.limits, acct.buyingPower, crypto ? 6 : 4);
    if (!(qty > 0)) continue;
    office.say("scout", `${symbol}: 9-bar EMA crossed above the 21-bar EMA. Passing it to the Analyst.`);
    const ticket = analystTicket(office.ticketId(), symbol, price, qty, cfg.limits, "EMA crossed up.");
    const done = await runChain(ticket, {
      mem: deskMemory,
      limits: cfg.limits,
      approver: office.approver,
      riskCheck: async () => {
        acct = await alpaca.account();
        return blockFor(crypto);
      },
      signOff: (t) => signOffTicket(t, { dayPnl: dayPnl(acct), fillsLastHour: office.fillsLastHour() }, cfg.limits),
      execute: async (t) => {
        const o = await reportFill(await alpaca.submitMarket(t.symbol, t.qty, "buy", crypto), `EMA crossed up. Ticket #${t.id}.`);
        return o.filled_avg_price ? `${o.qty} @ $${Number(o.filled_avg_price).toFixed(2)}` : `order ${o.status}`;
      },
      update: (t, agent, text) => {
        office.ticket(t, agent, text);
        if (t.state === "rejected") log(`Ticket #${t.id} rejected by ${agent}: ${t.stamps.at(-1)?.note}`);
      },
    });
    if (done.state !== "filled") continue;
    openCount++;
    tradesToday++;
    acct = await alpaca.account();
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

await notify(`🤖 AItrader started (${cfg.mode}). Stocks: ${cfg.symbols.join(", ") || "none"}. Crypto 24/7: ${cfg.cryptoSymbols.join(", ") || "off"}. Send /help for commands.`);
office.listen();
office.say(
  "kenai",
  `Good morning, CEO. KenAI is open (${cfg.mode}). ${office.approver === "kenai" ? "I'm signing off on trades today." : "Every trade needs your sign-off."}`,
);
setInterval(() => office.say("kenai", `Standup: ${office.standup()}`), 30 * 60_000).unref();
if (cfg.news.enabled) {
  news = new NewsScanner(alpaca, cfg.news, notifyAs("news"));
  office.status("news", "working", "reading headlines");
  if (cfg.options.enabled) {
    options = new OptionsTrader(new Alpaca(cfg.options.alpaca), cfg.options, notifyAs("options"), journal);
    const o = options;
    news.onAlert((a) => o.onNews(a));
    await o.start();
  }
  await news.start();
} else if (cfg.options.enabled) {
  log("Options bot needs the news scanner: set NEWS_ENABLED=yes. Options stay off.");
}
if (cfg.swing.enabled) {
  swing = new SwingTrader(new Alpaca(cfg.swing.alpaca), cfg.swing, office, (t, ctx, limits, rules) => signOffTicket(t, ctx, limits, rules, "swing paper"), notifyAs("scout"), journal);
  await swing.start();
}
if (cfg.pump.enabled) {
  pump = new PumpTrader(cfg.pump, notifyAs("pump"), journal);
  office.status("pump", "working", `hunting pump.fun (${cfg.pump.mode})`);
  await pump.start();
}
await Promise.all([tradingLoop(), commandLoop()]);
