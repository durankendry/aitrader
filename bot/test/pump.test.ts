import assert from "node:assert/strict";
import { test } from "node:test";
import { exitReason, pickCoins, rejectReason, type HotCoin, type PumpLimits } from "../src/pump/rules.ts";
import { toHotCoin } from "../src/pump/scanner.ts";

const l: PumpLimits = {
  buySol: 0.01,
  maxOpen: 3,
  cooldownSec: 20,
  minBalanceSol: 0.01,
  dailyLossSol: 0.03,
  minBuyers5m: 30,
  minBuySellRatio: 1.2,
  minChange5mPct: 3,
  maxChange5mPct: 100,
  minMcapUsd: 8000,
  maxMcapUsd: 2_000_000,
  minAgeMin: 3,
  stopLossPct: 15,
  takeProfitPct: 100,
  trailStartPct: 15,
  trailPct: 10,
  dumpPct: 12,
  maxHoldMin: 4,
};

const hot: HotCoin = { mint: "M1", name: "Coin", dex: "pump-fun", buys5m: 200, sells5m: 100, buyers5m: 80, change5mPct: 20, mcapUsd: 50_000, ageMin: 30 };

test("hot coin passes, dead or late coins don't", () => {
  assert.equal(rejectReason(hot, l), null);
  assert.match(rejectReason({ ...hot, buyers5m: 12 }, l)!, /buyers/);
  assert.match(rejectReason({ ...hot, sells5m: 190 }, l)!, /selling/);
  assert.match(rejectReason({ ...hot, change5mPct: -5 }, l)!, /not rising/);
  assert.match(rejectReason({ ...hot, change5mPct: 300 }, l)!, /too far/);
  assert.match(rejectReason({ ...hot, mcapUsd: 2000 }, l)!, /too small/);
  assert.match(rejectReason({ ...hot, ageMin: 1 }, l)!, /too new/);
});

test("picks busiest first, skips held and duplicates", () => {
  const coins = [hot, { ...hot, mint: "M2", buyers5m: 150 }, { ...hot, mint: "M2", buyers5m: 150 }, { ...hot, mint: "M3", buyers5m: 5 }];
  assert.deepEqual(pickCoins(coins, l, () => false).map((c) => c.mint), ["M2", "M1"]);
  assert.deepEqual(pickCoins(coins, l, (m) => m === "M2").map((c) => c.mint), ["M1"]);
});

test("exit rules react to dumps, stops, trailing and time", () => {
  const s = { entry: 100, peak: 100, last: 100, prev: 100, heldMs: 1000 };
  assert.equal(exitReason(s, l), null);
  assert.match(exitReason({ ...s, prev: 100, last: 85 }, l)!, /dump/);
  assert.match(exitReason({ ...s, prev: 90, last: 84 }, l)!, /stop-loss/);
  assert.match(exitReason({ ...s, peak: 130, prev: 118, last: 116 }, l)!, /trailing/);
  assert.equal(exitReason({ ...s, peak: 112, prev: 103, last: 101 }, l), null); // never reached +15%, no trailing
  assert.match(exitReason({ ...s, peak: 205, prev: 200, last: 205 }, l)!, /take-profit/);
  assert.match(exitReason({ ...s, heldMs: 5 * 60_000 }, l)!, /time limit/);
  assert.match(exitReason({ entry: 0, peak: 0, last: 0, prev: 0, heldMs: 5 * 60_000 }, l)!, /time limit/);
});

test("parses a GeckoTerminal pool", () => {
  const c = toHotCoin(
    {
      attributes: {
        name: "DOGE2 / SOL",
        market_cap_usd: null,
        fdv_usd: "45000.5",
        pool_created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
        price_change_percentage: { m5: "12.5" },
        transactions: { m5: { buys: 120, sells: 60, buyers: 70 } },
      },
      relationships: { base_token: { data: { id: "solana_Mint123" } }, dex: { data: { id: "pump-fun" } } },
    },
    Date.now(),
  )!;
  assert.equal(c.mint, "Mint123");
  assert.equal(c.dex, "pump-fun");
  assert.equal(c.buyers5m, 70);
  assert.equal(c.change5mPct, 12.5);
  assert.equal(c.mcapUsd, 45000.5);
  assert.ok(c.ageMin > 9 && c.ageMin < 11);
});
