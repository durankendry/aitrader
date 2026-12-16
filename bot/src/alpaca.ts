// Minimal Alpaca REST client (trading + market data). Docs: https://docs.alpaca.markets
import type { Config } from "./config.ts";

export interface Bar { t: string; o: number; h: number; l: number; c: number; v: number }
export interface Account { equity: number; lastEquity: number; buyingPower: number; tradingBlocked: boolean }
export interface Position { symbol: string; qty: number; avgEntry: number; price: number; unrealizedPl: number }
export interface Clock { isOpen: boolean; nextOpen: Date; nextClose: Date; now: Date }
export interface Order { id: string; symbol: string; side: string; qty: string; status: string; filled_avg_price: string | null }

export class Alpaca {
  constructor(private cfg: Config["alpaca"]) {}

  private async call<T>(base: string, path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(base + path, {
      ...init,
      headers: {
        "APCA-API-KEY-ID": this.cfg.keyId,
        "APCA-API-SECRET-KEY": this.cfg.secret,
        "Content-Type": "application/json",
      },
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Alpaca ${init.method || "GET"} ${path}: HTTP ${res.status} ${text.slice(0, 200)}`);
    return (text ? JSON.parse(text) : null) as T;
  }
  private trade<T>(path: string, init?: RequestInit) { return this.call<T>(this.cfg.tradingUrl, path, init); }

  async account(): Promise<Account> {
    const a = await this.trade<Record<string, string | boolean>>("/v2/account");
    return {
      equity: Number(a.equity),
      lastEquity: Number(a.last_equity),
      buyingPower: Number(a.buying_power),
      tradingBlocked: Boolean(a.trading_blocked || a.account_blocked),
    };
  }

  async positions(): Promise<Position[]> {
    const ps = await this.trade<Record<string, string>[]>("/v2/positions");
    return ps.map((p) => ({
      symbol: p.symbol,
      qty: Number(p.qty),
      avgEntry: Number(p.avg_entry_price),
      price: Number(p.current_price),
      unrealizedPl: Number(p.unrealized_pl),
    }));
  }

  async clock(): Promise<Clock> {
    const c = await this.trade<{ is_open: boolean; next_open: string; next_close: string; timestamp: string }>("/v2/clock");
    return { isOpen: c.is_open, nextOpen: new Date(c.next_open), nextClose: new Date(c.next_close), now: new Date(c.timestamp) };
  }

  async bars(symbol: string, timeframe = "5Min", limit = 60): Promise<Bar[]> {
    const start = new Date(Date.now() - 5 * 24 * 3600_000).toISOString();
    const q = new URLSearchParams({ timeframe, start, limit: "10000", feed: "iex", adjustment: "raw" });
    const r = await this.call<{ bars: Bar[] | null }>(this.cfg.dataUrl, `/v2/stocks/${symbol}/bars?${q}`);
    return (r.bars ?? []).slice(-limit);
  }

  async cryptoBars(symbol: string, timeframe = "5Min", limit = 60): Promise<Bar[]> {
    const q = new URLSearchParams({ symbols: symbol, timeframe, limit: String(limit), sort: "desc" });
    const r = await this.call<{ bars: Record<string, Bar[]> }>(this.cfg.dataUrl, `/v1beta3/crypto/us/bars?${q}`);
    return (r.bars?.[symbol] ?? []).slice().reverse();
  }

  submitMarket(symbol: string, qty: number, side: "buy" | "sell", crypto = false): Promise<Order> {
    return this.trade<Order>("/v2/orders", {
      method: "POST",
      body: JSON.stringify({ symbol, qty: String(qty), side, type: "market", time_in_force: crypto ? "gtc" : "day" }),
    });
  }

  /** Buy orders placed since `since` (counts trades taken today, across restarts). */
  async buysSince(since: Date): Promise<number> {
    const q = new URLSearchParams({ status: "all", after: since.toISOString(), limit: "200", direction: "desc" });
    const orders = await this.trade<Order[]>(`/v2/orders?${q}`);
    return orders.filter((o) => o.side === "buy" && o.status !== "canceled" && o.status !== "rejected").length;
  }

  /** Profit or loss over roughly the last 7 days. */
  async weekPnl(currentEquity: number): Promise<number> {
    const h = await this.trade<{ equity: (number | null)[] }>("/v2/account/portfolio/history?period=1W&timeframe=1D");
    const first = (h.equity ?? []).find((e) => e != null && e > 0);
    return first ? currentEquity - first : 0;
  }

  getOrder(id: string): Promise<Order> { return this.trade<Order>(`/v2/orders/${id}`); }

  closePosition(symbol: string): Promise<Order> {
    return this.trade<Order>(`/v2/positions/${encodeURIComponent(symbol.replace("/", ""))}`, { method: "DELETE" });
  }

  async closeAll(): Promise<void> {
    await this.trade("/v2/orders", { method: "DELETE" });
    await this.trade("/v2/positions?cancel_orders=true", { method: "DELETE" });
  }
}
