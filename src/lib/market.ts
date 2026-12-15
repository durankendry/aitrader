// Market data from CoinGecko's public API (no key, CORS-enabled).
// Free tier allows roughly 30 requests a minute, so the dashboard refreshes once a minute.
const API = "https://api.coingecko.com/api/v3";

export const WATCHLIST = ["solana", "bitcoin", "ethereum", "jupiter-exchange-solana", "bonk", "jito-governance-token"];

export interface Market {
  id: string;
  symbol: string;
  name: string;
  image: string;
  price: number;
  change24h: number | null;
  high24h: number | null;
  low24h: number | null;
  volume24h: number | null;
  marketCap: number | null;
  sparkline: number[];
}

interface RawMarket {
  id: string;
  symbol: string;
  name: string;
  image: string;
  current_price: number;
  price_change_percentage_24h: number | null;
  high_24h: number | null;
  low_24h: number | null;
  total_volume: number | null;
  market_cap: number | null;
  sparkline_in_7d?: { price: number[] };
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${API}${path}`);
  if (res.status === 429) throw new Error("Price feed is rate-limited. Retrying next minute.");
  if (!res.ok) throw new Error(`Price feed failed: HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

export async function getMarkets(ids: string[] = WATCHLIST): Promise<Market[]> {
  const raw = await get<RawMarket[]>(
    `/coins/markets?vs_currency=usd&ids=${ids.join(",")}&sparkline=true&price_change_percentage=24h`,
  );
  const byId = new Map(raw.map((m) => [m.id, m]));
  return ids
    .map((id) => byId.get(id))
    .filter((m): m is RawMarket => !!m)
    .map((m) => ({
      id: m.id,
      symbol: m.symbol.toUpperCase(),
      name: m.name,
      image: m.image,
      price: m.current_price,
      change24h: m.price_change_percentage_24h,
      high24h: m.high_24h,
      low24h: m.low_24h,
      volume24h: m.total_volume,
      marketCap: m.market_cap,
      sparkline: m.sparkline_in_7d?.price ?? [],
    }));
}

export type Range = "1" | "7" | "30" | "90";

export async function getChart(id: string, days: Range): Promise<[number, number][]> {
  const raw = await get<{ prices: [number, number][] }>(`/coins/${id}/market_chart?vs_currency=usd&days=${days}`);
  return raw.prices;
}

export function formatUsd(n: number | null | undefined): string {
  if (n == null) return "—";
  const digits = n >= 1 ? 2 : n >= 0.01 ? 4 : 8;
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: digits });
}

export function formatCompact(n: number | null | undefined): string {
  if (n == null) return "—";
  return "$" + n.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 2 });
}

export function formatPct(n: number | null | undefined): string {
  if (n == null) return "—";
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}
