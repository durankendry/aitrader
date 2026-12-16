// Options paper trader. Listens to the news scanner; on strong, price-confirmed news about a
// symbol it trades, buys one near-the-money call (bullish) or put (bearish) and day-trades it:
// stop-loss, take-profit, and always flat before the close. Runs on its own Alpaca paper account
// so its bigger paper dollars never trip the $20 stock bot's loss limits.
import type { Alpaca, Order, Position } from "../alpaca.ts";
import type { Journal } from "../journal.ts";
import { priceConfirms, type NewsAlert } from "../news/rules.ts";
import { dayPnl } from "../risk.ts";
import {
  contractsFor, expiryWindow, isOptionSymbol, optionBlockReason, optionExitReason, parseOcc, pickContract, tickUp,
  type OptionLimits,
} from "./rules.ts";

export interface OptionsConfig { enabled: boolean; symbols: string[]; limits: OptionLimits }

interface Signal { alert: NewsAlert; at: number }
interface Entry { time: Date; reason: string }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const usd = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;

export class OptionsTrader {
  halted = false;
  private queue: Signal[] = [];
  private entries = new Map<string, Entry>();
  private tradedToday = new Map<string, string>(); // underlying -> day, one trade per stock per day
  private tradesToday = 0;
  private day = "";
  private lastNote = "";
  private symbols: Set<string>;

  constructor(
    private alpaca: Alpaca,
    private cfg: OptionsConfig,
    private notify: (msg: string) => Promise<void>,
    private journal: Journal | null,
  ) {
    this.symbols = new Set(cfg.symbols);
  }

  /** News scanner hook: queue strong, confirmed news on symbols we trade. */
  onNews(a: NewsAlert) {
    const l = this.cfg.limits;
    if (!this.symbols.has(a.symbol) || Math.abs(a.score) < l.minScore || !priceConfirms(a, l.minMovePct)) return;
    if (Date.now() - a.time.getTime() > l.signalMaxAgeMin * 60_000) return;
    this.queue = this.queue.filter((s) => s.alert.symbol !== a.symbol);
    this.queue.push({ alert: a, at: Date.now() });
    this.log(`options signal queued: ${a.symbol} ${a.score > 0 ? "CALL" : "PUT"} (${a.tags.join(", ")})`);
  }

  async start() {
    this.log(`🎯 Options paper bot on: ${[...this.symbols].join(", ")} · max ${usd(this.cfg.limits.maxPremiumUsd)} per trade`);
    void (async () => {
      for (;;) {
        try {
          await this.tick();
        } catch (e) {
          this.log(`options error: ${e instanceof Error ? e.message : e}`);
        }
        await sleep(30_000);
      }
    })();
  }

  private log(m: string) { console.log(`${new Date().toLocaleTimeString()}  ${m}`); }

  private async optionPositions(): Promise<Position[]> {
    return (await this.alpaca.positions()).filter((p) => p.assetClass === "us_option" || isOptionSymbol(p.symbol));
  }

  async tick() {
    const clock = await this.alpaca.clock();
    const day = clock.now.toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.tradesToday = 0;
    }
    if (!clock.isOpen) {
      this.queue = [];
      return;
    }
    const l = this.cfg.limits;
    const minutesToClose = (clock.nextClose.getTime() - clock.now.getTime()) / 60_000;
    const minutesSinceOpen = (clock.now.getTime() - (clock.nextClose.getTime() - 390 * 60_000)) / 60_000;

    // Exits first.
    let positions = await this.optionPositions();
    for (const p of positions) {
      const why = optionExitReason(p.avgEntry, p.price, l, minutesToClose);
      if (why) await this.close(p, why);
    }
    positions = await this.optionPositions();

