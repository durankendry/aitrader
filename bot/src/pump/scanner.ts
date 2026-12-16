// Finds the busiest pump.fun coins right now using GeckoTerminal's free public API
// (about 30 requests a minute allowed; we use a few).
import type { HotCoin } from "./rules.ts";

const GT = "https://api.geckoterminal.com/api/v2/networks/solana";
const SOL_MINT = "So11111111111111111111111111111111111111112";

interface GtPool {
  attributes: {
    name: string;
    market_cap_usd: string | null;
    fdv_usd: string | null;
    pool_created_at: string | null;
    price_change_percentage?: { m5?: string };
    transactions?: { m5?: { buys?: number; sells?: number; buyers?: number } };
  };
  relationships?: {
    base_token?: { data?: { id?: string } };
    dex?: { data?: { id?: string } };
  };
}

async function gt(path: string): Promise<GtPool[]> {
  const res = await fetch(GT + path, { headers: { Accept: "application/json;version=20230302" } });
  if (!res.ok) throw new Error(`GeckoTerminal ${path}: HTTP ${res.status}`);
  return ((await res.json()) as { data?: GtPool[] }).data ?? [];
}

export function toHotCoin(p: GtPool, now = Date.now()): HotCoin | null {
  const mint = p.relationships?.base_token?.data?.id?.replace(/^solana_/, "");
  if (!mint || mint === SOL_MINT) return null;
  const a = p.attributes;
  const tx = a.transactions?.m5 ?? {};
  return {
    mint,
    name: a.name,
    dex: p.relationships?.dex?.data?.id ?? "",
    buys5m: tx.buys ?? 0,
    sells5m: tx.sells ?? 0,
    buyers5m: tx.buyers ?? 0,
    change5mPct: Number(a.price_change_percentage?.m5 ?? 0),
    mcapUsd: Number(a.market_cap_usd ?? a.fdv_usd ?? 0),
    ageMin: a.pool_created_at ? (now - Date.parse(a.pool_created_at)) / 60_000 : 0,
  };
}

/** Busiest pools on the given pump.fun dexes plus Solana's 5-minute trending list, filtered to those dexes. */
export async function scanHotCoins(dexes: string[]): Promise<HotCoin[]> {
  const calls = dexes.map((d) => gt(`/dexes/${d}/pools?sort=h24_tx_count_desc&page=1`).catch(() => []));
  calls.push(
    gt("/trending_pools?duration=5m&include=dex")
      .catch(() => gt("/trending_pools?include=dex"))
      .catch(() => []),
  );
  const pools = (await Promise.all(calls)).flat();
  return pools
    .map((p) => toHotCoin(p))
    .filter((c): c is HotCoin => c !== null && dexes.includes(c.dex));
}
