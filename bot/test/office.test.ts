import assert from "node:assert/strict";
import { test } from "node:test";
import {
  analystTicket,
  headTraderReview,
  kenaiReview,
  newDeskMemory,
  recordExit,
  riskOfficerReview,
  runChain,
  type ChainDeps,
} from "../src/office/chain.ts";
import { Office } from "../src/office/office.ts";
import type { AgentId, Ticket } from "../src/office/types.ts";

const limits = { riskPerTradeUsd: 0.2, maxTradesPerDay: 3, weeklyLossLimitUsd: 1.2, maxPositionUsd: 15, maxOpenPositions: 1, dailyLossLimitUsd: 0.6, stopLossPct: 1, takeProfitPct: 2 };
const now = new Date("2026-12-16T15:00:00Z");
const ticket = (qty = 0.02, price = 500) => analystTicket(1, "SPY", price, qty, limits, "EMA crossed up.", now);

function deps(over: Partial<ChainDeps> = {}) {
  const log: { agent: AgentId; text: string; state: string }[] = [];
  let executed = 0;
  const d: ChainDeps = {
    mem: newDeskMemory(),
    limits,
    approver: "kenai",
    riskCheck: async () => null,
    signOff: async () => ({ ok: true, note: "Kenai approved (test)" }),
    execute: async () => {
      executed++;
      return "0.02 @ $500.00";
    },
    update: (t, agent, text) => log.push({ agent, text, state: t.state }),
    now: () => now,
    ...over,
  };
  return { d, log, executed: () => executed };
}

test("analyst sizes stop and target from the limits", () => {
  const t = ticket();
  assert.equal(t.notional, 10);
  assert.equal(t.stop, 495);
  assert.equal(t.target, 510);
});

test("a clean ticket goes Head Trader -> Risk -> Execution and is filled", async () => {
  const { d, log, executed } = deps();
  const t = await runChain(ticket(), d);
  assert.equal(t.state, "filled");
  assert.equal(executed(), 1);
  assert.deepEqual(t.stamps.map((s) => s.agent), ["headtrader", "risk", "kenai", "execution"]);
  assert.deepEqual(log.map((l) => l.agent), ["analyst", "headtrader", "risk", "kenai", "execution"]);
});

test("Risk Officer veto from risk.ts stops the order", async () => {
  const { d, executed } = deps({ riskCheck: async () => "daily loss limit reached" });
  const t = await runChain(ticket(), d);
  assert.equal(t.state, "rejected");
  assert.equal(t.stamps.at(-1)?.agent, "risk");
  assert.equal(executed(), 0);
});

test("Risk Officer rejects tickets over the position cap or per-trade risk", () => {
  assert.equal(riskOfficerReview(ticket(0.04), null, limits).ok, false); // $20 > $15 cap
  assert.equal(riskOfficerReview(ticket(0.02), null, { ...limits, riskPerTradeUsd: 0.05 }).ok, false); // $0.10 at risk
  assert.equal(riskOfficerReview(ticket(0), null, limits).ok, false);
  assert.equal(riskOfficerReview(ticket(), null, limits).ok, true);
});

test("Head Trader cools off after two losses and after a recent exit on the symbol", () => {
  const mem = newDeskMemory();
  recordExit(mem, "QQQ", -0.1, new Date(now.getTime() - 3 * 3600_000));
  assert.equal(headTraderReview(ticket(), mem, now).ok, true);
  recordExit(mem, "SPY", 0.3, new Date(now.getTime() - 10 * 60_000));
  assert.match(headTraderReview(ticket(), mem, now).note, /waiting 20 more min/);
  recordExit(mem, "IWM", -0.1, now);
  assert.match(headTraderReview(ticket(), mem, now).note, /2 losing trades/);
});

test("Kenai vetoes when down half the daily limit or after 2 fills in an hour", () => {
  assert.equal(kenaiReview(ticket(), { dayPnl: -0.1, fillsLastHour: 1 }, limits).ok, true);
  assert.match(kenaiReview(ticket(), { dayPnl: -0.3, fillsLastHour: 0 }, limits).note, /saving the rest/);
  assert.match(kenaiReview(ticket(), { dayPnl: 0.5, fillsLastHour: 2 }, limits).note, /slowing down/);
});

test("a sign-off veto stops the order; approval makes Risk check again before buying", async () => {
  const vetoed = deps({ approver: "ceo", signOff: async () => ({ ok: false, note: "CEO vetoed (test)" }) });
  const t1 = await runChain(ticket(), vetoed.d);
  assert.equal(t1.state, "rejected");
  assert.equal(t1.stamps.at(-1)?.agent, "ceo");
  assert.equal(vetoed.executed(), 0);

  let checks = 0;
  const late = deps({ approver: "ceo", riskCheck: async () => (++checks > 1 ? "max trades for today reached" : null) });
  const t2 = await runChain(ticket(), late.d);
  assert.equal(checks, 2);
  assert.equal(t2.state, "rejected");
  assert.equal(late.executed(), 0);
});

test("a failed order is marked failed, not filled", async () => {
  const { d } = deps({ execute: async () => Promise.reject(new Error("insufficient buying power")) });
  const t = await runChain(ticket(), d);
  assert.equal(t.state, "failed");
});

test("Office: approver per mode; CEO decisions resolve the waiting ticket; silence is a veto", async () => {
  const cfg = { enabled: false, port: 0, origins: [], approverPaper: "kenai" as const, approverLive: "ceo" as const, ceoTimeoutSec: 0.05, dir: null };
  assert.equal(new Office(cfg, "paper").approver, "kenai");
  assert.equal(new Office(cfg, "live").approver, "ceo");

  const office = new Office(cfg, "live");
  const t: Ticket = ticket();
  const waiting = office.askCeo(t);
  assert.deepEqual(office.waitingIds, [1]);
  assert.equal(office.decide(2, true, "test"), false);
  assert.equal(office.decide(1, true, "test"), true);
  assert.equal((await waiting).ok, true);

  const silent = await office.askCeo({ ...t, id: 7 });
  assert.equal(silent.ok, false);
  assert.match(silent.note, /no answer/);
});
