// Swing ETF paper trader. Once a day, a few minutes before the close, it works out target
// weights (trend + rotation, see rules.ts), sells what's out of the plan, and sends each buy
// through the KenAI chain (Head Trader -> Risk -> sign-off -> Execution). It manages a
// SWING_CAPITAL_USD slice of its OWN Alpaca paper account, so the day bot never touches it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Alpaca, Order, Position } from "../alpaca.ts";
import type { Limits, SwingConfig } from "../config.ts";
import type { Journal } from "../journal.ts";
import { dayPnl } from "../risk.ts";
import { newDeskMemory, runChain, type KenaiContext, type Review } from "../office/chain.ts";
import type { AgentId, Ticket } from "../office/types.ts";
import {
  blend, planOrders, rotationDecisionIndex, rotationWeights, swingBlockReason, trendWeights,
  type Holding, type SwingState,
} from "./rules.ts";

export interface SwingOffice {
  ticketId(): number;
  approver: "kenai" | "ceo";
  fillsLastHour(): number;
  say(agent: AgentId, text: string): void;
  status(agent: AgentId, status: "idle" | "working" | "waiting" | "blocked", note?: string): void;
  ticket(t: Ticket, agent: AgentId, text: string): void;
}

export type SignOff = (t: Ticket, ctx: KenaiContext, limits: Limits, rules?: typeof SWING_KENAI_RULES) => Promise<Review>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const usd = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;
const STRATEGY = "Swing ETF trend + rotation";
// Swing buys come in batches once a day, so the day-trading pacing rules don't fit:
const SWING_HEAD_TRADER = { maxLossesPerDay: 1000, cooldownMin: 0 };
export const SWING_KENAI_RULES = { maxFillsPerHour: 20, dayLossShare: 0.5 };

/** YYYY-MM-DD in New York time. */
export const nyDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });

export class SwingTrader {
  private state: SwingState;
  private running = false;
  private mem = newDeskMemory();

  constructor(
    private alpaca: Alpaca,
    private cfg: SwingConfig,
    private office: SwingOffice,
    private signOff: SignOff,
    private notify: (msg: string) => Promise<void>,
    private journal: Journal | null,
  ) {
    this.state = this.load();
  }

  get halted() { return this.state.halted; }
  set halted(v: boolean) {
    this.state.halted = v;
    this.save();
  }

  async start() {
    this.log(`📈 Swing paper bot on: ${this.cfg.symbols.join(", ")} · ${usd(this.cfg.capitalUsd)} slice · decides ${this.cfg.runMinBeforeClose} min before the close`);
    void (async () => {
      for (;;) {
        try {
          await this.tick();
        } catch (e) {
          this.running = false;
          this.log(`swing error: ${e instanceof Error ? e.message : e}`);
        }
        await sleep(60_000);
      }
    })();
  }

  private async tick() {
    const clock = await this.alpaca.clock();
    if (!clock.isOpen) return;
    const minToClose = (clock.nextClose.getTime() - clock.now.getTime()) / 60_000;
    const today = nyDay(clock.now);
    if (minToClose > this.cfg.runMinBeforeClose || minToClose < 3 || this.state.lastRunDay === today || this.running) return;
    this.running = true;
    try {
      await this.rebalance(today, clock.now);
    } finally {
      this.state.lastRunDay = today;
      this.save();
      this.running = false;
    }
  }

  /** Today's plan: closes (history + live price), target weights. Exported pieces are in rules.ts. */
  private async targets(today: string): Promise<{ weights: Record<string, number>; prices: Record<string, number>; note: string }> {
    const syms = this.cfg.symbols;
    const need = Math.max(this.cfg.trendSma, this.cfg.rotationLookback) + 40;
    const start = new Date(Date.now() - Math.ceil(need * 1.6 + 30) * 86_400_000);
    const [bars, snaps] = await Promise.all([this.alpaca.dailyBars(syms, start), this.alpaca.stockSnapshots(syms)]);
    const prices: Record<string, number> = {};
    const byDate: Record<string, Map<string, number>> = {};
    for (const s of syms) {
      const price = snaps[s]?.price;
      if (!(price > 0)) throw new Error(`no live price for ${s}`);
      prices[s] = price;
      byDate[s] = new Map((bars[s] ?? []).map((b) => [nyDay(new Date(b.t)), b.c] as [string, number]).filter(([d]) => d < today));
      byDate[s].set(today, price);
    }
    // Days every ETF traded (they share a calendar), oldest first, today last.
    const days = [...byDate[syms[0]].keys()].filter((d) => syms.every((s) => byDate[s].has(d))).sort();
    if (days.at(-1) !== today) throw new Error("today's prices are missing");
    const closesUpTo = (i: number) => Object.fromEntries(syms.map((s) => [s, days.slice(0, i + 1).map((d) => byDate[s].get(d)!)]));
    const trend = trendWeights(closesUpTo(days.length - 1), this.cfg.trendSma);

    const after = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
    const later = new Date(Date.parse(today) + 12 * 86_400_000).toISOString().slice(0, 10);
    const next = (await this.alpaca.tradingDays(after, later))[0] ?? null;
    const di = rotationDecisionIndex(days, days.length - 1, next);
    const rot = di >= 0 ? rotationWeights(closesUpTo(di), this.cfg.rotationLookback, this.cfg.rotationTop) : {};
    const w = blend(trend, rot, this.cfg.trendShare);
    for (const s of Object.keys(w)) w[s] = Math.min(w[s], this.cfg.maxWeight);
    const up = Object.entries(trend).filter(([, v]) => v > 0).map(([s]) => s);
    const picks = Object.entries(rot).filter(([, v]) => v > 0).map(([s]) => s);
    const note = `Trend (above ${this.cfg.trendSma}-day avg): ${up.join(", ") || "none"}. Rotation picks (from ${days[di] ?? "?"}): ${picks.join(", ") || "cash"}.`;
    return { weights: w, prices, note };
  }

