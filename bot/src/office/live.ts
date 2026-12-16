// Live feed for the dashboard's Live tab: every few seconds it reads each money account
// (the main Alpaca account, the options and swing paper accounts, the pump.fun wallet) and
// streams balances and open positions through the office stream. Read-only: it never trades.
// New positions it spots between two reads go out as "open" trades; closes come from the journal.
import type { Alpaca, Position } from "../alpaca.ts";
import type { TradeRecord } from "../journal.ts";
import { dayPnl } from "../risk.ts";
import type { BotId, LiveAccount, LivePosition, LiveTrade } from "./types.ts";

export type AccountRead = Omit<LiveAccount, "updated" | "error">;

export interface LiveSource {
  id: LiveAccount["id"];
  label: string;
  read(): Promise<AccountRead>;
  /** Sources that report their own opens (pump) skip the position diff. */
  reportsOpens?: boolean;
}

export interface LiveSink {
  trade(t: LiveTrade): void;
  accounts(a: LiveAccount[]): void;
}

const key = (p: LivePosition) => `${p.bot}|${p.symbol}`;

/** Positions in `next` that were not in `prev`. */
export function newPositions(prev: Map<string, LivePosition>, next: LivePosition[]): LivePosition[] {
  return next.filter((p) => !prev.has(key(p)));
}

/** A journal row (closed trade) as a Live tab trade. */
export function closeFromRecord(r: TradeRecord): LiveTrade {
  return {
    bot: r.bot,
    action: "close",
    symbol: r.symbol,
    size: r.size,
    price: r.exit,
    pnl: r.pnl,
    unit: r.unit,
    account: r.account,
    reason: r.exitReason,
    link: r.link,
  };
}

/** One Alpaca position as a Live position; options P&L per contract is already in unrealizedPl. */
export function alpacaPosition(p: Position, bot: BotId): LivePosition {
  const unit = p.assetClass === "crypto" ? "coins" : p.assetClass === "us_option" ? "contracts" : "sh";
  return { bot, symbol: p.symbol, size: `${p.qty} ${unit}`, entry: p.avgEntry, price: p.price, pnl: p.unrealizedPl, unit: "$" };
}

/** Reads an Alpaca account. `botFor` says which bot a position belongs to (one account can hold several bots). */
export function alpacaSource(
  id: LiveAccount["id"],
  label: string,
  alpaca: Alpaca,
  mode: "paper" | "live",
  botFor: (p: Position) => BotId,
): LiveSource {
  return {
    id,
    label,
    async read() {
      const [acct, positions] = await Promise.all([alpaca.account(), alpaca.positions()]);
      return {
        id,
        label,
        kind: "alpaca",
        mode,
        unit: "$",
        equity: acct.equity,
        dayPnl: dayPnl(acct),
        cash: acct.buyingPower,
        positions: positions.map((p) => alpacaPosition(p, botFor(p))),
      };
    },
  };
}

export class LiveFeed {
  private seen = new Map<string, Map<string, LivePosition>>(); // source id -> positions last read
  private last = new Map<string, LiveAccount>(); // last good read per source, kept when a read fails
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private sink: LiveSink,
    private sources: LiveSource[] = [],
  ) {}

  add(source: LiveSource) {
    this.sources.push(source);
  }

  /** Reads every account once and streams the result. Exported for tests. */
  async poll(now = new Date()): Promise<LiveAccount[]> {
    const out: LiveAccount[] = [];
    for (const s of this.sources) {
      try {
        const a: LiveAccount = { ...(await s.read()), updated: now.toISOString() };
        const prev = this.seen.get(s.id);
        if (prev && !s.reportsOpens) {
          for (const p of newPositions(prev, a.positions)) {
            this.sink.trade({
              bot: p.bot,
              action: "open",
              symbol: p.symbol,
              size: p.size,
              price: p.entry,
              pnl: null,
              unit: p.unit,
              account: a.mode,
              reason: "new position",
            });
          }
        }
        this.seen.set(s.id, new Map(a.positions.map((p) => [key(p), p])));
        this.last.set(s.id, a);
        out.push(a);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const old = this.last.get(s.id);
        out.push(
          old
            ? { ...old, error: msg }
            : { id: s.id, label: s.label, kind: s.id === "pump" ? "solana" : "alpaca", mode: "paper", unit: s.id === "pump" ? "SOL" : "$", equity: null, dayPnl: null, cash: null, positions: [], error: msg, updated: now.toISOString() },
        );
      }
    }
    this.sink.accounts(out);
    return out;
  }

  start(everySec: number) {
    if (this.timer || this.sources.length === 0) return;
    const run = () => void this.poll().catch((e) => console.log(`live feed: ${e instanceof Error ? e.message : e}`));
    run();
    this.timer = setInterval(run, everySec * 1000);
    this.timer.unref();
  }
}
