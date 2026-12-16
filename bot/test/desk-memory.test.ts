import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { coolingOff, headTraderReview, loadDeskMemory, newDeskMemory, recordExit, saveDeskMemory, analystTicket } from "../src/office/chain.ts";

const limits = { riskPerTradeUsd: 0.2, maxTradesPerDay: 3, weeklyLossLimitUsd: 1.2, maxPositionUsd: 15, maxOpenPositions: 1, dailyLossLimitUsd: 0.6, stopLossPct: 1, takeProfitPct: 2 };

test("a cool-off survives a restart (save, then load in a new process)", () => {
  const file = join(mkdtempSync(join(tmpdir(), "desk-")), "sub", "desk.json");
  const now = new Date("2026-12-16T11:00:00Z");
  const mem = newDeskMemory();
  recordExit(mem, "SOL/USD", -0.1, new Date("2026-12-16T07:51:00Z"));
  recordExit(mem, "SOL/USD", -0.1, new Date("2026-12-16T11:10:00Z"));
  saveDeskMemory(mem, file);

  const back = loadDeskMemory(file);
  assert.equal(coolingOff(back, now), true);
  const t = analystTicket(1, "BTC/USD", 100, 0.1, limits, "EMA crossed up.", now);
  const r = headTraderReview(t, back, now);
  assert.equal(r.ok, false);
  assert.match(r.note, /cooling off/);
  assert.equal(back.lastExit.get("SOLUSD"), new Date("2026-12-16T11:10:00Z").getTime());
});

test("the cool-off ends the next day", () => {
  const mem = newDeskMemory();
  recordExit(mem, "SPY", -1, new Date("2026-12-16T15:00:00Z"));
  recordExit(mem, "QQQ", -1, new Date("2026-12-16T16:00:00Z"));
  assert.equal(coolingOff(mem, new Date("2026-12-16T20:00:00Z")), true);
  assert.equal(coolingOff(mem, new Date("2026-12-17T14:00:00Z")), false);
});

test("missing or broken file starts a fresh desk", () => {
  const dir = mkdtempSync(join(tmpdir(), "desk-"));
  assert.equal(loadDeskMemory(join(dir, "nope.json")).lossesToday, 0);
  const bad = join(dir, "bad.json");
  writeFileSync(bad, "{not json");
  assert.equal(loadDeskMemory(bad).lossesToday, 0);
});
