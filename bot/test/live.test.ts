import assert from "node:assert/strict";
import { test } from "node:test";
import { Journal, type TradeRecord } from "../src/journal.ts";
import { LiveFeed, closeFromRecord, newPositions, type AccountRead } from "../src/office/live.ts";
import { Office, officeConfigFromEnv } from "../src/office/office.ts";
import type { LiveAccount, LivePosition, LiveTrade } from "../src/office/types.ts";

const pos = (symbol: string): LivePosition => ({ bot: "stocks", symbol, size: "1 sh", entry: 10, price: 11, pnl: 1, unit: "$" });
const acct = (positions: LivePosition[]): AccountRead => ({
  id: "main", label: "Alpaca paper", kind: "alpaca", mode: "paper", unit: "$", equity: 20, dayPnl: 0.1, cash: 5, positions,
});

function sink() {
  const trades: LiveTrade[] = [];
  const accounts: LiveAccount[][] = [];
  return { trades, accounts, trade: (t: LiveTrade) => trades.push(t), accounts_: accounts, accountsFn: (a: LiveAccount[]) => accounts.push(a) };
}

test("newPositions finds only positions that were not there before", () => {
  const prev = new Map([["stocks|SPY", pos("SPY")]]);
  assert.deepEqual(newPositions(prev, [pos("SPY"), pos("QQQ")]).map((p) => p.symbol), ["QQQ"]);
});

test("LiveFeed: first read seeds silently, a new position later is an open trade", async () => {
  const s = sink();
  let positions = [pos("SPY")];
  const feed = new LiveFeed({ trade: s.trade, accounts: s.accountsFn }, [{ id: "main", label: "x", read: async () => acct(positions) }]);
  await feed.poll();
  assert.equal(s.trades.length, 0);
  positions = [pos("SPY"), pos("QQQ")];
  const out = await feed.poll();
  assert.equal(s.trades.length, 1);
  assert.equal(s.trades[0].action, "open");
  assert.equal(s.trades[0].symbol, "QQQ");
  assert.equal(out[0].positions.length, 2);
  assert.equal(s.accounts_.length, 2);
});

test("LiveFeed: a failed read keeps the last numbers and shows the error", async () => {
  const s = sink();
  let fail = false;
  const feed = new LiveFeed({ trade: s.trade, accounts: s.accountsFn }, [
    { id: "main", label: "x", read: async () => { if (fail) throw new Error("HTTP 500"); return acct([]); } },
  ]);
  await feed.poll();
  fail = true;
  const [a] = await feed.poll();
  assert.equal(a.equity, 20);
  assert.equal(a.error, "HTTP 500");
});

test("sources that report their own opens are not diffed", async () => {
  const s = sink();
  let positions: LivePosition[] = [];
  const feed = new LiveFeed({ trade: s.trade, accounts: s.accountsFn }, [{ id: "pump", label: "x", reportsOpens: true, read: async () => acct(positions) }]);
  await feed.poll();
  positions = [pos("COIN")];
  await feed.poll();
  assert.equal(s.trades.length, 0);
});

test("journal listeners hear closed trades even with file writing off", () => {
  const heard: LiveTrade[] = [];
  Journal.onRecord((r) => heard.push(closeFromRecord(r)));
  const r: TradeRecord = {
    bot: "pump", symbol: "DOGE2", account: "practice", strategy: "x", entryTime: null, exitTime: new Date(),
    entry: 30, exit: 36, size: "0.01 SOL", pnl: 0.002, unit: "SOL", entryReason: "hot", exitReason: "trailing stop",
  };
  Journal.feedOnly().record(r);
  assert.equal(heard.at(-1)?.action, "close");
  assert.equal(heard.at(-1)?.pnl, 0.002);
  assert.equal(heard.at(-1)?.reason, "trailing stop");
});

test("office keeps trades in history but not account refreshes", async () => {
  process.env.OFFICE_DIR = "off";
  const office = new Office(officeConfigFromEnv(), "paper");
  office.trade({ bot: "stocks", action: "open", symbol: "SPY", size: "1 sh", price: 1, pnl: null, unit: "$", account: "paper", reason: "x" });
  office.accounts([{ ...acct([]), updated: new Date().toISOString() }]);
  const hist = (office as unknown as { history: { type: string }[] }).history;
  assert.deepEqual(hist.map((e) => e.type), ["trade"]);
  assert.equal((office as unknown as { latestAccounts: unknown[] }).latestAccounts.length, 1);
});
