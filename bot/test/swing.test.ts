import assert from "node:assert/strict";
import { test } from "node:test";
import {
  blend, planOrders, rotationDecisionIndex, rotationWeights, sma, swingBlockReason, trendWeights,
} from "../src/swing/rules.ts";
import { nyDay } from "../src/swing/trader.ts";

const ramp = (from: number, step: number, n: number) => Array.from({ length: n }, (_, i) => from + i * step);

test("sma needs enough history", () => {
  assert.equal(sma([1, 2, 3], 4), null);
  assert.equal(sma([1, 2, 3, 4], 2), 3.5);
});

test("trend holds only ETFs above their average, in equal slices", () => {
  const w = trendWeights({ UP: ramp(100, 1, 200), DOWN: ramp(300, -1, 200), SHORT: [1, 2] }, 150);
  assert.equal(w.UP, 1 / 3);
  assert.equal(w.DOWN, 0);
  assert.equal(w.SHORT, 0); // not enough history: stay out
});

test("rotation picks the top K positive movers, else cash", () => {
  const closes = { A: ramp(100, 2, 70), B: ramp(100, 1, 70), C: ramp(100, 0.5, 70), D: ramp(200, -1, 70) };
  const w = rotationWeights(closes, 63, 2);
  assert.deepEqual(w, { A: 0.5, B: 0.5, C: 0, D: 0 });
  const allDown = rotationWeights({ D: ramp(200, -1, 70), E: ramp(150, -0.5, 70) }, 63, 2);
  assert.deepEqual(allDown, { D: 0, E: 0 });
});

test("blend splits money between the sleeves", () => {
  const w = blend({ A: 0.5, B: 0.5 }, { A: 1, B: 0 }, 0.5);
  assert.deepEqual(w, { A: 0.75, B: 0.25 });
});

test("rotation decides on the month's last trading day, and keeps last month's picks mid-month", () => {
  const days = ["2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02"];
  assert.equal(rotationDecisionIndex(days, 4, "2026-12-03"), 2); // mid-month: use Nov 30
  assert.equal(rotationDecisionIndex(days.slice(0, 3), 2, "2026-12-01"), 2); // Nov 30 is month end: today
  assert.equal(rotationDecisionIndex(["2026-12-01", "2026-12-02"], 1, "2026-12-03"), -1); // no earlier month known
});

test("planOrders sells first, buys new positions, and keeps within cash", () => {
  const orders = planOrders({
    weights: { SPY: 0.5, TLT: 0.5, GLD: 0 },
    holdings: [{ symbol: "GLD", qty: 0.05, price: 200, avgEntry: 190 }], // $10, out of the plan
    prices: { SPY: 500, TLT: 90, GLD: 200 },
    sliceEquity: 20,
    cash: 10,
    stopPct: 20,
    band: 0.25,
  });
  assert.equal(orders[0].side, "sell");
  assert.equal(orders[0].symbol, "GLD");
  assert.ok(orders[0].closeAll);
  const buys = orders.filter((o) => o.side === "buy");
  assert.deepEqual(buys.map((b) => [b.symbol, b.notional]), [["SPY", 10], ["TLT", 10]]);
});

test("planOrders never adds to a losing position and ignores small drift", () => {
  const base = { prices: { SPY: 90 }, sliceEquity: 20, cash: 11, stopPct: 20, band: 0.25 };
  const losing = planOrders({ ...base, weights: { SPY: 1 }, holdings: [{ symbol: "SPY", qty: 0.1, price: 90, avgEntry: 100 }] });
  assert.equal(losing.length, 0); // $9 held vs $20 target, but it's below entry: no top-up
  const drift = planOrders({ ...base, cash: 2, weights: { SPY: 1 }, holdings: [{ symbol: "SPY", qty: 0.2, price: 90, avgEntry: 80 }] });
  assert.equal(drift.length, 0); // $18 vs $20 target is inside the 25% band
});

test("planOrders emergency stop sells and does not buy back the same day", () => {
  const orders = planOrders({
    weights: { SPY: 1 },
    holdings: [{ symbol: "SPY", qty: 0.1, price: 75, avgEntry: 100 }],
    prices: { SPY: 75 },
    sliceEquity: 20,
    cash: 12.5,
    stopPct: 20,
    band: 0.25,
  });
  assert.equal(orders.length, 1);
  assert.match(orders[0].reason, /emergency stop/);
});

