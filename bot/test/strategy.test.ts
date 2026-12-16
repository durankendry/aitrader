import assert from "node:assert/strict";
import { test } from "node:test";
import { ema, emaCrossSignal } from "../src/strategy.ts";
import type { Bar } from "../src/alpaca.ts";

const bars = (closes: number[]): Bar[] => closes.map((c, i) => ({ t: String(i), o: c, h: c, l: c, c, v: 1 }));

test("ema of a constant series is constant", () => {
  assert.deepEqual(ema([5, 5, 5], 3), [5, 5, 5]);
});

test("holds when there is not enough data", () => {
  assert.equal(emaCrossSignal(bars([1, 2, 3])), "hold");
});

test("buys on an upward cross", () => {
  const closes = [...Array.from({ length: 40 }, (_, i) => 100 - i * 0.1), 110];
  assert.equal(emaCrossSignal(bars(closes)), "buy");
});

test("sells on a downward cross", () => {
  const closes = [...Array.from({ length: 40 }, (_, i) => 100 + i * 0.1), 90];
  assert.equal(emaCrossSignal(bars(closes)), "sell");
});

test("holds in a steady trend", () => {
  const closes = Array.from({ length: 40 }, (_, i) => 100 + i);
  assert.equal(emaCrossSignal(bars(closes)), "hold");
});