    // Entries from fresh news signals.
    this.queue = this.queue.filter((s) => Date.now() - s.at < l.signalMaxAgeMin * 60_000);
    while (this.queue.length) {
      const acct = await this.alpaca.account();
      const block = optionBlockReason(
        { halted: this.halted, tradesToday: this.tradesToday, open: positions.length, dayPnl: dayPnl(acct) },
        l, minutesSinceOpen, minutesToClose,
      );
      if (block) {
        if (block !== this.lastNote) this.log(`options: no new trade (${block})`);
        this.lastNote = block;
        this.queue = [];
        return;
      }
      const sig = this.queue.shift()!;
      if (this.tradedToday.get(sig.alert.symbol) === day) continue;
      if (await this.enter(sig.alert, clock.now)) {
        this.tradedToday.set(sig.alert.symbol, day);
        this.tradesToday++;
        positions = await this.optionPositions();
      }
    }
  }

  private async enter(a: NewsAlert, now: Date): Promise<boolean> {
    const l = this.cfg.limits;
    const type = a.score > 0 ? "call" : "put";
    const snap = (await this.alpaca.stockSnapshots([a.symbol]))[a.symbol];
    if (!snap) return false;
    const exp = expiryWindow(now, l);
    const chain = await this.alpaca.optionChain(a.symbol, {
      type, expGte: exp.gte, expLte: exp.lte, strikeGte: snap.price * 0.95, strikeLte: snap.price * 1.05,
    });
    const c = pickContract(chain, snap.price, l);
    if (!c) {
      this.log(`options: no ${type} on ${a.symbol} fits (liquid, near the money, under ${usd(l.maxPremiumUsd)})`);
      return false;
    }
    const qty = contractsFor(c.ask, l);
    if (qty < 1) return false;
    const limit = tickUp(c.ask);
    let o: Order = await this.alpaca.submitOptionLimit(c.symbol, qty, "buy", limit);
    for (let i = 0; i < 6 && o.status !== "filled"; i++) {
      await sleep(5000);
      o = await this.alpaca.getOrder(o.id);
    }
    if (o.status !== "filled") {
      await this.alpaca.cancelOrder(o.id).catch(() => {});
      o = await this.alpaca.getOrder(o.id).catch(() => o);
      if (o.status !== "filled" && o.status !== "partially_filled") {
        this.log(`options: ${c.symbol} buy not filled at $${limit}, cancelled`);
        return false;
      }
    }
    const fill = Number(o.filled_avg_price ?? limit);
    const reason = `${a.score > 0 ? "Bullish" : "Bearish"} news (score ${a.score}: ${a.tags.join(", ")}), stock ${a.dayChangePct! >= 0 ? "+" : ""}${a.dayChangePct!.toFixed(1)}% today. "${a.headline}"`;
    this.entries.set(c.symbol, { time: new Date(), reason });
    const p = parseOcc(c.symbol)!;
    await this.notify(
      `🎯 Options (paper): bought ${o.qty}× ${a.symbol} ${p.expiry} $${p.strike} ${type.toUpperCase()} @ $${fill.toFixed(2)} (${usd(fill * 100 * Number(o.qty))}). ` +
        `Stop -${l.stopLossPct}%, target +${l.takeProfitPct}%, out before the close.\n${a.headline}`,
    );
    return true;
  }

  private async close(p: Position, why: string) {
    const order = await this.alpaca.closePosition(p.symbol);
    await sleep(3000);
    const o = await this.alpaca.getOrder(order.id).catch(() => order);
    const exit = o.filled_avg_price ? Number(o.filled_avg_price) : p.price;
    const pnl = (exit - p.avgEntry) * p.qty * 100;
    await this.notify(`🎯 Options (paper): sold ${p.qty}× ${p.symbol} @ $${exit.toFixed(2)} → ${usd(pnl)}. ${why}`);
    const e = this.entries.get(p.symbol);
    this.entries.delete(p.symbol);
    const l = this.cfg.limits;
    this.journal?.record({
      bot: "options", symbol: p.symbol, account: "paper", strategy: "news-driven options (paper)",
      entryTime: e?.time ?? null, exitTime: new Date(), entry: p.avgEntry, exit,
      size: `${p.qty} contract${p.qty === 1 ? "" : "s"}`, pnl, unit: "$",
      riskUsd: p.avgEntry * 100 * p.qty * (l.stopLossPct / 100),
      stop: p.avgEntry * (1 - l.stopLossPct / 100), target: p.avgEntry * (1 + l.takeProfitPct / 100),
      entryReason: e?.reason ?? "unknown (bot restarted while holding)", exitReason: why, approx: !o.filled_avg_price,
    });
  }

  async closeAll(why: string) {
    for (const p of await this.optionPositions()) await this.close(p, why);
  }

  async status(): Promise<string> {
    const [acct, ps] = await Promise.all([this.alpaca.account(), this.optionPositions()]);
    const lines = [
      `🎯 Options (paper) ${this.halted ? "⛔ stopped" : "▶️ on"} · today ${usd(dayPnl(acct))} · ${this.tradesToday}/${this.cfg.limits.maxTradesPerDay} trades`,
    ];
    if (ps.length === 0) lines.push("No open options.");
    for (const p of ps) lines.push(`${p.symbol}: ${p.qty} @ $${p.avgEntry.toFixed(2)} → $${p.price.toFixed(2)} (${usd(p.unrealizedPl)})`);
    return lines.join("\n");
  }
}