test("planOrders trims an overweight position by shares", () => {
  const orders = planOrders({
    weights: { SPY: 0.5 },
    holdings: [{ symbol: "SPY", qty: 0.04, price: 500, avgEntry: 400 }], // $20 vs $10 target
    prices: { SPY: 500 },
    sliceEquity: 20,
    cash: 0,
    stopPct: 20,
    band: 0.25,
  });
  assert.equal(orders.length, 1);
  assert.equal(orders[0].side, "sell");
  assert.equal(orders[0].qty, 0.02);
});

test("swing hard rules block buys when stopped, in a deep drawdown, or short of cash", () => {
  const s = { cash: 10, peak: 20, lastRunDay: "", halted: false };
  assert.equal(swingBlockReason(s, 19, 25, false, 5), null);
  assert.match(swingBlockReason({ ...s, halted: true }, 19, 25, false, 5)!, /stopped/);
  assert.match(swingBlockReason(s, 14, 25, false, 5)!, /from the peak/);
  assert.match(swingBlockReason(s, 19, 25, false, 12)!, /cash/);
  assert.match(swingBlockReason(s, 19, 25, true, 5)!, /blocked/);
});

test("nyDay uses New York dates", () => {
  assert.equal(nyDay(new Date("2026-12-16T03:00:00Z")), "2026-12-15");
});

test("SwingTrader rebalance: plans, sends buys through the chain, tracks cash", async () => {
  const { SwingTrader } = await import("../src/swing/trader.ts");
  const { kenaiReview } = await import("../src/office/chain.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const syms = ["UP", "FLAT"];
  const days = Array.from({ length: 220 }, (_, i) => new Date(Date.UTC(2026, 4, 1) + i * 86_400_000));
  const bars = {
    UP: days.map((d, i) => ({ t: d.toISOString(), o: 0, h: 0, l: 0, c: 100 + i, v: 1 })),
    FLAT: days.map((d, i) => ({ t: d.toISOString(), o: 0, h: 0, l: 0, c: 300 - i, v: 1 })),
  };
  const today = "2026-12-07"; // after the last bar (Dec 6)
  const orders: string[] = [];
  const fake = {
    dailyBars: async () => bars,
    stockSnapshots: async () => ({ UP: { price: 330, prevClose: 319, dayChangePct: 1 }, FLAT: { price: 75, prevClose: 81, dayChangePct: -1 } }),
    tradingDays: async () => ["2026-12-08"],
    positions: async () => [],
    account: async () => ({ equity: 100000, lastEquity: 100000, buyingPower: 100000, tradingBlocked: false }),
    submitNotional: async (symbol: string, notional: number) => {
      orders.push(`${symbol} ${notional}`);
      return { id: symbol, symbol, side: "buy", qty: "0", status: "new", filled_avg_price: null };
    },
    getOrder: async (id: string) => ({ id, symbol: id, side: "buy", qty: "0.0303", filled_qty: "0.0303", status: "filled", filled_avg_price: "330" }),
  };
  const said: string[] = [];
  const office = {
    n: 0, approver: "kenai" as const, ticketId() { return ++this.n; }, fillsLastHour: () => 0,
    say: (_a: string, t: string) => said.push(t), status: () => {}, ticket: (_t: unknown, _a: string, text: string) => said.push(text),
  };
  const cfg = {
    enabled: true, alpaca: { keyId: "", secret: "", tradingUrl: "", dataUrl: "" }, symbols: syms, capitalUsd: 20,
    trendSma: 150, rotationLookback: 63, rotationTop: 2, trendShare: 0.5, runMinBeforeClose: 15, maxWeight: 0.8,
    stopPct: 20, maxDrawdownPct: 25, stateFile: join(mkdtempSync(join(tmpdir(), "swing-")), "state.json"),
  };
  const msgs: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const t = new SwingTrader(fake as any, cfg, office as any, async (tk, ctx, limits, rules) => kenaiReview(tk, ctx, limits, rules), async (m) => { msgs.push(m); }, null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (t as any).rebalance(today, new Date("2026-12-07T20:45:00Z"));
  // UP is above its average and the only positive mover: 0.5 * 1/2 (trend) + 0.5 * 1/2 (rotation, top 2 but only one positive) = 0.5
  assert.deepEqual(orders, ["UP 10"]);
  assert.ok(said.some((s) => s.startsWith("Filled #1")), said.join("\n"));
  assert.match(msgs.at(-1)!, /Swing rebalance/);
  assert.match(await t.status(), /Cash \$10\.00/); // $20 slice minus the ~$10 fill
});
