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
import { analystTicket, coolingOff, kenaiReview, loadDeskMemory, recordExit, runChain, saveDeskMemory, type KenaiContext, type Review } from "./office/chain.ts";
import type { AgentId, Ticket } from "./office/types.ts";
import type { Limits } from "./config.ts";
import { SwingTrader } from "./swing/trader.ts";
import { euWindow, limitPrice, thinReason } from "./eu/session.ts";
import { LiveFeed, alpacaSource, closeFromRecord } from "./office/live.ts";

const cfg = loadConfig();
const alpaca = new Alpaca(cfg.alpaca);
const tg = cfg.telegram?.chatId ? new Telegram(cfg.telegram.token, cfg.telegram.chatId) : null;
const state: BotState = { halted: false };
let pump: PumpTrader | null = null;
let news: NewsScanner | null = null;
let options: OptionsTrader | null = null;
let swing: SwingTrader | null = null;
// No vault on this PC (or JOURNAL=off): still feed closed trades to the Live tab, just don't write notes.
const journal = Journal.fromEnv() ?? Journal.feedOnly();
const entryTimes = new Map<string, Date>(); // normalized symbol -> when the bot bought it
const cryptoSet = new Set(cfg.cryptoSymbols.map(normSymbol));
// EU session (US-listed European stocks in US pre-market). Filled in at startup with the symbols
// Alpaca says are tradable and fractionable.
let euSymbols: string[] = [];
const euSet = new Set<string>();
let euActiveNow = false; // true while the EU window is open: stocks can only be sold with limit orders then
const euPendingSell = new Map<string, { orderId: string; p: Position; why: string }>(); // open limit sells by symbol
const STRATEGY = "EMA 9/21 crossover (test)";
// KenAI: every new trade walks the chain of command (see office/chain.ts); the office view streams it.
const office = new Office(officeConfigFromEnv(), cfg.mode);
// The Head Trader's memory (losses today, recent exits) is saved so a restart can't reset a cool-off.
const DESK_FILE = process.env.DESK_STATE_FILE || "D:\\obsid\\data\\office\\desk.json";
const deskMemory = loadDeskMemory(DESK_FILE);
let coolNoticeDay = "";
// Live tab: closed trades from every bot (they all write to the journal) and account balances.
Journal.onRecord((r) => office.trade(closeFromRecord(r)));
const live = new LiveFeed(office);

/** Log a closed Alpaca position to the vault journal. */
function journalClose(p: Position, exitPrice: number | null, why: string, approx = false) {
  const sym = normSymbol(p.symbol);
  const exit = exitPrice && exitPrice > 0 ? exitPrice : p.price;
  recordExit(deskMemory, sym, (exit - p.avgEntry) * p.qty, new Date()); // Head Trader cools off after losses
  saveDeskMemory(deskMemory, DESK_FILE);
  office.say("auditor", `Closed ${p.symbol} on the books (${why}).`);
  const crypto = cryptoSet.has(sym);
  const eu = euSet.has(sym);
  journal.record({
    bot: crypto ? "crypto" : eu ? "eu" : "stocks",
    symbol: p.symbol,
    account: cfg.mode,
    strategy: eu ? `${STRATEGY}, EU pre-market` : STRATEGY,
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
  if (euActiveNow) {
    // Pre-market: Alpaca won't take market orders for stocks, so stocks go out as limit sells.
    await alpaca.cancelAllOrders();
    euPendingSell.clear();
    for (const p of positions) {
      if (cryptoSet.has(normSymbol(p.symbol))) {
        await alpaca.closePosition(p.symbol);
        journalClose(p, p.price, why, true);
      } else {
        await euSell(p, why);
      }
    }
    return;
  }
  await alpaca.closeAll();
  for (const p of positions) journalClose(p, p.price, why, true);
}

/** Latest price for an EU symbol: last 5-min bar, else the position's price. */
async function euLast(symbol: string, fallback = 0): Promise<number> {
  const bars = await alpaca.bars(symbol, "5Min", 1, cfg.eu.feed).catch(() => []);
  return bars.at(-1)?.c ?? fallback;
}

/**
 * Sell a stock position with an extended-hours limit order (pre-market). If an earlier sell is
 * still open, it is canceled and placed again at a fresh price.
 */
async function euSell(p: Position, why: string) {
  const sym = normSymbol(p.symbol);
  const pending = euPendingSell.get(sym);
  if (pending) {
    if (await euSettle(sym)) return;
    await alpaca.cancelOrder(pending.orderId).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 1500)); // let the cancel free the shares before selling again
    if (await euSettle(sym)) return; // it filled just before the cancel
    euPendingSell.delete(sym);
  }
  const last = await euLast(p.symbol, p.price);
  const px = limitPrice("sell", last, cfg.eu.exitSlippagePct);
  const order = await alpaca.submitLimitExtended(p.symbol, p.qty, "sell", px);
  await new Promise((r) => setTimeout(r, 3000));
  const o = await alpaca.getOrder(order.id).catch(() => order);
  if (o.status === "filled") {
    await notifyAs("execution")(`🔴 Sold ${o.qty} ${o.symbol} @ $${Number(o.filled_avg_price).toFixed(2)} (pre-market). ${why}`);
    journalClose(p, Number(o.filled_avg_price), why);
  } else {
    euPendingSell.set(sym, { orderId: order.id, p, why });
    await notifyAs("execution")(`🟠 Selling ${p.qty} ${p.symbol}, limit $${px.toFixed(2)} (pre-market, ${o.status}). ${why}`);
  }
}

