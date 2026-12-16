// Journal: writes every closed trade into the Obsidian vault.
// - Stock and crypto trades (few per day) each get a note from Templates/Trade Journal Entry.md's fields.
// - Every trade, pump.fun included, is a row in that day's "Bot Journal" note, which also carries
//   summary stats (win rate, P&L, exit reasons, time of day) that Kenai's weekly review can read.
// Raw rows are kept as JSON in D:\obsid\data\journal so the daily note can be rebuilt after a restart.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface TradeRecord {
  bot: "stocks" | "eu" | "crypto" | "options" | "pump" | "swing";
  symbol: string;
  account: "paper" | "live" | "practice";
  strategy: string;
  entryTime: Date | null;
  exitTime: Date;
  entry: number | null; // price (stocks/crypto) or market cap in SOL (pump)
  exit: number | null;
  size: string; // "0.025 sh", "0.01 SOL"
  pnl: number;
  unit: "$" | "SOL";
  riskUsd?: number; // planned loss at the stop, for the R multiple
  stop?: number;
  target?: number;
  entryReason: string;
  exitReason: string;
  link?: string;
  approx?: boolean; // exit price estimated (close-all orders)
}

interface Row extends Omit<TradeRecord, "entryTime" | "exitTime"> {
  entryTime: string | null;
  exitTime: string;
  note?: string;
}

const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const fmt = (n: number | null | undefined, digits = 4) => (n == null || !Number.isFinite(n) ? "" : Number(n.toFixed(digits)).toString());
const money = (n: number, unit: "$" | "SOL") =>
  unit === "$" ? `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}` : `${n < 0 ? "-" : ""}${Math.abs(n).toFixed(4)} SOL`;
