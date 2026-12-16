// Finds the busiest pump.fun coins right now using GeckoTerminal's free public API.
// The free API allows only a handful of calls a minute per IP, so the scanner makes ONE call per
// scan, rotating through its sources, and backs off when GeckoTerminal answers 429 (rate limited).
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

export class RateLimited extends Error {}

async function gt(path: string): Promise<GtPool[]> {
  const res = await fetch(GT + path, { headers: { Accept: "application/json;version=20230302" } });
  if (res.status === 429) throw new RateLimited("GeckoTerminal rate limit");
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

export class Scanner {
  private turn = 0;
  private backoffUntil = 0;
  private backoffMs = 60_000;
  constructor(private dexes: string[]) {}

  /** Sources, in rotation: each dex's busiest pools, then Solana's 5-minute trending list. */
  private sources(): string[] {
    return [...this.dexes.map((d) => `/dexes/${d}/pools?sort=h24_tx_count_desc&page=1`), "/trending_pools?duration=5m&include=dex"];
  }

  /** One API call. Returns null while backing off after a rate limit. */
  async scan(): Promise<{ coins: HotCoin[]; source: string } | null> {
    if (Date.now() < this.backoffUntil) return null;
    const list = this.sources();
    const source = list[this.turn++ % list.length];
    try {
      const pools = await gt(source);
      this.backoffMs = 60_000;
      const coins = pools.map((p) => toHotCoin(p)).filter((c): c is HotCoin => c !== null && this.dexes.includes(c.dex));
      return { coins, source };
    } catch (e) {
      if (e instanceof RateLimited) {
        this.backoffUntil = Date.now() + this.backoffMs;
        console.log(`pump scan: rate limited, pausing scans for ${this.backoffMs / 1000}s`);
        this.backoffMs = Math.min(this.backoffMs * 2, 10 * 60_000);
        return null;
      }
      throw e;
    }
  }
}
