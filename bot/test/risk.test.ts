import assert from "node:assert/strict";
import { test } from "node:test";
import { blockReason, exitReason, sharesFor } from "../src/risk.ts";
import type { Account, Position } from "../src/alpaca.ts";

const limits = { maxPositionUsd: 1000, maxOpenPositions: 2, dailyLossLimitUsd: 200, stopLossPct: 1, takeProfitPct: 2 };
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
  assert.match(blockReason(ok, acct(99_800), 0, limits, 120, 60)!, /daily loss/);
  assert.match(blockReason(ok, acct(), 2, limits, 120, 60)!, /max open/);
  assert.match(blockReason(ok, acct(), 0, limits, 120, 5)!, /first 15/);
  assert.match(blockReason(ok, acct(), 0, limits, 20, 300)!, /last 30/);
});

test("sizes positions by the dollar cap and buying power", () => {
  assert.equal(sharesFor(250, limits, 50_000), 4);
  assert.equal(sharesFor(250, limits, 500), 1);
  assert.equal(sharesFor(2000, limits, 50_000), 0);
  assert.equal(sharesFor(0, limits, 50_000), 0);
});

test("stop-loss and take-profit", () => {
  assert.match(exitReason(pos(100, 98.9), limits)!, /stop-loss/);
  assert.match(exitReason(pos(100, 102.5), limits)!, /take-profit/);
  assert.equal(exitReason(pos(100, 100.5), limits), null);
});

test("crypto sizing is fractional and capped", async () => {
  const { cryptoQtyFor, normSymbol } = await import("../src/risk.ts");
  assert.equal(cryptoQtyFor(100_000, limits, 50_000), 0.01);
  assert.equal(cryptoQtyFor(100_000, limits, 5), 0);
  assert.equal(normSymbol("BTC/USD"), "BTCUSD");
});
