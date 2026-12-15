import assert from "node:assert/strict";
import { test } from "node:test";
import { buyQuoteTokens, decodeCurve, sellQuoteSol } from "../src/pump/curve.ts";
import { exitReason, skipReason, type PumpLimits } from "../src/pump/rules.ts";

const l: PumpLimits = { buySol: 0.01, maxOpen: 2, takeProfitPct: 50, stopLossPct: 25, maxHoldMin: 5, minBalanceSol: 0.01, cooldownSec: 120 };

function curveBytes(vToken: bigint, vSol: bigint, complete = false) {
  const b = new Uint8Array(49 + 32);
  const dv = new DataView(b.buffer);
  dv.setBigUint64(8, vToken, true);
  dv.setBigUint64(16, vSol, true);
  dv.setUint8(48, complete ? 1 : 0);
  return b;
}

test("decodes a bonding curve account", () => {
  const c = decodeCurve(curveBytes(1_073_000_000_000_000n, 30_000_000_000n, true))!;
  assert.equal(c.vToken, 1_073_000_000_000_000n);
  assert.equal(c.vSol, 30_000_000_000n);
  assert.equal(c.complete, true);
  assert.equal(decodeCurve(new Uint8Array(10)), null);
});

test("buy then immediate sell loses roughly the fees", () => {
  const c = decodeCurve(curveBytes(1_073_000_000_000_000n, 30_000_000_000n))!;
  const tokens = buyQuoteTokens(c, 0.01);
  assert.ok(tokens > 0n);
  const after = { ...c, vToken: c.vToken - tokens, vSol: c.vSol + 9_875_000n };
  const back = sellQuoteSol(after, tokens);
  assert.ok(back < 0.01 && back > 0.0095, `got ${back}`);
});

test("skips coins that fail the filter", () => {
  const ok = { mint: "M", name: "Coin", symbol: "C", txType: "create", solAmount: 1, marketCapSol: 30 };
  assert.equal(skipReason(ok, 0, 0, 1e9, 0.06, l), null);
  assert.equal(skipReason({ ...ok, name: "" }, 0, 0, 1e9, 0.06, l), "no name");
  assert.equal(skipReason(ok, 2, 0, 1e9, 0.06, l), "max open");
  assert.equal(skipReason(ok, 0, 1e9 - 1000, 1e9, 0.06, l), "cooldown");
  assert.equal(skipReason(ok, 0, 0, 1e9, 0.015, l), "low balance");
  assert.match(skipReason({ ...ok, solAmount: 0.05 }, 0, 0, 1e9, 0.06, l)!, /creator buy/);
  assert.match(skipReason({ ...ok, marketCapSol: 100 }, 0, 0, 1e9, 0.06, l)!, /market cap/);
});

test("exit rules", () => {
  assert.match(exitReason(0.01, 0.016, 1000, l)!, /take-profit/);
  assert.match(exitReason(0.01, 0.007, 1000, l)!, /stop-loss/);
  assert.match(exitReason(0.01, 0.011, 6 * 60_000, l)!, /time limit/);
  assert.match(exitReason(0.01, null, 1000, l, true)!, /graduated/);
  assert.equal(exitReason(0.01, 0.011, 1000, l), null);
});