const safe = (s: string) => s.replace(/[\\/:*?"<>|#^[\]]/g, "-").slice(0, 40);

export function rMultiple(pnl: number, riskUsd?: number): number | null {
  return riskUsd && riskUsd > 0 ? pnl / riskUsd : null;
}

type TradeListener = (t: TradeRecord) => void;

export class Journal {
  private static listeners: TradeListener[] = [];

  /** Called for every closed trade on every bot, even when vault journaling is off (feeds the Live tab). */
  static onRecord(fn: TradeListener) {
    Journal.listeners.push(fn);
  }

  constructor(
    private vaultDir: string | null, // e.g. D:\obsid\Kenai Vault\AIBotTrader\Journal; null = don't write files
    private dataDir: string | null, // e.g. D:\obsid\data\journal
  ) {
    if (vaultDir) mkdirSync(join(vaultDir, "Trades"), { recursive: true });
    if (dataDir) mkdirSync(dataDir, { recursive: true });
  }

  /** A journal that writes nothing to disk but still tells listeners about closed trades. */
  static feedOnly(): Journal {
    return new Journal(null, null);
  }

  /** Default locations when the vault exists on this PC; null when journaling is off or there is no vault. */
  static fromEnv(): Journal | null {
    if ((process.env.JOURNAL || "").toLowerCase() === "off") return null;
    const vault = process.env.JOURNAL_DIR ?? "D:\\obsid\\Kenai Vault\\AIBotTrader\\Journal";
    const data = process.env.JOURNAL_DATA_DIR ?? "D:\\obsid\\data\\journal";
    if (!process.env.JOURNAL_DIR && !existsSync("D:\\obsid\\Kenai Vault")) return null;
    return new Journal(vault, data);
  }

  record(t: TradeRecord): void {
    for (const fn of Journal.listeners) {
      try {
        fn(t);
      } catch (e) {
        console.error("journal listener:", e instanceof Error ? e.message : e);
      }
    }
    if (!this.vaultDir || !this.dataDir) return;
    try {
      const day = localDay(t.exitTime);
      const row: Row = { ...t, entryTime: t.entryTime?.toISOString() ?? null, exitTime: t.exitTime.toISOString() };
      if (t.bot !== "pump") row.note = this.writeTradeNote(t);
      const rows = [...this.load(day), row];
      writeFileSync(this.dataFile(day), JSON.stringify(rows, null, 1));
      writeFileSync(join(this.vaultDir, `${day} Bot Journal.md`), dailyNote(day, rows));
    } catch (e) {
      console.error("journal:", e instanceof Error ? e.message : e); // never let journaling stop trading
    }
  }

  private dataFile(day: string) {
    return join(this.dataDir!, `${day}.json`);
  }

  private load(day: string): Row[] {
    const f = this.dataFile(day);
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as Row[]) : [];
  }

  private writeTradeNote(t: TradeRecord): string {
    const name = `${localDay(t.exitTime)} ${localTime(t.exitTime).replace(/:/g, "")} ${safe(t.symbol)}`;
    const r = rMultiple(t.pnl, t.riskUsd);
    const held = t.entryTime ? Math.round((t.exitTime.getTime() - t.entryTime.getTime()) / 60_000) : null;
    const body = `---
type: trade
date: ${localDay(t.exitTime)}
ticker: ${t.symbol}
direction: long
strategy: "${t.strategy}"
account: ${t.account}
entry: ${fmt(t.entry)}
stop: ${fmt(t.stop)}
exit: ${fmt(t.exit)}
size: "${t.size}"
pnl: ${fmt(t.pnl, 2)}
r_multiple: ${fmt(r, 2)}
followed_plan: yes
mistake: none
source: bot
---

# ${t.symbol} ${t.pnl >= 0 ? "win" : "loss"} ${money(t.pnl, t.unit)}

Logged automatically by the bot. Daily summary: [[${localDay(t.exitTime)} Bot Journal]] · Rules: [[Risk Rules]]

## Why I took it
${t.entryReason}

## Plan
- Entry: ${fmt(t.entry) || "missing"}
- Stop: ${fmt(t.stop) || "missing"}
- Target: ${fmt(t.target) || "missing"}
- Risk in $: ${t.riskUsd != null ? t.riskUsd.toFixed(2) : "missing"}

## What happened
- In: ${t.entryTime ? `${localDay(t.entryTime)} ${localTime(t.entryTime)}` : "missing (bot restarted while holding)"}
- Out: ${localDay(t.exitTime)} ${localTime(t.exitTime)}${held != null ? ` (${held} min)` : ""}
- Exit: ${t.exitReason}${t.approx ? " (exit price estimated: closed with a sell-everything order)" : ""}
- Size: ${t.size}

## Result
- P&L: ${money(t.pnl, t.unit)}
- R multiple: ${r != null ? r.toFixed(2) : "missing"}

## Review
- Did I follow my rules? The bot follows them in code; check the day against [[Risk Rules]].
- What would I do differently?
- Would I take this exact trade again?
`;
    writeFileSync(join(this.vaultDir!, "Trades", `${name}.md`), body);
    return name;
  }
}

/** Builds the day's journal note from all of its trades. Exported for tests. */
export function dailyNote(day: string, rows: Row[]): string {
  const bots = ["stocks", "eu", "crypto", "options", "swing", "pump"] as const;
  const lines: string[] = [
    "---",
    "type: bot-journal",
    `date: ${day}`,
    `trades: ${rows.length}`,
    "---",
    "",
    `# Bot journal: ${day}`,
    "",
    "Written by the bot as trades close. Part of [[Kenai Map]] · checked against [[Risk Rules]] · bot: [[AItrader Bot (Node)]]",
    "",
    "## Summary",
    "| Bot | Trades | Wins | Win rate | Net P&L | Avg | Best | Worst |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const b of bots) {
    const rs = rows.filter((r) => r.bot === b);
    if (!rs.length) continue;
    const unit = rs[0].unit;
    const pnls = rs.map((r) => r.pnl);
    const wins = pnls.filter((p) => p > 0).length;
    const net = pnls.reduce((a, p) => a + p, 0);
    lines.push(
      `| ${b} | ${rs.length} | ${wins} | ${Math.round((wins / rs.length) * 100)}% | ${money(net, unit)} | ${money(net / rs.length, unit)} | ${money(Math.max(...pnls), unit)} | ${money(Math.min(...pnls), unit)} |`,
    );
  }

  lines.push("", "## Exit reasons", "| Bot | Reason | Trades | Net P&L |", "| --- | --- | --- | --- |");
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const key = `${r.bot}|${r.exitReason.replace(/\s*\(.*\)$/, "")}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  for (const [key, rs] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    const [bot, reason] = key.split("|");
    lines.push(`| ${bot} | ${reason} | ${rs.length} | ${money(rs.reduce((a, r) => a + r.pnl, 0), rs[0].unit)} |`);
  }

  lines.push("", "## By hour (exit time)", "| Hour | Trades | Wins | Net |", "| --- | --- | --- | --- |");
  const hours = new Map<number, Row[]>();
  for (const r of rows) {
    const h = new Date(r.exitTime).getHours();
    hours.set(h, [...(hours.get(h) ?? []), r]);
  }
  for (const [h, rs] of [...hours].sort((a, b) => a[0] - b[0])) {
    const nets = new Map<string, number>();
    for (const r of rs) nets.set(r.unit, (nets.get(r.unit) ?? 0) + r.pnl);
    const net = [...nets].map(([u, n]) => money(n, u as "$" | "SOL")).join(" + ");
    lines.push(`| ${pad(h)}:00 | ${rs.length} | ${rs.filter((r) => r.pnl > 0).length} | ${net} |`);
  }

  lines.push("", "## Trades", "| Out | Bot | Symbol | Held | P&L | Exit reason | Account |", "| --- | --- | --- | --- | --- | --- | --- |");
  for (const r of rows) {
    const out = new Date(r.exitTime);
    const held = r.entryTime ? `${Math.round((out.getTime() - new Date(r.entryTime).getTime()) / 1000)}s` : "?";
    const sym = r.note ? `[[${r.note}\\|${r.symbol}]]` : r.link ? `[${r.symbol}](${r.link})` : r.symbol;
    lines.push(`| ${localTime(out)} | ${r.bot} | ${sym} | ${held} | ${money(r.pnl, r.unit)} | ${r.exitReason.replace(/\|/g, "/")} | ${r.account} |`);
  }

  lines.push("", "## Notes", "_The bot rebuilds this note on every trade, so write your own thoughts in that day's Daily Premarket Plan note._", "");
  return lines.join("\n");
}