/** If a pending EU sell has filled, journal it and forget it. Returns true when it filled. */
async function euSettle(sym: string): Promise<boolean> {
  const pending = euPendingSell.get(sym);
  if (!pending) return false;
  const o = await alpaca.getOrder(pending.orderId).catch(() => null);
  if (o?.status !== "filled") return false;
  euPendingSell.delete(sym);
  await notifyAs("execution")(`🔴 Sold ${o.qty} ${o.symbol} @ $${Number(o.filled_avg_price).toFixed(2)} (pre-market). ${pending.why}`);
  journalClose(pending.p, Number(o.filled_avg_price), pending.why);
  return true;
}

/** Buy with an extended-hours limit order; cancels it if it hasn't filled in EU_FILL_WAIT_SEC. */
async function euBuy(symbol: string, qty: number, px: number, ticketId: number): Promise<string> {
  const order = await alpaca.submitLimitExtended(symbol, qty, "buy", px);
  const deadline = Date.now() + cfg.eu.fillWaitSec * 1000;
  let o = order;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    o = await alpaca.getOrder(order.id).catch(() => o);
    if (o.status === "filled") break;
  }
  if (o.status !== "filled") {
    await alpaca.cancelOrder(order.id).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 1000));
    o = await alpaca.getOrder(order.id).catch(() => o);
  }
  const filled = Number(o.filled_qty ?? (o.status === "filled" ? o.qty : 0));
  if (!(filled > 0)) throw new Error(`no fill at limit $${px.toFixed(2)} in ${cfg.eu.fillWaitSec}s, order canceled`);
  const avg = Number(o.filled_avg_price);
  entryTimes.set(normSymbol(symbol), new Date());
  await notifyAs("execution")(`🟢 Bought ${filled} ${symbol} @ $${avg.toFixed(2)} (EU pre-market). Ticket #${ticketId}.`);
  return `${filled} @ $${avg.toFixed(2)}${o.status === "filled" ? "" : " (part filled, rest canceled)"}`;
}

