// The KenAI chain of command for opening a trade:
//   Scout -> Analyst -> Head Trader -> Risk Officer -> Kenai or the CEO -> Execution -> Auditor
// Every desk is plain rules (no AI yet). The Risk Officer is risk.ts and nothing here can skip it:
// it is asked again right before Execution places the order.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Limits } from "../config.ts";
import type { AgentId, Approver, Ticket } from "./types.ts";

export interface Review {
  ok: boolean;
  note: string;
}

/** What the Head Trader remembers about today. */
export interface DeskMemory {
  day: string;
  lossesToday: number;
  lastExit: Map<string, number>; // normalized symbol -> ms timestamp of the last exit
}

export const HEAD_TRADER_RULES = { maxLossesPerDay: 2, cooldownMin: 30 };

export function newDeskMemory(day = ""): DeskMemory {
  return { day, lossesToday: 0, lastExit: new Map() };
}

/** True while the Head Trader is sitting out the rest of the day after too many losses. */
export function coolingOff(mem: DeskMemory, now = new Date(), rules = HEAD_TRADER_RULES): boolean {
  return mem.day === now.toISOString().slice(0, 10) && mem.lossesToday >= rules.maxLossesPerDay;
}

/**
 * Saves the Head Trader's memory so a restart can't wipe a cool-off. Never throws:
 * a failed save is logged and trading rules still apply for the running bot.
 */
export function saveDeskMemory(mem: DeskMemory, file: string) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ day: mem.day, lossesToday: mem.lossesToday, lastExit: Object.fromEntries(mem.lastExit) }));
  } catch (e) {
    console.log(`Desk memory save failed: ${e instanceof Error ? e.message : e}`);
  }
}

/** Loads the saved memory; a missing or broken file means a fresh desk. */
export function loadDeskMemory(file: string): DeskMemory {
  try {
    if (!existsSync(file)) return newDeskMemory();
    const raw = JSON.parse(readFileSync(file, "utf8")) as { day?: string; lossesToday?: number; lastExit?: Record<string, number> };
    return {
      day: String(raw.day ?? ""),
      lossesToday: Number(raw.lossesToday) || 0,
      lastExit: new Map(Object.entries(raw.lastExit ?? {}).map(([k, v]) => [k, Number(v)])),
    };
  } catch (e) {
    console.log(`Desk memory load failed, starting fresh: ${e instanceof Error ? e.message : e}`);
    return newDeskMemory();
  }
}

/** Called when a position closes so the Head Trader can cool off after losses. */
export function recordExit(mem: DeskMemory, symbol: string, pnl: number, now: Date) {
  const day = now.toISOString().slice(0, 10);
  if (mem.day !== day) Object.assign(mem, newDeskMemory(day));
  if (pnl < 0) mem.lossesToday++;
  mem.lastExit.set(symbol.replace("/", "").toUpperCase(), now.getTime());
}

/** Analyst: turns a buy signal into a ticket with size, stop and target. */
export function analystTicket(
  id: number,
  symbol: string,
  price: number,
  qty: number,
  limits: Limits,
  reason: string,
  now = new Date(),
): Ticket {
  const notional = price * qty;
  return {
    id,
    symbol,
    side: "buy",
    qty,
    price,
    notional,
    stop: price * (1 - limits.stopLossPct / 100),
    target: price * (1 + limits.takeProfitPct / 100),
    reason,
    desk: "analyst",
    stamps: [],
    state: "open",
    approver: "kenai",
    createdAt: now.toISOString(),
  };
}

/** Head Trader: judgment calls on top of the hard limits. It can only say no to more, never yes to more. */
export function headTraderReview(t: Ticket, mem: DeskMemory, now = new Date(), rules = HEAD_TRADER_RULES): Review {
  const day = now.toISOString().slice(0, 10);
  if (mem.day === day && mem.lossesToday >= rules.maxLossesPerDay) {
    return { ok: false, note: `${mem.lossesToday} losing trades today, cooling off until tomorrow` };
  }
  const last = mem.lastExit.get(t.symbol.replace("/", "").toUpperCase());
  if (last !== undefined && now.getTime() - last < rules.cooldownMin * 60_000) {
    const left = Math.ceil((rules.cooldownMin * 60_000 - (now.getTime() - last)) / 60_000);
    return { ok: false, note: `just traded ${t.symbol}, waiting ${left} more min` };
  }
  return { ok: true, note: "setup looks clean" };
}

/**
 * Risk Officer: the hard rules. blockReason comes from risk.ts; on top of that the ticket itself
 * must fit the per-trade limits (the Analyst sizes with qtyFor, so this is a second lock).
 */
export function riskOfficerReview(t: Ticket, blockReason: string | null, limits: Limits): Review {
  if (blockReason) return { ok: false, note: blockReason };
  if (!(t.qty > 0) || !(t.price > 0)) return { ok: false, note: "size is zero" };
  if (t.notional > limits.maxPositionUsd + 0.01) {
    return { ok: false, note: `$${t.notional.toFixed(2)} is over the $${limits.maxPositionUsd} position cap` };
  }
  const atRisk = (t.notional * limits.stopLossPct) / 100;
  if (atRisk > limits.riskPerTradeUsd + 0.005) {
    return { ok: false, note: `$${atRisk.toFixed(2)} at risk is over the $${limits.riskPerTradeUsd} per-trade limit` };
  }
  return { ok: true, note: `$${atRisk.toFixed(2)} at risk, within limits` };
}

