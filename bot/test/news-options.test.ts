import assert from "node:assert/strict";
import { test } from "node:test";
import type { NewsItem, OptionSnap } from "../src/alpaca.ts";
import { alertsFor, priceConfirms, scoreNews } from "../src/news/rules.ts";
import {
  contractsFor, optionBlockReason, optionExitReason, parseOcc, pickContract, tickUp, type OptionLimits,
} from "../src/options/rules.ts";

test("scores bullish and bearish headlines", () => {
  assert.ok(scoreNews("Nvidia beats estimates and raises guidance").score >= 6);
  assert.ok(scoreNews("Acme shares plunge after company cuts outlook").score <= -5);
  assert.equal(scoreNews("Apple to hold annual meeting in March").score, 0);
  assert.ok(scoreNews("FDA approves Vertex drug").score >= 4);
  assert.ok(scoreNews("SEC opens investigation into XYZ accounting").score <= -3);
});

const item = (over: Partial<NewsItem>): NewsItem => ({
  id: 1, headline: "Nvidia beats estimates, raises guidance", summary: "", source: "benzinga", url: "https://x.test/a",
  symbols: ["NVDA"], created_at: "2026-12-16T15:00:00Z", ...over,
});
const filter = { minScore: 3, maxSymbols: 3, watchlist: new Set(["SPY"]) };

test("makes alerts only for strong, single-company news", () => {
  const snaps = { NVDA: { price: 150, prevClose: 145, dayChangePct: 3.4 } };
  const a = alertsFor(item({}), snaps, filter);
  assert.equal(a.length, 1);
  assert.equal(a[0].symbol, "NVDA");
  assert.equal(a[0].dayChangePct, 3.4);
  assert.ok(priceConfirms(a[0], 1));
  assert.equal(alertsFor(item({ headline: "Nvidia holds event" }), snaps, filter).length, 0, "weak news skipped");
  assert.equal(alertsFor(item({ symbols: ["A", "B", "C", "D", "NVDA"] }), snaps, filter).length, 0, "roundups skipped");
  assert.equal(alertsFor(item({ symbols: ["BTCUSD"] }), snaps, filter).length, 0, "crypto tickers skipped");
});

test("price must move the news' way to confirm", () => {
  const snaps = { NVDA: { price: 140, prevClose: 145, dayChangePct: -3.4 } };
  const [a] = alertsFor(item({}), snaps, filter);
  assert.equal(priceConfirms(a, 1), false);
});

const L: OptionLimits = {
  maxPremiumUsd: 150, maxContracts: 1, maxTradesPerDay: 2, maxOpen: 1, dailyLossUsd: 100, stopLossPct: 30,
  takeProfitPct: 50, minDte: 1, maxDte: 10, minDelta: 0.3, maxDelta: 0.6, maxSpreadPct: 10, minScore: 3,
  minMovePct: 1, signalMaxAgeMin: 10, flatMinBeforeClose: 15,
};

test("parses OCC symbols", () => {
  assert.deepEqual(parseOcc("SPY261218C00600000"), { underlying: "SPY", expiry: "2026-12-18", type: "call", strike: 600 });
  assert.equal(parseOcc("SPY")?.strike, undefined);
});

test("picks a liquid, affordable, near-the-money contract", () => {
  const chain: OptionSnap[] = [
    { symbol: "AMD261218C00150000", bid: 1.0, ask: 1.05, delta: 0.47, iv: 0.4 }, // best
    { symbol: "AMD261218C00140000", bid: 1.9, ask: 2.0, delta: 0.7, iv: 0.4 }, // too deep
    { symbol: "AMD261218C00151000", bid: 0.5, ask: 0.9, delta: 0.44, iv: 0.4 }, // spread too wide
    { symbol: "AMD261218C00149000", bid: 1.6, ask: 1.65, delta: 0.52, iv: 0.4 }, // over $150
  ];
  assert.equal(pickContract(chain, 150, L)?.symbol, "AMD261218C00150000");
  assert.equal(contractsFor(1.05, L), 1);
  assert.equal(contractsFor(2, L), 0);
});

test("option limits and exits", () => {
  const ok = { halted: false, tradesToday: 0, open: 0, dayPnl: 0 };
  assert.equal(optionBlockReason(ok, L, 60, 200), null);
  assert.match(optionBlockReason({ ...ok, dayPnl: -100 }, L, 60, 200)!, /daily loss/);
  assert.match(optionBlockReason({ ...ok, tradesToday: 2 }, L, 60, 200)!, /max options trades/);
  assert.match(optionBlockReason(ok, L, 60, 45)!, /last hour/);
  assert.match(optionExitReason(1, 0.69, L, 200)!, /stop-loss/);
  assert.match(optionExitReason(1, 1.5, L, 200)!, /take-profit/);
  assert.match(optionExitReason(1, 1.1, L, 10)!, /before the close/);
  assert.equal(optionExitReason(1, 1.1, L, 200), null);
  assert.equal(tickUp(1.234), 1.24);
  assert.equal(tickUp(3.21), 3.25);
});
