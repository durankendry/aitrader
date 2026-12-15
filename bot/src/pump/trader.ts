// pump.fun trader: watches new launches (PumpPortal websocket), buys the ones that pass
// the filter, and sells on take-profit / stop-loss / time limit.
// practice mode simulates every trade from live bonding-curve prices and spends nothing.
// live mode signs real transactions with the burner wallet in bot/pump-wallet.json.
import {
  Connection,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { buyQuoteTokens, decodeCurve, sellQuoteSol, type Curve } from "./curve.ts";
import { exitReason, skipReason, type NewToken, type PumpLimits } from "./rules.ts";

const PUMP_PROGRAM = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
const WS_URL = "wss://pumpportal.fun/api/data";
const TRADE_URL = "https://pumpportal.fun/api/trade-local";

export interface PumpConfig {
  mode: "practice" | "live";
  rpcUrl: string;
  slippagePct: number;
  priorityFeeSol: number;
  limits: PumpLimits;
  practiceStartSol: number;
}

interface Position {
  mint: string;
  symbol: string;
  curve: PublicKey;
  costSol: number;
  tokens: bigint; // raw units
  openedMs: number;
  lastValueSol: number | null;
  selling: boolean;
}

export interface Trade { symbol: string; pnlSol: number }

type Notify = (msg: string) => Promise<void>;
const sol = (n: number) => `${n >= 0 ? "" : "-"}${Math.abs(n).toFixed(4)} SOL`;

export class PumpTrader {
  private conn: Connection;
  private positions = new Map<string, Position>();
  private ws: WebSocket | null = null;
  private lastBuyMs = 0;
  private practiceBalance: number;
  private balanceSol = 0;
  readonly closed: Trade[] = [];
  paused = false;

  constructor(
    private cfg: PumpConfig,
    private wallet: Keypair | null,
    private notify: Notify,
  ) {
    if (cfg.mode === "live" && !wallet) throw new Error("Live pump trading needs bot/pump-wallet.json (npm run pump:wallet).");
    this.conn = new Connection(cfg.rpcUrl, "confirmed");
    this.practiceBalance = cfg.practiceStartSol;
  }

  async start() {
    await this.refreshBalance();
    await this.notify(
      `🎰 Pump.fun ${this.cfg.mode === "live" ? "LIVE" : "practice"} mode on. Balance ${sol(this.balanceSol)}. ` +
        `Buys ${this.cfg.limits.buySol} SOL per coin, max ${this.cfg.limits.maxOpen} at once, ` +
        `+${this.cfg.limits.takeProfitPct}% / -${this.cfg.limits.stopLossPct}% / ${this.cfg.limits.maxHoldMin} min.`,
    );
    this.connect();
    setInterval(() => this.monitor().catch((e) => console.error("pump monitor:", e)), 4000);
    setInterval(() => this.refreshBalance().catch(() => {}), 60_000);
  }

  private connect() {
    const ws = new WebSocket(WS_URL);
    this.ws = ws;
    ws.addEventListener("open", () => ws.send(JSON.stringify({ method: "subscribeNewToken" })));
    ws.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as NewToken;
        if (msg.mint) this.onNewToken(msg).catch((e) => console.error("pump buy:", e));
      } catch {
        /* ignore non-JSON */
      }
    });
    ws.addEventListener("close", () => {
      this.ws = null;
      setTimeout(() => this.connect(), 5000);
    });
    ws.addEventListener("error", () => ws.close());
  }

  private async refreshBalance() {
    if (this.cfg.mode === "practice" || !this.wallet) {
      this.balanceSol = this.practiceBalance;
      return;
    }
    this.balanceSol = Number(await this.conn.getBalance(this.wallet.publicKey)) / 1e9;
  }

  private async onNewToken(t: NewToken) {
    const now = Date.now();
    if (this.paused) return;
    if (skipReason(t, this.positions.size, this.lastBuyMs, now, this.balanceSol, this.cfg.limits)) return;
    this.lastBuyMs = now;
    const curve = t.bondingCurveKey
      ? new PublicKey(t.bondingCurveKey)
      : (await PublicKey.findProgramAddress([new TextEncoder().encode("bonding-curve"), new PublicKey(t.mint).toBytes()], PUMP_PROGRAM))[0];
    const symbol = (t.symbol || "?").slice(0, 12);
    const buySol = this.cfg.limits.buySol;

    let tokens: bigint;
    let costSol = buySol;
    if (this.cfg.mode === "practice") {
      const c = await this.readCurve(curve);
      if (!c) return;
      tokens = buyQuoteTokens(c, buySol);
      this.practiceBalance -= buySol;
    } else {
      await this.refreshBalance();
      const before = this.balanceSol;
      const sig = await this.trade({ action: "buy", mint: t.mint, amount: buySol, denominatedInSol: "true", pool: "pump" });
      if (!sig) return;
      tokens = await this.tokenBalance(t.mint);
      if (tokens === 0n) {
        await this.notify(`⚠️ Bought ${symbol} but no tokens showed up yet. Will retry selling on the time limit.`);
      }
      await this.refreshBalance();
      costSol = Math.max(buySol, before - this.balanceSol); // includes fees and account rent
    }
    await this.refreshBalance();
    this.positions.set(t.mint, { mint: t.mint, symbol, curve, costSol, tokens, openedMs: now, lastValueSol: null, selling: false });
    await this.notify(`🟢 ${this.tag()}Bought ${symbol} for ${costSol.toFixed(4)} SOL\nhttps://pump.fun/coin/${t.mint}`);
  }

  private async monitor() {
    for (const p of this.positions.values()) {
      if (p.selling) continue;
      const c = await this.readCurve(p.curve).catch(() => null);
      if (p.tokens === 0n && this.cfg.mode === "live") p.tokens = await this.tokenBalance(p.mint).catch(() => 0n);
      p.lastValueSol = c && !c.complete ? sellQuoteSol(c, p.tokens) : p.lastValueSol;
      const why = exitReason(p.costSol, p.lastValueSol, Date.now() - p.openedMs, this.cfg.limits, c?.complete);
      if (why) await this.sell(p, why);
    }
  }

  private async sell(p: Position, why: string) {
    p.selling = true;
    let received: number;
    if (this.cfg.mode === "practice") {
      received = p.lastValueSol ?? 0;
      this.practiceBalance += received;
    } else {
      await this.refreshBalance();
      const before = this.balanceSol;
      const sig = await this.trade({ action: "sell", mint: p.mint, amount: "100%", denominatedInSol: "false", pool: "auto" });
      if (!sig) {
        p.selling = false; // try again on the next check
        return;
      }
      await this.closeEmptyTokenAccounts(p.mint).catch((e) => console.error("close account:", e));
      await this.refreshBalance();
      received = Math.max(0, this.balanceSol - before);
    }
    this.positions.delete(p.mint);
    await this.refreshBalance();
    const pnl = received - p.costSol;
    this.closed.push({ symbol: p.symbol, pnlSol: pnl });
    await this.notify(`${pnl >= 0 ? "💰" : "🔴"} ${this.tag()}Sold ${p.symbol}: ${why}. P&L ${sol(pnl)}. Balance ${sol(this.balanceSol)}.`);
  }

  async sellAll(reason = "sell-all from phone") {
    for (const p of [...this.positions.values()]) if (!p.selling) await this.sell(p, reason);
  }

  status(): string {
    const total = this.closed.reduce((s, t) => s + t.pnlSol, 0);
    const wins = this.closed.filter((t) => t.pnlSol > 0).length;
    const lines = [
      `🎰 Pump.fun ${this.cfg.mode} · ${this.paused ? "⛔ paused" : "▶️ hunting"} · balance ${sol(this.balanceSol)}`,
      `Closed ${this.closed.length} trades (${wins} wins), total ${sol(total)}`,
    ];
    for (const p of this.positions.values()) {
      const mins = ((Date.now() - p.openedMs) / 60_000).toFixed(1);
      lines.push(`${p.symbol}: cost ${p.costSol} SOL, now ${p.lastValueSol == null ? "?" : p.lastValueSol.toFixed(4)} SOL, ${mins} min`);
    }
    return lines.join("\n");
  }

  private tag() {
    return this.cfg.mode === "practice" ? "[practice] " : "";
  }

  private async readCurve(curve: PublicKey): Promise<Curve | null> {
    const info = await this.conn.getAccountInfo(curve);
    return info ? decodeCurve(info.data) : null;
  }

  private async tokenBalance(mint: string): Promise<bigint> {
    const res = await this.conn.getParsedTokenAccountsByOwner(this.wallet!.publicKey, { mint: new PublicKey(mint) });
    let total = 0n;
    for (const a of res.value) {
      const amt = (a.account.data as { parsed?: { info?: { tokenAmount?: { amount?: string } } } }).parsed?.info?.tokenAmount?.amount;
      if (amt) total += BigInt(amt);
    }
    return total;
  }

  /** Get a transaction from PumpPortal, sign it with the burner wallet, send it, and wait for it. */
  private async trade(params: Record<string, string | number>): Promise<string | null> {
    const res = await fetch(TRADE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        publicKey: this.wallet!.publicKey.toBase58(),
        slippage: this.cfg.slippagePct,
        priorityFee: this.cfg.priorityFeeSol,
        ...params,
      }),
    });
    if (res.status !== 200) {
      await this.notify(`⚠️ ${params.action} ${params.mint} refused by PumpPortal: ${res.status} ${(await res.text()).slice(0, 120)}`);
      return null;
    }
    const tx = VersionedTransaction.deserialize(new Uint8Array(await res.arrayBuffer()));
    await tx.sign([this.wallet!]);
    return this.sendAndConfirm(tx, `${params.action} ${params.mint}`);
  }

  private async sendAndConfirm(tx: VersionedTransaction, label: string): Promise<string | null> {
    try {
      const sig = await this.conn.sendRawTransaction(tx.serialize(), { maxRetries: 3n });
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        const st = (await this.conn.getSignatureStatuses([sig])).value[0];
        if (st?.err) {
          await this.notify(`⚠️ ${label} failed on-chain: https://solscan.io/tx/${sig}`);
          return null;
        }
        if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return sig;
      }
      await this.notify(`⚠️ ${label} not confirmed after 45s: https://solscan.io/tx/${sig}`);
      return null;
    } catch (e) {
      await this.notify(`⚠️ ${label} failed: ${e instanceof Error ? e.message.slice(0, 150) : e}`);
      return null;
    }
  }

  /** Each coin's token account holds ~0.002 SOL of rent. Close empty ones to get it back. */
  private async closeEmptyTokenAccounts(mint: string) {
    const owner = this.wallet!.publicKey;
    const res = await this.conn.getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(mint) });
    const ixs: TransactionInstruction[] = [];
    for (const a of res.value) {
      const amt = (a.account.data as { parsed?: { info?: { tokenAmount?: { amount?: string } } } }).parsed?.info?.tokenAmount?.amount;
      if (amt !== "0") continue;
      ixs.push(
        new TransactionInstruction({
          programId: a.account.owner, // classic Token or Token-2022; both use CloseAccount = 9
          keys: [
            { pubkey: a.pubkey, isSigner: false, isWritable: true },
            { pubkey: owner, isSigner: false, isWritable: true },
            { pubkey: owner, isSigner: true, isWritable: false },
          ],
          data: new Uint8Array([9]),
        }),
      );
    }
    if (!ixs.length) return;
    const { blockhash } = await this.conn.getLatestBlockhash();
    const msg = new TransactionMessage({ payerKey: owner, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message();
    const tx = new VersionedTransaction(msg);
    await tx.sign([this.wallet!]);
    await this.sendAndConfirm(tx, "close token account");
  }

  stop() {
    this.ws?.close();
  }
}
