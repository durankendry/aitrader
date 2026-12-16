import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Journal, rMultiple } from "../src/journal.ts";

test("writes a trade note and a daily summary", () => {
  const dir = mkdtempSync(join(tmpdir(), "journal-"));
  const j = new Journal(join(dir, "vault"), join(dir, "data"));
  const exit = new Date(2026, 11, 16, 10, 30, 0);
  j.record({
    bot: "stocks", symbol: "SPY", account: "paper", strategy: "EMA 9/21 crossover (test)",
    entryTime: new Date(2026, 11, 16, 10, 0, 0), exitTime: exit, entry: 600, exit: 612, size: "0.025 sh",
    pnl: 0.3, unit: "$", riskUsd: 0.15, stop: 594, target: 612, entryReason: "EMA cross", exitReason: "take-profit (+2.00%)",
  });
  j.record({
    bot: "pump", symbol: "DOGE2", account: "practice", strategy: "pump.fun momentum",
    entryTime: new Date(2026, 11, 16, 10, 31, 0), exitTime: new Date(2026, 11, 16, 10, 32, 30), entry: 100, exit: 85,
    size: "0.0100 SOL", pnl: -0.0017, unit: "SOL", entryReason: "hot", exitReason: "dump detected (-15% in one trade)",
    link: "https://pump.fun/coin/abc",
  });

  const trades = readdirSync(join(dir, "vault", "Trades"));
  assert.equal(trades.length, 1, "only the stock trade gets its own note");
  const note = readFileSync(join(dir, "vault", "Trades", trades[0]), "utf8");
  assert.match(note, /^---\ntype: trade\ndate: 2026-12-16\nticker: SPY/);
  assert.match(note, /r_multiple: 2\n/);
  assert.match(note, /\[\[2026-12-16 Bot Journal\]\]/);

  const daily = readFileSync(join(dir, "vault", "2026-12-16 Bot Journal.md"), "utf8");
  assert.match(daily, /trades: 2/);
  assert.match(daily, /\| stocks \| 1 \| 1 \| 100% \| \$0\.30 /);
  assert.match(daily, /\| pump \| 1 \| 0 \| 0% \| -0\.0017 SOL /);
  assert.match(daily, /\| pump \| dump detected \| 1 \|/);
  assert.match(daily, /\[DOGE2\]\(https:\/\/pump\.fun\/coin\/abc\)/);
  assert.match(daily, /\[\[Kenai Map\]\]/);
});

test("R multiple needs a planned risk", () => {
  assert.equal(rMultiple(0.3, 0.15), 2);
  assert.equal(rMultiple(0.3), null);
});
