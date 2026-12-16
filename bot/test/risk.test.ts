import assert from "node:assert/strict";
import { test } from "node:test";
import { blockReason, exitReason, positionBudget, qtyFor } from "../src/risk.ts";
import type { Account, Position } from "../src/alpaca.ts";

const limits = { riskPerTradeUsd: 0.2, maxTradesPerDay: 3, weeklyLossLimitUsd: 1.2, maxPositionUsd: 15, maxOpenPositions: 2, dailyLossLimitUsd: 0.6, stopLossPct: 1, takeProfitPct: 2 };
const acct = (equity = 100_000, last = 100_000): Account => ({
  equity,
  lastEquity: last,
  buyingPower: 50_000,
  tradingBlocked: false,
});
const pos = (avgEntry: number, price: number): Position => ({
  symbol: "X",
  qty: 1,
  avgEntry,
  price,
  unrealizedPl: price - avgEntry,
});
const ok = { halted: false };

test("allows trading mid-session within limits", () => {
  assert.equal(blockReason(ok, acct(), 0, limits, 120, 60), null);
});

test("blocks when halted, after daily loss, at max positions, or near open/close", () => {
  assert.match(blockReason({ halted: true }, acct(), 0, limits, 120, 60)!, /halted/);
  assert.match(blockReason(ok, acct(99_999.3), 0, limits, 120, 60)!, /daily loss/);
  assert.match(blockReason(ok, acct(), 0, limits, 120, 60, 3)!, /trades for today/);
  assert.match(blockReason(ok, acct(), 0, limits, 120, 60, 0, -1.25)!, /weekly loss/);
  assert.match(blockReason(ok, acct(), 2, limits, 120, 60)!, /max open/);
  assert.match(blockReason(ok, acct(), 0, limits, 120, 5)!, /first 15/);
  assert.match(blockReason(ok, acct(), 0, limits, 20, 300)!, /last 30/);
});

test("sizes positions from risk per trade, the order cap and buying power", () => {
  assert.equal(positionBudget(limits, 50_000), 15); // $0.20 / 1% = $20, capped at $15
  assert.equal(positionBudget({ ...limits, stopLossPct: 2 }, 50_000), 10); // $0.20 / 2% = $10
  assert.equal(qtyFor(600, limits, 50_000), 0.025);
  assert.equal(qtyFor(600, limits, 0.5), 0); // under the $1 minimum
  assert.equal(qtyFor(0, limits, 50_000), 0);
});

test("stop-loss and take-profit", () => {
  assert.match(exitReason(pos(100, 98.9), limits)!, /stop-loss/);
  assert.match(exitReason(pos(100, 102.5), limits)!, /take-profit/);
  assert.equal(exitReason(pos(100, 100.5), limits), null);
});

test("crypto sizing is fractional and symbols normalize", async () => {
  const { normSymbol } = await import("../src/risk.ts");
  assert.equal(qtyFor(100_000, limits, 50_000, 6), 0.00015);
  assert.equal(normSymbol("BTC/USD"), "BTCUSD");
});