  private async rebalance(today: string, now: Date) {
    this.office.status("scout", "working", "swing: planning today's ETF holdings");
    const { weights, prices, note } = await this.targets(today);
    const positions = await this.alpaca.positions();
    const holdings: Holding[] = positions.map((p) => ({ symbol: p.symbol, qty: p.qty, price: prices[p.symbol] ?? p.price, avgEntry: p.avgEntry }));
    const sliceEquity = () => this.state.cash + holdings.reduce((a, h) => a + h.qty * h.price, 0);
    this.state.peak = Math.max(this.state.peak, sliceEquity());
    this.office.say("scout", `Swing desk: ${note}`);

    const plan = planOrders({ weights, holdings, prices, sliceEquity: sliceEquity(), cash: this.state.cash, stopPct: this.cfg.stopPct, band: 0.25 });
    if (plan.length === 0) {
      this.office.status("scout", "idle", "swing: no changes today");
      return this.notify(`📈 Swing: no changes today. Slice ${usd(sliceEquity())} (cash ${usd(this.state.cash)}). ${note}`);
    }
    const done: string[] = [];
    for (const o of plan.filter((p) => p.side === "sell")) {
      const pos = positions.find((p) => p.symbol === o.symbol);
      if (!pos) continue;
      const order = o.closeAll ? await this.alpaca.closePosition(o.symbol) : await this.alpaca.submitMarket(o.symbol, o.qty!, "sell");
      const f = await this.filled(order);
      const qty = f.qty || (o.closeAll ? pos.qty : o.qty!);
      const price = f.price || pos.price;
      this.state.cash += qty * price;
      const h = holdings.find((x) => x.symbol === o.symbol)!;
      h.qty = Math.max(0, h.qty - qty);
      this.record(pos, qty, price, o.reason, now, !f.price);
      this.office.say("execution", `Swing: sold ${qty} ${o.symbol} @ $${price.toFixed(2)} (${o.reason}).`);
      done.push(`🔴 ${o.symbol} ${usd(qty * price)} (${o.reason})`);
    }
    this.save();

    const eq = sliceEquity();
    const limits = this.limits(eq);
    for (const o of plan.filter((p) => p.side === "buy")) {
      const price = prices[o.symbol];
      const t: Ticket = {
        id: this.office.ticketId(), symbol: o.symbol, side: "buy", qty: Math.floor((o.notional / price) * 1e4) / 1e4, price,
        notional: o.notional, stop: price * (1 - this.cfg.stopPct / 100), target: 0,
        reason: `Swing ${o.reason}. ${note}`, desk: "analyst", stamps: [], state: "open", approver: "kenai", createdAt: now.toISOString(),
      };
      const fin = await runChain(t, {
        mem: this.mem,
        limits,
        approver: this.office.approver,
        headTraderRules: SWING_HEAD_TRADER,
        riskCheck: async () => {
          const acct = await this.alpaca.account();
          return swingBlockReason(this.state, sliceEquity(), this.cfg.maxDrawdownPct, acct.tradingBlocked, t.notional);
        },
        signOff: async (tk) => this.signOff(tk, { dayPnl: dayPnl(await this.alpaca.account()), fillsLastHour: this.office.fillsLastHour() }, limits, SWING_KENAI_RULES),
        execute: async (tk) => {
          const f = await this.filled(await this.alpaca.submitNotional(tk.symbol, tk.notional, "buy"));
          const spent = f.qty && f.price ? f.qty * f.price : tk.notional;
          this.state.cash -= spent;
          const h = holdings.find((x) => x.symbol === tk.symbol);
          if (h) h.qty += f.qty || tk.qty;
          else holdings.push({ symbol: tk.symbol, qty: f.qty || tk.qty, price, avgEntry: f.price || price });
          this.save();
          return f.price ? `${f.qty} @ $${f.price.toFixed(2)}` : "order sent";
        },
        update: (tk, agent, text) => this.office.ticket(tk, agent, text),
      });
      done.push(fin.state === "filled" ? `🟢 ${o.symbol} ${usd(o.notional)} (${o.reason})` : `⚪ ${o.symbol} not bought: ${fin.stamps.at(-1)?.note ?? fin.state}`);
    }
    this.state.peak = Math.max(this.state.peak, sliceEquity());
    this.office.status("scout", "idle", "swing: done for today");
    await this.notify(`📈 Swing rebalance (paper)\n${done.join("\n")}\nSlice ${usd(sliceEquity())} · cash ${usd(this.state.cash)}\n${note}`);
  }