export interface KenaiContext {
  dayPnl: number; // today's P&L in $
  fillsLastHour: number; // tickets filled in the last 60 minutes
}

export const KENAI_RULES = { maxFillsPerHour: 2, dayLossShare: 0.5 };

/**
 * Kenai, Chief of Staff: the final sign-off when kendry has handed it over. Plain rules for now
 * (a Claude brain can replace this later). It can only veto more, never allow more than Risk does.
 */
export function kenaiReview(t: Ticket, ctx: KenaiContext, limits: Limits, rules = KENAI_RULES): Review {
  const guard = limits.dailyLossLimitUsd * rules.dayLossShare;
  if (ctx.dayPnl <= -guard) {
    return { ok: false, note: `down $${Math.abs(ctx.dayPnl).toFixed(2)} today, saving the rest of the daily limit` };
  }
  if (ctx.fillsLastHour >= rules.maxFillsPerHour) {
    return { ok: false, note: `${ctx.fillsLastHour} trades in the last hour, slowing down` };
  }
  return { ok: true, note: `Kenai approved: ${t.symbol} fits today's plan` };
}

export interface ChainDeps {
  mem: DeskMemory;
  limits: Limits;
  /** Who gives the final sign-off: Kenai (rules) or the CEO (kendry). */
  approver: Approver;
  /** Fresh blockReason from risk.ts (re-reads the account). */
  riskCheck: () => Promise<string | null>;
  /** Kenai's review, or waits for kendry (silence = veto). */
  signOff: (t: Ticket) => Promise<Review>;
  /** Places the order; returns a fill note or throws. */
  execute: (t: Ticket) => Promise<string>;
  /** Publishes the ticket's new state and a line from the desk that handled it. */
  update: (t: Ticket, agent: AgentId, text: string) => void;
  now?: () => Date;
  /** Head Trader rules for this desk (defaults to HEAD_TRADER_RULES). */
  headTraderRules?: typeof HEAD_TRADER_RULES;
}

function stamp(t: Ticket, agent: AgentId, r: Review, now: Date) {
  t.stamps.push({ agent, ok: r.ok, note: r.note, t: now.toISOString() });
}

/** Walks a ticket through every desk. Returns the final ticket. */
export async function runChain(t: Ticket, d: ChainDeps): Promise<Ticket> {
  const now = d.now ?? (() => new Date());
  t.approver = d.approver;
  const target = t.target > 0 ? `target $${t.target.toFixed(2)}` : "no fixed target";
  d.update(t, "analyst", `Ticket #${t.id}: buy ${t.qty} ${t.symbol} ~$${t.notional.toFixed(2)}, stop $${t.stop.toFixed(2)}, ${target}. ${t.reason}`);

  const reject = (agent: AgentId, r: Review) => {
    stamp(t, agent, r, now());
    t.state = "rejected";
    d.update(t, agent, `Rejected #${t.id}: ${r.note}.`);
    return t;
  };

  t.desk = "headtrader";
  const ht = headTraderReview(t, d.mem, now(), d.headTraderRules);
  if (!ht.ok) return reject("headtrader", ht);
  stamp(t, "headtrader", ht, now());
  t.desk = "risk";
  d.update(t, "headtrader", `Approved #${t.id}: ${ht.note}. Sending to Risk.`);

  const risk = riskOfficerReview(t, await d.riskCheck(), d.limits);
  if (!risk.ok) return reject("risk", risk);
  stamp(t, "risk", risk, now());

  const who = t.approver;
  t.desk = who;
  d.update(t, "risk", `Cleared #${t.id}: ${risk.note}. Sending to ${who === "ceo" ? "the CEO" : "Kenai"} for sign-off.`);
  const ok = await d.signOff(t);
  if (!ok.ok) return reject(who, ok);
  stamp(t, who, ok, now());
  // Time may have passed (the CEO can take minutes): Risk looks again with fresh numbers before anything is bought.
  const again = riskOfficerReview(t, await d.riskCheck(), d.limits);
  if (!again.ok) return reject("risk", again);
  t.desk = "execution";
  d.update(t, who, `Approved #${t.id}: ${ok.note}. Sending to Execution.`);

  t.state = "approved";
  try {
    const fill = await d.execute(t);
    t.state = "filled";
    t.desk = "auditor";
    stamp(t, "execution", { ok: true, note: fill }, now());
    d.update(t, "execution", `Filled #${t.id}: ${fill}`);
  } catch (e) {
    t.state = "failed";
    const note = e instanceof Error ? e.message : String(e);
    stamp(t, "execution", { ok: false, note }, now());
    d.update(t, "execution", `Order for #${t.id} failed: ${note}`);
  }
  return t;
}
