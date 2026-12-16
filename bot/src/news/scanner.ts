// News scanner: polls Alpaca's news feed, scores each headline, checks whether the stock is
// already moving, texts the strong ones to Telegram, logs all of them in the vault, and hands
// them to any listener (the options bot trades on them).
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Alpaca } from "../alpaca.ts";
import { alertsFor, alertText, priceConfirms, isStockTicker, type NewsAlert } from "./rules.ts";

export interface NewsConfig {
  enabled: boolean;
  pollSec: number;
  minScore: number; // |score| needed to alert on a stock that is not on the watchlist
  minMovePct: number; // stock must already be moving this much the news' way to be "confirmed"
  maxSymbols: number; // articles naming more tickers than this are roundups, skipped
  maxAlertsPerHour: number;
  confirmedOnly: boolean; // only text alerts whose price move confirms the headline
  watchlist: string[];
  dir: string | null; // vault folder for daily news notes
}

const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const cell = (s: string) => s.replace(/\|/g, "/").replace(/\n/g, " ");

export class NewsScanner {
  paused = false;
  private seen = new Set<number>();
  private since = new Date(Date.now() - 15 * 60_000);
  private sentTimes: number[] = [];
  private recent: NewsAlert[] = [];
  private listeners: ((a: NewsAlert) => void | Promise<void>)[] = [];
  private watch: Set<string>;

  constructor(
    private alpaca: Alpaca,
    private cfg: NewsConfig,
    private notify: (msg: string) => Promise<void>,
  ) {
    this.watch = new Set(cfg.watchlist);
    if (cfg.dir) mkdirSync(cfg.dir, { recursive: true });
  }

  onAlert(fn: (a: NewsAlert) => void | Promise<void>) { this.listeners.push(fn); }

  async start() {
    const log = (m: string) => console.log(`${new Date().toLocaleTimeString()}  ${m}`);
    log(`📰 News scanner on: every ${this.cfg.pollSec}s, score ≥ ${this.cfg.minScore}, watchlist ${[...this.watch].join(", ") || "none"}`);
    void (async () => {
      for (;;) {
        try {
          if (!this.paused) await this.poll();
        } catch (e) {
          log(`news error: ${e instanceof Error ? e.message : e}`);
        }
        await new Promise((r) => setTimeout(r, this.cfg.pollSec * 1000));
      }
    })();
  }

  async poll(): Promise<NewsAlert[]> {
    const items = (await this.alpaca.news(this.since)).filter((n) => !this.seen.has(n.id));
    if (items.length === 0) return [];
    for (const n of items) this.seen.add(n.id);
    if (this.seen.size > 5000) this.seen = new Set([...this.seen].slice(-2000));
    const newest = Math.max(...items.map((n) => new Date(n.created_at).getTime()));
    // Step back a minute so late-indexed articles are not missed; `seen` stops repeats.
    this.since = new Date(Math.max(this.since.getTime(), newest - 60_000));

    const tickers = [...new Set(items.flatMap((n) => n.symbols).filter(isStockTicker))];
    const snaps = await this.alpaca.stockSnapshots(tickers.slice(0, 200)).catch(() => ({}));
    const filter = { minScore: this.cfg.minScore, maxSymbols: this.cfg.maxSymbols, watchlist: this.watch };
    const alerts = items.flatMap((n) => alertsFor(n, snaps, filter)).sort((a, b) => a.time.getTime() - b.time.getTime());

    for (const a of alerts) {
      this.recent.push(a);
      this.writeNote(a);
      const confirmed = priceConfirms(a, this.cfg.minMovePct);
      if (this.shouldText(a, confirmed)) await this.notify(`${confirmed ? "✅ moving " : ""}${alertText(a)}`);
      for (const fn of this.listeners) {
        try {
          await fn(a);
        } catch (e) {
          console.error("news listener:", e instanceof Error ? e.message : e);
        }
      }
    }
    this.recent = this.recent.slice(-50);
    return alerts;
  }

  private shouldText(a: NewsAlert, confirmed: boolean): boolean {
    if (this.cfg.confirmedOnly && !confirmed && !a.watched) return false;
    const now = Date.now();
    this.sentTimes = this.sentTimes.filter((t) => now - t < 3600_000);
    if (this.sentTimes.length >= this.cfg.maxAlertsPerHour) return false;
    this.sentTimes.push(now);
    return true;
  }

  /** Appends the alert to that day's news note in the vault. */
  private writeNote(a: NewsAlert) {
    if (!this.cfg.dir) return;
    try {
      const day = localDay(a.time);
      const file = join(this.cfg.dir, `${day} News.md`);
      if (!existsSync(file)) {
        writeFileSync(
          file,
          [
            "---", "type: news-log", `date: ${day}`, "source: bot", "tags: [aitrader, news]", "---",
            `# News ${day}`, "",
            "Headlines the news scanner scored. + is bullish, - is bearish. Part of [[Kenai Map]] · bot: [[AItrader Bot (Node)]]", "",
            "| Time | Symbol | Score | Why | Move today | Headline |",
            "|---|---|---|---|---|---|", "",
          ].join("\n"),
        );
      }
      const move = a.dayChangePct == null ? "" : `${a.dayChangePct >= 0 ? "+" : ""}${a.dayChangePct.toFixed(1)}%`;
      const head = a.url ? `[${cell(a.headline)}](${a.url})` : cell(a.headline);
      appendFileSync(file, `| ${localTime(a.time)} | ${a.watched ? "⭐" : ""}${a.symbol} | ${a.score} | ${cell(a.tags.join(", "))} | ${move} | ${head} |\n`);
    } catch (e) {
      console.error("news note:", e instanceof Error ? e.message : e);
    }
  }

  status(): string {
    if (this.recent.length === 0) return `📰 News scanner ${this.paused ? "paused" : "on"}. No scored headlines yet.`;
    const last = this.recent.slice(-5).reverse().map((a) => `${a.score > 0 ? "📈" : "📉"} ${a.symbol} ${a.score > 0 ? "+" : ""}${a.score} · ${a.headline.slice(0, 80)}`);
    return [`📰 News scanner ${this.paused ? "paused" : "on"}. Last ${last.length}:`, ...last].join("\n");
  }
}