  /** Swing limits in the shape the KenAI chain expects (Risk Officer + Kenai read these). */
  private limits(eq: number): Limits {
    const maxPos = Math.max(1, eq * this.cfg.maxWeight) + 0.01;
    return {
      riskPerTradeUsd: (maxPos * this.cfg.stopPct) / 100,
      maxTradesPerDay: 50,
      weeklyLossLimitUsd: eq,
      maxPositionUsd: maxPos,
      maxOpenPositions: this.cfg.symbols.length,
      dailyLossLimitUsd: eq * 0.05,
      stopLossPct: this.cfg.stopPct,
      takeProfitPct: 0,
    };
  }

  private async filled(order: Order): Promise<{ qty: number; price: number }> {
    for (let i = 0; i < 5; i++) {
      await sleep(2000);
      const o = await this.alpaca.getOrder(order.id).catch(() => order);
      if (o.status === "filled" || o.status === "partially_filled") return { qty: Number(o.filled_qty ?? o.qty) || 0, price: Number(o.filled_avg_price) || 0 };
      if (o.status === "rejected" || o.status === "canceled") throw new Error(`order ${o.status}`);
    }
    return { qty: 0, price: 0 };
  }

  private record(p: Position, qty: number, price: number, why: string, now: Date, approx: boolean) {
    this.journal?.record({
      bot: "swing", symbol: p.symbol, account: "paper", strategy: STRATEGY, entryTime: null, exitTime: now,
      entry: p.avgEntry, exit: price, size: `${qty} sh`, pnl: (price - p.avgEntry) * qty, unit: "$",
      entryReason: "ETF in the swing plan (trend above its average and/or a top rotation pick).", exitReason: why, approx,
    });
  }

  async status(): Promise<string> {
    const positions = await this.alpaca.positions();
    const value = positions.reduce((a, p) => a + p.qty * p.price, 0);
    const eq = this.state.cash + value;
    const lines = [
      `📈 Swing (paper) · ${this.state.halted ? "⛔ stopped" : "▶️ running"} · slice ${usd(eq)} (start ${usd(this.cfg.capitalUsd)}, peak ${usd(this.state.peak)})`,
      `Cash ${usd(this.state.cash)} · last run ${this.state.lastRunDay || "never"}`,
    ];
    for (const p of positions) lines.push(`${p.symbol}: ${p.qty} @ $${p.avgEntry.toFixed(2)} → $${p.price.toFixed(2)} (${usd(p.unrealizedPl)})`);
    return lines.join("\n");
  }

  async closeAll(why: string) {
    const positions = await this.alpaca.positions();
    await this.alpaca.closeAll();
    for (const p of positions) {
      this.state.cash += p.qty * p.price;
      this.record(p, p.qty, p.price, why, new Date(), true);
    }
    this.save();
  }

  private load(): SwingState {
    try {
      if (existsSync(this.cfg.stateFile)) return JSON.parse(readFileSync(this.cfg.stateFile, "utf8")) as SwingState;
    } catch (e) {
      this.log(`swing state unreadable, starting fresh: ${e instanceof Error ? e.message : e}`);
    }
    return { cash: this.cfg.capitalUsd, peak: this.cfg.capitalUsd, lastRunDay: "", halted: false };
  }

  private save() {
    try {
      mkdirSync(dirname(this.cfg.stateFile), { recursive: true });
      writeFileSync(this.cfg.stateFile, JSON.stringify(this.state, null, 1));
    } catch (e) {
      console.error("swing state:", e instanceof Error ? e.message : e);
    }
  }

  private log(msg: string) {
    void this.notify(msg);
  }
}
