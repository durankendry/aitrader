// News scoring: plain keyword rules, no AI. A headline gets points for words that usually
// move a stock. Positive = bullish, negative = bearish. Bigger |score| = more likely to move.
import type { NewsItem, StockSnap } from "../alpaca.ts";

interface Rule { re: RegExp; pts: number; tag: string }

const RULES: Rule[] = [
  // Bullish
  { re: /\b(beats?|tops?|surpass(es)?|exceeds?)\b.*\b(estimates?|expectations|consensus|views?)\b/i, pts: 3, tag: "earnings beat" },
  { re: /\braises?\b.*\b(guidance|outlook|forecast|dividend)\b/i, pts: 3, tag: "raised guidance" },
  { re: /\bupgrade[sd]?\b/i, pts: 2, tag: "upgrade" },
  { re: /\b(fda|ema)\b.*\b(approv|clear)/i, pts: 4, tag: "FDA approval" },
  { re: /\b(to acquire|to be acquired|acquisition of|buyout|takeover|merger agreement|agrees to buy)\b/i, pts: 4, tag: "M&A" },
  { re: /\b(buybacks?|repurchases?)\b/i, pts: 2, tag: "buyback" },
  { re: /\brecord (revenue|sales|profit|quarter)\b/i, pts: 2, tag: "record results" },
  { re: /\b(wins?|awarded|secures?|lands?)\b.*\b(contract|deal|order)\b/i, pts: 2, tag: "new contract" },
  { re: /\b(partnership|partners with|collaboration)\b/i, pts: 1, tag: "partnership" },
  { re: /\b(price target)\b.*\b(raise[sd]?|boost(s|ed)?|lift(s|ed)?)\b|\b(raise[sd]?|boost(s|ed)?)\b.*\bprice target\b/i, pts: 1, tag: "target raised" },
  { re: /\b(soars?|surges?|jumps?|rall(y|ies)|spikes?|skyrockets?)\b/i, pts: 2, tag: "big move up" },
  // Bearish
  { re: /\b(miss(es|ed)?|falls? short)\b.*\b(estimates?|expectations|consensus|views?)\b/i, pts: -3, tag: "earnings miss" },
  { re: /\b(cuts?|lowers?|slashes?|withdraws?)\b.*\b(guidance|outlook|forecast|dividend)\b/i, pts: -3, tag: "cut guidance" },
  { re: /\bdowngrade[sd]?\b/i, pts: -2, tag: "downgrade" },
  { re: /\b(fda)\b.*\b(reject\w*|declin\w*|complete response|crl)\b/i, pts: -4, tag: "FDA rejection" },
  { re: /\b(sec|doj|ftc)\b.*\b(probes?|investigat\w*|charges?|sues?)\b|\bsubpoena\b/i, pts: -3, tag: "investigation" },
  { re: /\b(lawsuits?|class action|sued)\b/i, pts: -1, tag: "lawsuit" },
  { re: /\b(recalls?|recalled)\b/i, pts: -2, tag: "recall" },
  { re: /\b(bankruptcy|chapter 11|going concern|defaults?|defaulted)\b/i, pts: -4, tag: "bankruptcy risk" },
  { re: /\b(public offering|stock offering|share offering|dilut)/i, pts: -2, tag: "offering/dilution" },
  { re: /\b(delist\w*|halted|halts trading)\b/i, pts: -3, tag: "delisting/halt" },
  { re: /\b(layoffs?|job cuts)\b/i, pts: -1, tag: "layoffs" },
  { re: /\b(plunges?|tumbles?|sinks?|crash(es)?|plummets?|slumps?)\b/i, pts: -2, tag: "big move down" },
];

export interface Scored { score: number; tags: string[] }

export function scoreNews(headline: string, summary = ""): Scored {
  const text = `${headline} ${summary}`;
  let score = 0;
  const tags: string[] = [];
  for (const r of RULES) {
    if (r.re.test(text)) {
      score += r.pts;
      tags.push(r.tag);
    }
  }
  return { score, tags };
}

export interface NewsAlert {
  id: number;
  time: Date;
  symbol: string;
  headline: string;
  source: string;
  url: string | null;
  score: number;
  tags: string[];
  price: number | null;
  dayChangePct: number | null;
  watched: boolean;
}

export interface NewsFilter { minScore: number; maxSymbols: number; watchlist: Set<string> }

/** Ticker that news alerts can use: plain US stock symbols (skips crypto like BTCUSD and share classes). */
export const isStockTicker = (s: string) => /^[A-Z]{1,5}$/.test(s);

/**
 * Turn one article into alerts (one per stock it names). An article that names many tickers is a
 * roundup, not news about one company, so it is skipped unless a watched symbol is in it.
 */
export function alertsFor(n: NewsItem, snaps: Record<string, StockSnap>, f: NewsFilter): NewsAlert[] {
  const syms = n.symbols.filter(isStockTicker);
  if (syms.length === 0) return [];
  const { score, tags } = scoreNews(n.headline, n.summary);
  const out: NewsAlert[] = [];
  for (const symbol of syms) {
    const watched = f.watchlist.has(symbol);
    if (syms.length > f.maxSymbols && !watched) continue;
    if (Math.abs(score) < f.minScore && !(watched && score !== 0)) continue;
    const s = snaps[symbol];
    out.push({
      id: n.id, time: new Date(n.created_at), symbol, headline: n.headline, source: n.source, url: n.url,
      score, tags, price: s?.price ?? null, dayChangePct: s?.dayChangePct ?? null, watched,
    });
  }
  return out;
}

/** True when the stock is already moving the way the news points (confirms the headline matters). */
export function priceConfirms(a: NewsAlert, minMovePct: number): boolean {
  if (a.dayChangePct == null) return false;
  return a.score > 0 ? a.dayChangePct >= minMovePct : a.dayChangePct <= -minMovePct;
}

export function alertText(a: NewsAlert): string {
  const arrow = a.score > 0 ? "📈" : "📉";
  const move = a.dayChangePct == null ? "" : ` · ${a.dayChangePct >= 0 ? "+" : ""}${a.dayChangePct.toFixed(1)}% today @ $${a.price?.toFixed(2)}`;
  const star = a.watched ? "⭐ " : "";
  return `${arrow} ${star}${a.symbol} (score ${a.score > 0 ? "+" : ""}${a.score}: ${a.tags.join(", ")})${move}\n${a.headline}${a.url ? `\n${a.url}` : ""}`;
}