/** One-line "I'm alive" for the hourly heartbeat. */
function heartbeatText(): string {
  const stocks = state.halted
    ? `⛔ stopped (${state.haltReason ?? "by you"})`
    : coolingOff(deskMemory)
      ? "🧊 cooling off after losses, no buys until tomorrow"
      : "watching for a buy signal";
  const lines = [`💓 AItrader running (${cfg.mode}). Stocks/crypto: ${stocks}.`, `🏢 ${office.standup()}`];
  if (pump) {
    const p = pump.snapshot();
    lines.push(`🚀 Pump.fun (${p.mode}): ${p.paused ? "paused" : "hunting"}, ${p.positions.length} open, today ${p.dayPnl >= 0 ? "+" : ""}${p.dayPnl.toFixed(4)} SOL.`);
  }
  return lines.join("\n");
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
  // EU session: US pre-market, 4:00-9:30 AM ET on trading days, while Europe's exchanges are open.
  const eu = euWindow(clock);
  const euOn = cfg.eu.enabled && euSymbols.length > 0 && eu.active;
  euActiveNow = euOn;
  const euFlatTime = euOn && eu.minutesToUsOpen <= cfg.eu.flatMinBeforeUsOpen;
  if (!stocksActive && !euOn && cryptos.size === 0) return;

  for (const sym of [...euPendingSell.keys()]) await euSettle(sym); // journal EU sells that filled since last minute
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

  const isEu = (sym: string) => euSet.has(normSymbol(sym));
  const barsFor = (sym: string) =>
    isCrypto(sym)
      ? alpaca.cryptoBars(cryptos.get(normSymbol(sym))!)
      : alpaca.bars(sym, "5Min", 60, isEu(sym) ? cfg.eu.feed : "iex");

  // Exits: stop-loss / take-profit, then strategy sell signals.
  const held = new Set<string>();
  for (const p of positions) {
    const crypto = isCrypto(p.symbol);
    held.add(normSymbol(p.symbol));
    // Pre-market: EU positions sell with limit orders (stop, target, EMA down, or flat before 9:30).
    if (!crypto && euOn) {
      if (!isEu(p.symbol)) continue;
      const why = euFlatTime ? "flat before the US open" : exitReason(p, cfg.limits);
      const signalSell = !why && emaCrossSignal(await barsFor(p.symbol)) === "sell";
      if (why || signalSell || euPendingSell.has(normSymbol(p.symbol))) {
        await euSell(p, why ?? (signalSell ? "EMA crossed down" : "still selling"));
      }
      continue;
    }
    if (!crypto && !stocksActive) continue;
    // An EU position that didn't sell in pre-market is closed as soon as the regular session opens.
    if (!crypto && isEu(p.symbol) && !stocks.has(normSymbol(p.symbol))) {
      const pending = euPendingSell.get(normSymbol(p.symbol));
      if (pending) await alpaca.cancelOrder(pending.orderId).catch(() => undefined); // frees the shares to sell
      euPendingSell.delete(normSymbol(p.symbol));
      const reason = "EU position left over from pre-market";
      const o = await reportFill(await alpaca.closePosition(p.symbol), reason);
      journalClose(p, o.filled_avg_price ? Number(o.filled_avg_price) : null, reason, !o.filled_avg_price);
      held.delete(normSymbol(p.symbol));
      continue;
    }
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
  const euCandidates = euOn && !euFlatTime ? euSymbols : [];
  const candidates = [...cfg.cryptoSymbols, ...(stocksActive ? cfg.symbols : []), ...euCandidates];
  // Same risk.ts rules for every market. For EU the "session" is pre-market: no entries in its
  // first 15 minutes (4:00-4:15 AM ET) or its last 30 (after 9:00 AM ET).
  const blockFor = (crypto: boolean, euTrade = false) =>
    crypto
      ? blockReason(state, acct, openCount, cfg.limits, Infinity, Infinity, tradesToday, weekPnl)
      : euTrade
        ? blockReason(state, acct, openCount, cfg.limits, eu.minutesToUsOpen, eu.minutesSinceStart, tradesToday, weekPnl)
        : blockReason(state, acct, openCount, cfg.limits, minutesToClose, minutesSinceOpen, tradesToday, weekPnl);
  const deskBlock = candidates.length ? blockFor(isCrypto(candidates[0]), isEu(candidates[0]) && euOn) : "markets closed";
  office.status("risk", deskBlock ? "blocked" : "idle", deskBlock ?? "desk open");
  office.status("scout", candidates.length ? "working" : "idle", candidates.length ? `watching ${candidates.join(", ")}` : "markets closed");
  for (const symbol of candidates) {
    if (held.has(normSymbol(symbol))) continue;
    const crypto = isCrypto(symbol);
    const euTrade = !crypto && euOn && isEu(symbol) && !stocksActive;
    if (blockFor(crypto, euTrade)) continue;
    const bars = await barsFor(symbol);
    if (euTrade && (bars.length === 0 || thinReason(bars, clock.now, cfg.eu.minBarsLastHour))) continue;
    if (emaCrossSignal(bars) !== "buy") continue;
    // EU orders are limits a little above the last price; size off that limit so the fill can't go over the caps.
    const price = euTrade ? limitPrice("buy", bars[bars.length - 1].c, cfg.eu.limitSlippagePct) : bars[bars.length - 1].c;
    const qty = qtyFor(price, cfg.limits, acct.buyingPower, crypto ? 6 : 4);
    if (!(qty > 0)) continue;
    office.say("scout", `${symbol}${euTrade ? " (EU pre-market)" : ""}: 9-bar EMA crossed above the 21-bar EMA. Passing it to the Analyst.`);
    const ticket = analystTicket(
      office.ticketId(), symbol, price, qty, cfg.limits,
      euTrade ? "EMA crossed up in US pre-market while Europe is open (limit order)." : "EMA crossed up.",
    );
    const done = await runChain(ticket, {
      mem: deskMemory,
      limits: cfg.limits,
      approver: office.approver,
      riskCheck: async () => {
        acct = await alpaca.account();
        return blockFor(crypto, euTrade);
      },
      signOff: (t) => signOffTicket(t, { dayPnl: dayPnl(acct), fillsLastHour: office.fillsLastHour() }, cfg.limits),
      execute: async (t) => {
        if (euTrade) return euBuy(t.symbol, t.qty, t.price, t.id);
        const o = await reportFill(await alpaca.submitMarket(t.symbol, t.qty, "buy", crypto), `EMA crossed up. Ticket #${t.id}.`);
        return o.filled_avg_price ? `${o.qty} @ $${Number(o.filled_avg_price).toFixed(2)}` : `order ${o.status}`;
      },
      update: (t, agent, text) => {
        office.ticket(t, agent, text);
        if (t.state === "rejected") log(`Ticket #${t.id} rejected by ${agent}: ${t.stamps.at(-1)?.note}`);
        const day = new Date().toISOString().slice(0, 10);
        if (t.state === "rejected" && agent === "headtrader" && coolingOff(deskMemory) && coolNoticeDay !== day) {
          coolNoticeDay = day; // once a day, so a quiet bot is never a mystery
          void notifyAs("headtrader")(
            `🧊 Stocks and crypto are cooling off: ${t.stamps.at(-1)?.note}. No new stock or crypto buys until tomorrow (UTC). Pump.fun, options and swing keep their own rules.`,
          );
        }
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

if (cfg.eu.enabled) {
  for (const sym of cfg.eu.symbols) {
    const a = await alpaca.asset(sym).catch(() => null);
    if (a?.tradable && a.fractionable) {
      euSymbols.push(sym);
      euSet.add(normSymbol(sym));
    } else {
      log(`EU: skipping ${sym} (${a ? "not tradable or not fractionable at Alpaca" : "not found at Alpaca"}).`);
    }
  }
}
const euNote = cfg.eu.enabled ? ` EU pre-market 4:00-9:30 AM ET (paper): ${euSymbols.join(", ") || "none usable"}.` : "";
await notify(`🤖 AItrader started (${cfg.mode}). Stocks: ${cfg.symbols.join(", ") || "none"}. Crypto 24/7: ${cfg.cryptoSymbols.join(", ") || "off"}.${euNote} Send /help for commands.`);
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
live.add(
  alpacaSource("main", `Alpaca ${cfg.mode} · stocks, EU, crypto`, alpaca, cfg.mode, (p) => {
    const sym = normSymbol(p.symbol);
    return cryptoSet.has(sym) || p.assetClass === "crypto" ? "crypto" : euSet.has(sym) ? "eu" : "stocks";
  }),
);
if (options) live.add(alpacaSource("options", "Alpaca paper · options", new Alpaca(cfg.options.alpaca), "paper", () => "options"));
if (swing) live.add(alpacaSource("swing", "Alpaca paper · swing ETFs", new Alpaca(cfg.swing.alpaca), "paper", () => "swing"));
if (cfg.pump.enabled) {
  pump = new PumpTrader(cfg.pump, notifyAs("pump"), journal);
  const pt = pump;
  pt.onOpen = (t) => office.trade(t);
  live.add({
    id: "pump",
    label: `pump.fun wallet (${cfg.pump.mode})`,
    reportsOpens: true,
    read: async () => {
      const s = pt.snapshot();
      return { id: "pump", label: `pump.fun wallet (${s.mode})`, kind: "solana", mode: s.mode, unit: "SOL", equity: s.balanceSol, dayPnl: s.dayPnl, cash: s.balanceSol, positions: s.positions };
    },
  });
  office.status("pump", "working", `hunting pump.fun (${cfg.pump.mode})`);
  await pump.start();
}
live.start(Number(process.env.LIVE_POLL_SEC) || 15);
// Heartbeat: a short Telegram note every HEARTBEAT_MIN minutes (default 60, "off" turns it off),
// so a quiet bot is clearly alive and you can see why it isn't trading.
const heartbeatMin = (process.env.HEARTBEAT_MIN || "60").toLowerCase() === "off" ? 0 : Number(process.env.HEARTBEAT_MIN) || 60;
if (heartbeatMin > 0 && tg) {
  setInterval(() => void tg.send(heartbeatText()).catch(() => undefined), heartbeatMin * 60_000).unref();
}
await Promise.all([tradingLoop(), commandLoop()]);
