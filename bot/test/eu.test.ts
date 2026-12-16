import assert from "node:assert/strict";
import { test } from "node:test";
import { euWindow, limitPrice, thinReason, PREMARKET_MIN } from "../src/eu/session.ts";
import { blockReason } from "../src/risk.ts";
import type { Bar, Clock } from "../src/alpaca.ts";

// 9:30 AM ET on a winter weekday = 14:30 UTC.
const usOpen = new Date("2026-12-16T14:30:00Z");
const clockAt = (utc: string, isOpen = false, nextOpen = usOpen): Clock => ({
  isOpen,
  nextOpen,
  nextClose: new Date("2026-12-16T21:00:00Z"),
  now: new Date(utc),
});

test("EU window is US pre-market, 4:00 to 9:30 AM ET", () => {
  assert.equal(euWindow(clockAt("2026-12-16T08:59:00Z")).active, false); // 3:59 AM ET
  const start = euWindow(clockAt("2026-12-16T09:00:00Z")); // 4:00 AM ET
  assert.equal(start.active, true);
  assert.equal(start.minutesSinceStart, 0);
  assert.equal(start.minutesToUsOpen, PREMARKET_MIN);
  const mid = euWindow(clockAt("2026-12-16T12:00:00Z")); // 7:00 AM ET
  assert.equal(mid.active, true);
  assert.equal(mid.minutesSinceStart, 180);
  assert.equal(euWindow(clockAt("2026-12-16T15:00:00Z", true)).active, false); // regular session
});

test("EU window is off on holidays and weekends (next open is days away)", () => {
  const friday = new Date("2026-12-18T14:30:00Z");
  const saturdayMorning = clockAt("2026-12-19T12:00:00Z", false, new Date("2026-12-21T14:30:00Z"));
  assert.equal(euWindow(saturdayMorning).active, false);
  assert.equal(euWindow(clockAt("2026-12-18T12:00:00Z", false, friday)).active, true);
});

test("EU trades get the same risk.ts blocks: first 15 min and last 30 min of pre-market", () => {
  const limits = { riskPerTradeUsd: 0.2, maxTradesPerDay: 3, weeklyLossLimitUsd: 1.2, maxPositionUsd: 15, maxOpenPositions: 1, dailyLossLimitUsd: 0.6, stopLossPct: 1, takeProfitPct: 2 };
  const acct = { equity: 20, lastEquity: 20, buyingPower: 20, tradingBlocked: false };
  const w = (utc: string) => euWindow(clockAt(utc));
  const at = (utc: string, trades = 0) => blockReason({ halted: false }, acct, 0, limits, w(utc).minutesToUsOpen, w(utc).minutesSinceStart, trades);
  assert.match(at("2026-12-16T09:10:00Z")!, /first 15/); // 4:10 AM ET
  assert.equal(at("2026-12-16T12:00:00Z"), null); // 7:00 AM ET
  assert.match(at("2026-12-16T14:05:00Z")!, /last 30/); // 9:05 AM ET
  assert.match(at("2026-12-16T12:00:00Z", 3)!, /trades for today/); // shares the 3 trades a day
});

test("limit prices go a little through the last price, rounded to cents the safe way", () => {
  assert.equal(limitPrice("buy", 100, 0.3), 100.3);
  assert.equal(limitPrice("sell", 100, 1), 99);
  assert.equal(limitPrice("buy", 12.345, 0.3), 12.38); // 12.382 rounds down: never pay more than slip
  assert.equal(limitPrice("sell", 12.345, 1), 12.23); // 12.222 rounds up: never sell for less than slip
});

test("thin pre-market symbols are skipped", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  const bar = (minAgo: number): Bar => ({ t: new Date(now.getTime() - minAgo * 60_000).toISOString(), o: 1, h: 1, l: 1, c: 1, v: 10 });
  const busy = [60, 50, 40, 30, 20, 10, 5].map(bar);
  assert.equal(thinReason(busy, now, 6), null);
  assert.match(thinReason([bar(30), bar(10)], now, 6)!, /only 2/);
  assert.match(thinReason([...[55, 50, 45, 40, 35, 30].map(bar), bar(20)], now, 6)!, /last 15 minutes/);
});
