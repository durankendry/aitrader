// Minimal Alpaca REST client (trading + market data). Docs: https://docs.alpaca.markets
import type { Config } from "./config.ts";

export interface Bar { t: string; o: number; h: number; l: number; c: number; v: number }
export interface Account { equity: number; lastEquity: number; buyingPower: number; tradingBlocked: boolean }
export interface Position { symbol: string; qty: number; avgEntry: number; price: number; unrealizedPl: number; assetClass?: string }
export interface NewsItem { id: number; headline: string; summary: string; source: string; url: string | null; symbols: string[]; created_at: string }
export interface StockSnap { price: number; prevClose: number; dayChangePct: number }
export interface OptionSnap { symbol: string; bid: number; ask: number; delta: number | null; iv: number | null }
export interface Clock { isOpen: boolean; nextOpen: Date; nextClose: Date; now: Date }
export interface Order { id: string; symbol: string; side: string; qty: string; status: string; filled_avg_price: string | null; filled_qty?: string; notional?: string | null }
export interface Asset { symbol: string; name: string; tradable: boolean; fractionable: boolean; exchange: string }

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
      assetClass: p.asset_class,
    }));
  }

  async clock(): Promise<Clock> {
    const c = await this.trade<{ is_open: boolean; next_open: string; next_close: string; timestamp: string }>("/v2/clock");
    return { isOpen: c.is_open, nextOpen: new Date(c.next_open), nextClose: new Date(c.next_close), now: new Date(c.timestamp) };
  }

  async bars(symbol: string, timeframe = "5Min", limit = 60, feed = "iex"): Promise<Bar[]> {
    const start = new Date(Date.now() - 5 * 24 * 3600_000).toISOString();
    const q = new URLSearchParams({ timeframe, start, limit: "10000", feed, adjustment: "raw" });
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

  /** Buy a dollar amount (fractional shares, market, day). Alpaca's minimum is $1. */
  submitNotional(symbol: string, notional: number, side: "buy" | "sell"): Promise<Order> {
    return this.trade<Order>("/v2/orders", {
      method: "POST",
      body: JSON.stringify({ symbol, notional: notional.toFixed(2), side, type: "market", time_in_force: "day" }),
    });
  }

  /** Daily bars (split/dividend adjusted, IEX feed) for several stocks, oldest first. */
  async dailyBars(symbols: string[], start: Date): Promise<Record<string, Bar[]>> {
    const out: Record<string, Bar[]> = Object.fromEntries(symbols.map((s) => [s, []]));
    let page: string | undefined;
    do {
      const q = new URLSearchParams({ symbols: symbols.join(","), timeframe: "1Day", start: start.toISOString(), limit: "10000", feed: "iex", adjustment: "all" });
      if (page) q.set("page_token", page);
      const r = await this.call<{ bars: Record<string, Bar[]> | null; next_page_token?: string | null }>(this.cfg.dataUrl, `/v2/stocks/bars?${q}`);
      for (const [sym, bars] of Object.entries(r.bars ?? {})) out[sym] = [...(out[sym] ?? []), ...bars];
      page = r.next_page_token ?? undefined;
    } while (page);
    return out;
  }

  /** Trading days (YYYY-MM-DD) between two dates, from Alpaca's market calendar. */
  async tradingDays(start: string, end: string): Promise<string[]> {
    const days = await this.trade<{ date: string }[]>(`/v2/calendar?start=${start}&end=${end}`);
    return days.map((d) => d.date);
  }

  /**
   * Limit order that may fill outside regular hours (pre-market / after-hours). Alpaca only allows
   * limit + day + extended_hours there; fractional quantities are fine.
   */
  submitLimitExtended(symbol: string, qty: number, side: "buy" | "sell", limitPrice: number): Promise<Order> {
    return this.trade<Order>("/v2/orders", {
      method: "POST",
      body: JSON.stringify({
        symbol, qty: String(qty), side, type: "limit", limit_price: limitPrice.toFixed(2),
        time_in_force: "day", extended_hours: true,
      }),
    });
  }

  asset(symbol: string): Promise<Asset> { return this.trade<Asset>(`/v2/assets/${encodeURIComponent(symbol)}`); }

  /** Buy orders placed since `since` (counts trades taken today, across restarts). */
  async buysSince(since: Date): Promise<number> {
    const q = new URLSearchParams({ status: "all", after: since.toISOString(), limit: "200", direction: "desc" });
    const orders = await this.trade<Order[]>(`/v2/orders?${q}`);
    // A canceled order still counts if part of it filled (EU limit orders are canceled when they don't fill in time).
    const counts = (o: Order) =>
      o.status === "rejected" ? false : o.status === "canceled" || o.status === "expired" ? Number(o.filled_qty) > 0 : true;
    return orders.filter((o) => o.side === "buy" && counts(o)).length;
  }

  /** Profit or loss over roughly the last 7 days. */
  async weekPnl(currentEquity: number): Promise<number> {
    const h = await this.trade<{ equity: (number | null)[] }>("/v2/account/portfolio/history?period=1W&timeframe=1D");
    const first = (h.equity ?? []).find((e) => e != null && e > 0);
    return first ? currentEquity - first : 0;
  }

  /** Newest market news since `since` (Alpaca News API, Benzinga source). */
  async news(since: Date, limit = 50): Promise<NewsItem[]> {
    const q = new URLSearchParams({ start: since.toISOString(), limit: String(limit), sort: "desc", exclude_contentless: "false" });
    const r = await this.call<{ news: NewsItem[] | null }>(this.cfg.dataUrl, `/v1beta1/news?${q}`);
    return r.news ?? [];
  }

  /** Latest price and today's % change for stocks (IEX feed). Unknown symbols are left out. */
  async stockSnapshots(symbols: string[]): Promise<Record<string, StockSnap>> {
    if (symbols.length === 0) return {};
    const q = new URLSearchParams({ symbols: symbols.join(","), feed: "iex" });
    type Raw = { latestTrade?: { p: number }; dailyBar?: { c: number }; prevDailyBar?: { c: number } };
    const r = await this.call<Record<string, Raw | null>>(this.cfg.dataUrl, `/v2/stocks/snapshots?${q}`);
    const out: Record<string, StockSnap> = {};
    for (const [sym, s] of Object.entries(r ?? {})) {
      const price = s?.latestTrade?.p ?? s?.dailyBar?.c;
      const prev = s?.prevDailyBar?.c;
      if (!price || !prev) continue;
      out[sym] = { price, prevClose: prev, dayChangePct: ((price - prev) / prev) * 100 };
    }
    return out;
  }

  /** Option chain snapshots for one underlying (free "indicative" feed). */
  async optionChain(underlying: string, f: { type: "call" | "put"; expGte: string; expLte: string; strikeGte: number; strikeLte: number }): Promise<OptionSnap[]> {
    const q = new URLSearchParams({
      feed: "indicative", type: f.type, limit: "500",
      expiration_date_gte: f.expGte, expiration_date_lte: f.expLte,
      strike_price_gte: f.strikeGte.toFixed(2), strike_price_lte: f.strikeLte.toFixed(2),
    });
    type Raw = { latestQuote?: { ap?: number; bp?: number }; greeks?: { delta?: number }; impliedVolatility?: number };
    const r = await this.call<{ snapshots?: Record<string, Raw> }>(this.cfg.dataUrl, `/v1beta1/options/snapshots/${underlying}?${q}`);
    return Object.entries(r.snapshots ?? {}).map(([symbol, s]) => ({
      symbol,
      bid: s.latestQuote?.bp ?? 0,
      ask: s.latestQuote?.ap ?? 0,
      delta: s.greeks?.delta ?? null,
      iv: s.impliedVolatility ?? null,
    }));
  }

  /** Whole-contract limit order for an option (day only, as Alpaca requires). */
  submitOptionLimit(symbol: string, qty: number, side: "buy" | "sell", limitPrice: number): Promise<Order> {
    return this.trade<Order>("/v2/orders", {
      method: "POST",
      body: JSON.stringify({ symbol, qty: String(Math.floor(qty)), side, type: "limit", limit_price: limitPrice.toFixed(2), time_in_force: "day" }),
    });
  }

  async cancelAllOrders(): Promise<void> { await this.trade("/v2/orders", { method: "DELETE" }); }

  cancelOrder(id: string): Promise<void> { return this.trade(`/v2/orders/${id}`, { method: "DELETE" }); }

  getOrder(id: string): Promise<Order> { return this.trade<Order>(`/v2/orders/${id}`); }

  closePosition(symbol: string): Promise<Order> {
    return this.trade<Order>(`/v2/positions/${encodeURIComponent(symbol.replace("/", ""))}`, { method: "DELETE" });
  }

  async closeAll(): Promise<void> {
    await this.trade("/v2/orders", { method: "DELETE" });
    await this.trade("/v2/positions?cancel_orders=true", { method: "DELETE" });
  }
}
