// pump.fun momentum trader.
// 1. Every PUMP_SCAN_SEC it scans the busiest pump.fun coins (GeckoTerminal) and buys the hot ones.
// 2. It streams every trade on the coins it holds (PumpPortal websocket) and checks the exit rules
//    on each trade, so a dump or trailing stop triggers within one trade, not on a timer.
// 3. Buys and sells go through PumpPortal's Lightning API, which signs and lands them quickly
//    from the wallet linked to PUMP_API_KEY.
// practice mode does everything except send orders: fills are simulated at the streamed price.
import { Connection, PublicKey } from "@solana/web3.js";
import { exitReason, pickCoins, type HotCoin, type PumpLimits } from "./rules.ts";
import { Scanner } from "./scanner.ts";
import type { Journal } from "../journal.ts";
import type { LivePosition, LiveTrade } from "../office/types.ts";

const TRADE_URL = "https://pumpportal.fun/api/trade";
const WS_URL = "wss://pumpportal.fun/api/data";
const FEE = 0.01; // PumpPortal Lightning fee per side, roughly; pump.fun's own fee is in the streamed prices

export interface PumpConfig {
  mode: "practice" | "live";
  apiKey: string;
  walletAddress: string;
  rpcUrl: string;
  dexes: string[];
  scanSec: number;
  buySlippagePct: number;
  sellSlippagePct: number;
  buyPriorityFeeSol: number;
  sellPriorityFeeSol: number;
  practiceStartSol: number;
  limits: PumpLimits;
}

interface Position {
  mint: string;
  name: string;
  costSol: number;
  openedMs: number;
  entry: number; // market cap (SOL) at entry; 0 until the first streamed trade
  peak: number;
  last: number;
  prev: number;
  selling: boolean;
  why: string; // why we bought it
}

interface TradeMsg {
  mint?: string;
  txType?: string;
  marketCapSol?: number;
}

type Notify = (msg: string) => Promise<void>;
const sol = (n: number) => `${n < 0 ? "-" : ""}${Math.abs(n).toFixed(4)} SOL`;
const today = () => new Date().toISOString().slice(0, 10);

export class PumpTrader {
  private conn: Connection;
  private ws: WebSocket | null = null;
  private positions = new Map<string, Position>();
  private recent = new Map<string, number>(); // mint -> last time we traded it
  private lastBuyMs = 0;
  private balanceSol = 0;
  private practiceBalance: number;
  private day = today();
  private dayPnl = 0;
  private trades: number[] = [];
  private emptyScans = 0;
  private scanner: Scanner;
  /** Live tab: told about every buy as it lands (sells reach it through the journal). */
  onOpen: ((t: LiveTrade) => void) | null = null;
  paused = false;

  constructor(
    private cfg: PumpConfig,
    private notify: Notify,
    private journal: Journal | null = null,
  ) {
    if (!cfg.apiKey) throw new Error("Pump.fun needs PUMP_API_KEY in bot/.env (from pumpportal.fun/trading-api/setup).");
    if (cfg.mode === "live" && !cfg.walletAddress) {
      throw new Error("Live pump.fun needs PUMP_WALLET_ADDRESS (the public address of the PumpPortal wallet).");
    }
    this.conn = new Connection(cfg.rpcUrl, "confirmed");
    this.practiceBalance = cfg.practiceStartSol;
    this.scanner = new Scanner(cfg.dexes);
  }

  async start() {
    await this.refreshBalance();
    const l = this.cfg.limits;
    await this.notify(
      `🎰 Pump.fun ${this.cfg.mode === "live" ? "LIVE" : "practice"} on. Balance ${sol(this.balanceSol)}.\n` +
        `Buys ${l.buySol} SOL of coins with ${l.minBuyers5m}+ buyers in 5 min, up to ${l.maxOpen} at once.\n` +
        `Exits: dump -${l.dumpPct}% in one trade, stop -${l.stopLossPct}%, trailing ${l.trailPct}% after +${l.trailStartPct}%, ` +
        `take-profit +${l.takeProfitPct}%, ${l.maxHoldMin} min max. Daily stop -${l.dailyLossSol} SOL.`,
    );
    this.connect();
    setInterval(
      () => this.scan().catch((e) => console.error("pump scan:", e instanceof Error ? e.message : e)),
      this.cfg.scanSec * 1000,
    );
    setInterval(() => this.checkTimers(), 2000);
    setInterval(() => this.refreshBalance().catch(() => {}), 60_000);
  }

  // ---------- live trade stream ----------
  private connect() {
    const ws = new WebSocket(`${WS_URL}?api-key=${encodeURIComponent(this.cfg.apiKey)}`);
    this.ws = ws;
    ws.addEventListener("open", () => {
      const keys = [...this.positions.keys()];
      if (keys.length) ws.send(JSON.stringify({ method: "subscribeTokenTrade", keys }));
    });
    ws.addEventListener("message", (ev) => {
      let m: TradeMsg;
      try {
        m = JSON.parse(String(ev.data)) as TradeMsg;
      } catch {
        return;
      }
      if (m.mint && (m.txType === "buy" || m.txType === "sell")) this.onTrade(m);
    });
    ws.addEventListener("close", () => {
      this.ws = null;
      setTimeout(() => this.connect(), 2000);
    });
    ws.addEventListener("error", () => ws.close());
  }

  private watch(mint: string, on: boolean) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ method: on ? "subscribeTokenTrade" : "unsubscribeTokenTrade", keys: [mint] }));
    }
  }

  private onTrade(m: TradeMsg) {
    const p = this.positions.get(m.mint!);
    if (!p) return;
    const mcap = m.marketCapSol ?? 0;
    if (!(mcap > 0)) return;
    p.prev = p.last || mcap;
    p.last = mcap;
    p.peak = Math.max(p.peak, mcap);
    if (p.selling && !p.entry) return; // still buying: entry is set once the buy lands
    if (!p.entry) p.entry = mcap;
    this.maybeExit(p);
  }

  private maybeExit(p: Position) {
    if (p.selling) return;
    const why = exitReason(
      { entry: p.entry, peak: p.peak || p.entry, last: p.last, prev: p.prev, heldMs: Date.now() - p.openedMs },
      this.cfg.limits,
    );
    if (why) this.sell(p, why).catch((e) => console.error("pump sell:", e));
  }

  private checkTimers() {
    for (const p of this.positions.values()) this.maybeExit(p);
  }

  // ---------- scanning and buying ----------
  private async scan() {
    this.rollDay();
    if (!this.canBuy()) return;
    const result = await this.scanner.scan();
    if (!result) return; // backing off after a rate limit
    const { coins, source } = result;
    this.emptyScans = coins.length ? 0 : this.emptyScans + 1;
    if (this.emptyScans === 12) {
      await this.notify(`⚠️ Pump.fun scanner found no ${this.cfg.dexes.join("/")} coins 12 scans in a row. Check the PowerShell window for errors.`);
    }
    const now = Date.now();
    const picks = pickCoins(
      coins,
      this.cfg.limits,
      (mint) => this.positions.has(mint) || now - (this.recent.get(mint) ?? 0) < 30 * 60_000,
    );
    console.log(`${new Date().toLocaleTimeString()}  pump scan (${source.split("?")[0]}): ${coins.length} coins, ${picks.length} hot enough`);
    for (const c of picks) {
      if (!this.canBuy()) break;
      await this.buy(c);
    }
  }

  private canBuy(): boolean {
    const l = this.cfg.limits;
    if (this.paused || this.positions.size >= l.maxOpen) return false;
    if (Date.now() - this.lastBuyMs < l.cooldownSec * 1000) return false;
    if (this.balanceSol - l.buySol < l.minBalanceSol) return false;
    return true;
  }

  private async buy(c: HotCoin) {
    const l = this.cfg.limits;
    this.lastBuyMs = Date.now();
    this.recent.set(c.mint, Date.now());
    const p: Position = {
      mint: c.mint,
      name: c.name.split(" / ")[0].slice(0, 16),
      costSol: l.buySol,
      openedMs: Date.now(),
      entry: 0,
      peak: 0,
      last: 0,
      prev: 0,
      selling: true, // blocks exits until the buy has landed
      why: `Hot coin: ${c.buyers5m} buyers and ${c.buys5m} buys vs ${c.sells5m} sells in 5 min, price +${c.change5mPct.toFixed(0)}% in 5 min, mcap $${Math.round(c.mcapUsd).toLocaleString()}.`,
    };
    this.positions.set(c.mint, p);
    this.watch(c.mint, true); // stream before buying so the entry price is fresh

    if (this.cfg.mode === "practice") {
      this.practiceBalance -= l.buySol;
    } else {
      await this.refreshBalance();
      const before = this.balanceSol;
      const sig = await this.lightning({
        action: "buy",
        mint: c.mint,
        amount: l.buySol,
        denominatedInSol: "true",
        slippage: this.cfg.buySlippagePct,
        priorityFee: this.cfg.buyPriorityFeeSol,
      });
      if (!sig || !(await this.confirmed(sig, `buy ${p.name}`))) {
        this.positions.delete(c.mint);
        this.watch(c.mint, false);
        return;
      }
      await this.refreshBalance();
      p.costSol = Math.max(l.buySol, before - this.balanceSol);
    }
    await this.refreshBalance();
    p.openedMs = Date.now();
    p.entry = p.last; // latest streamed price; 0 means "set on the next trade"
    p.peak = p.last;
    p.selling = false;
    this.onOpen?.({
      bot: "pump", action: "open", symbol: p.name, size: `${p.costSol.toFixed(4)} SOL`, price: p.entry || null, pnl: null,
      unit: "SOL", account: this.cfg.mode, reason: p.why, link: `https://pump.fun/coin/${p.mint}`,
    });
    await this.notify(
      `🟢 ${this.tag()}Bought ${p.name} for ${p.costSol.toFixed(4)} SOL · ${c.buyers5m} buyers/5m, ` +
        `+${c.change5mPct.toFixed(0)}%, mcap $${Math.round(c.mcapUsd).toLocaleString()}\nhttps://pump.fun/coin/${c.mint}`,
    );
  }

  // ---------- selling ----------
  private async sell(p: Position, why: string) {
    p.selling = true;
    let received: number;
    if (this.cfg.mode === "practice") {
      const ratio = p.entry > 0 && p.last > 0 ? p.last / p.entry : 1;
      received = p.costSol * ratio * (1 - FEE) * (1 - FEE);
      this.practiceBalance += received;
    } else {
      await this.refreshBalance();
      const before = this.balanceSol;
      const sig = await this.lightning({
        action: "sell",
        mint: p.mint,
        amount: "100%",
        denominatedInSol: "false",
        slippage: this.cfg.sellSlippagePct,
        priorityFee: this.cfg.sellPriorityFeeSol,
      });
      if (!sig || !(await this.confirmed(sig, `sell ${p.name}`))) {
        p.selling = false; // retried on the next trade or timer tick
        return;
      }
      await this.refreshBalance();
      received = Math.max(0, this.balanceSol - before);
    }
    this.positions.delete(p.mint);
    this.watch(p.mint, false);
    await this.refreshBalance();
    const pnl = received - p.costSol;
    this.dayPnl += pnl;
    this.trades.push(pnl);
    const secs = Math.round((Date.now() - p.openedMs) / 1000);
    this.journal?.record({
      bot: "pump",
      symbol: p.name,
      account: this.cfg.mode,
      strategy: "pump.fun momentum",
      entryTime: new Date(p.openedMs),
      exitTime: new Date(),
      entry: p.entry || null,
      exit: p.last || null,
      size: `${p.costSol.toFixed(4)} SOL`,
      pnl,
      unit: "SOL",
      entryReason: p.why,
      exitReason: why,
      link: `https://pump.fun/coin/${p.mint}`,
    });
    await this.notify(
      `${pnl >= 0 ? "💰" : "🔴"} ${this.tag()}Sold ${p.name} after ${secs}s: ${why}. ` +
        `P&L ${sol(pnl)}. Today ${sol(this.dayPnl)}. Balance ${sol(this.balanceSol)}.`,
    );
    if (!this.paused && this.dayPnl <= -this.cfg.limits.dailyLossSol) {
      this.paused = true;
      await this.notify(`⛔ Pump.fun daily loss stop hit (${sol(this.dayPnl)}). No more buys today. /pumpstart to override.`);
    }
  }

  async sellAll(reason = "sell-all from phone") {
    for (const p of [...this.positions.values()]) if (!p.selling) await this.sell(p, reason);
  }

  /** Read-only view for the Live tab: wallet balance, today's P&L and open coins (P&L estimated from market cap). */
  snapshot(): { mode: "practice" | "live"; balanceSol: number; dayPnl: number; paused: boolean; positions: LivePosition[] } {
    this.rollDay();
    const positions = [...this.positions.values()].map((p) => ({
      bot: "pump" as const,
      symbol: p.name,
      size: `${p.costSol.toFixed(4)} SOL`,
      entry: p.entry || null,
      price: p.last || null,
      pnl: p.entry > 0 && p.last > 0 ? p.costSol * (p.last / p.entry - 1) : null,
      unit: "SOL" as const,
      link: `https://pump.fun/coin/${p.mint}`,
    }));
    return { mode: this.cfg.mode, balanceSol: this.balanceSol, dayPnl: this.dayPnl, paused: this.paused, positions };
  }

  status(): string {
    const wins = this.trades.filter((t) => t > 0).length;
    const lines = [
      `🎰 Pump.fun ${this.cfg.mode} · ${this.paused ? "⛔ paused" : "▶️ hunting"} · balance ${sol(this.balanceSol)}`,
      `Today ${sol(this.dayPnl)} · ${this.trades.length} trades since start (${wins} wins)`,
    ];
    for (const p of this.positions.values()) {
      const pnl = p.entry > 0 ? `${((p.last / p.entry - 1) * 100).toFixed(0)}%` : "?";
      lines.push(`${p.name}: ${pnl}, ${Math.round((Date.now() - p.openedMs) / 1000)}s`);
    }
    return lines.join("\n");
  }

  // ---------- plumbing ----------
  private tag() {
    return this.cfg.mode === "practice" ? "[practice] " : "";
  }

  private rollDay() {
    if (this.day !== today()) {
      this.day = today();
      this.dayPnl = 0;
    }
  }

  private async refreshBalance() {
    if (this.cfg.mode === "practice") {
      this.balanceSol = this.practiceBalance;
      return;
    }
    this.balanceSol = Number(await this.conn.getBalance(new PublicKey(this.cfg.walletAddress))) / 1e9;
  }

  /** PumpPortal Lightning: they build, sign with the API key's wallet, and send. Returns the signature. */
  private async lightning(body: Record<string, string | number>): Promise<string | null> {
    try {
      const res = await fetch(`${TRADE_URL}?api-key=${encodeURIComponent(this.cfg.apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, pool: "auto", skipPreflight: "true" }),
      });
      const text = await res.text();
      let j: { signature?: string; errors?: unknown } = {};
      try {
        j = JSON.parse(text);
      } catch {
        /* not JSON */
      }
      const errs = Array.isArray(j.errors) ? j.errors : j.errors ? [j.errors] : [];
      if (!res.ok || !j.signature || errs.length) {
        await this.notify(`⚠️ ${body.action} ${body.mint} failed: ${(errs.length ? JSON.stringify(errs) : text).slice(0, 160)}`);
        return null;
      }
      return j.signature;
    } catch (e) {
      await this.notify(`⚠️ ${body.action} failed: ${e instanceof Error ? e.message : e}`);
      return null;
    }
  }

  private async confirmed(sig: string, label: string): Promise<boolean> {
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 750));
      const st = (await this.conn.getSignatureStatuses([sig]).catch(() => null))?.value[0];
      if (st?.err) {
        await this.notify(`⚠️ ${label} failed on-chain: https://solscan.io/tx/${sig}`);
        return false;
      }
      if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return true;
    }
    await this.notify(`⚠️ ${label} not confirmed after 30s: https://solscan.io/tx/${sig}`);
    return false;
  }
}
