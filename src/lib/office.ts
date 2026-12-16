// KenAI office: agent roster, the live stream from the bot, and a demo that fakes a trading day.
// Event shapes match bot/src/office/types.ts.

export type AgentId =
  | "kenai"
  | "scout"
  | "news"
  | "pump"
  | "options"
  | "analyst"
  | "headtrader"
  | "risk"
  | "ceo"
  | "execution"
  | "auditor";
export type Approver = "kenai" | "ceo";
export type AgentStatus = "idle" | "working" | "waiting" | "blocked";
export interface Stamp { agent: AgentId; ok: boolean; note: string; t: string }
export type TicketState = "open" | "approved" | "rejected" | "filled" | "failed";
export interface Ticket {
  id: number;
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  price: number;
  notional: number;
  stop: number;
  target: number;
  reason: string;
  desk: AgentId;
  stamps: Stamp[];
  state: TicketState;
  approver: Approver; // who gives the final sign-off
  createdAt: string;
}
export type BotId = "stocks" | "eu" | "crypto" | "options" | "swing" | "pump";
export type Unit = "$" | "SOL";
export interface LiveTrade {
  bot: BotId;
  action: "open" | "close";
  symbol: string;
  size: string;
  price: number | null;
  pnl: number | null;
  unit: Unit;
  account: "paper" | "live" | "practice";
  reason: string;
  link?: string;
}
export interface LivePosition { bot: BotId; symbol: string; size: string; entry: number | null; price: number | null; pnl: number | null; unit: Unit; link?: string }
export interface LiveAccount {
  id: "main" | "options" | "swing" | "pump";
  label: string;
  kind: "alpaca" | "solana";
  mode: "paper" | "live" | "practice";
  unit: Unit;
  equity: number | null;
  dayPnl: number | null;
  cash: number | null;
  positions: LivePosition[];
  error?: string;
  updated: string;
}
export type OfficeEvent =
  | { type: "say"; t: string; agent: AgentId; text: string }
  | { type: "status"; t: string; agent: AgentId; status: AgentStatus; note?: string }
  | { type: "ticket"; t: string; ticket: Ticket }
  | { type: "trade"; t: string; trade: LiveTrade }
  | { type: "accounts"; t: string; accounts: LiveAccount[] };
export interface Snapshot {
  type: "snapshot";
  t: string;
  mode: "paper" | "live";
  approver: Approver;
  events: OfficeEvent[];
  accounts?: LiveAccount[]; // missing on bots older than the Live tab
}

export interface AgentInfo { id: AgentId; role: string; icon: string; room: string; x: number; y: number; blurb: string }

// x/y are percentages of the office floor.
export const AGENTS: AgentInfo[] = [
  { id: "scout", role: "Market Scout", icon: "🔭", room: "research", x: 13, y: 24, blurb: "Watches stocks and crypto for EMA signals. Can't trade." },
  { id: "news", role: "News Analyst", icon: "📰", room: "research", x: 13, y: 52, blurb: "Scores headlines and confirms them with price moves." },
  { id: "pump", role: "Pump Scout", icon: "🚀", room: "research", x: 13, y: 80, blurb: "Hunts busy pump.fun coins with its own small budget." },
  { id: "analyst", role: "Analyst", icon: "📊", room: "floor", x: 38, y: 24, blurb: "Turns a signal into a ticket: size, stop, target, reason." },
  { id: "headtrader", role: "Head Trader", icon: "🧑‍💼", room: "floor", x: 56, y: 24, blurb: "Approves or rejects tickets. Cools off after losses." },
  { id: "risk", role: "Risk Officer", icon: "🛡️", room: "floor", x: 56, y: 62, blurb: "risk.ts. Plain code, final veto. Nobody overrules it." },
  { id: "options", role: "Options Desk", icon: "🎯", room: "floor", x: 38, y: 66, blurb: "Paper options on confirmed news, separate account." },
  { id: "ceo", role: "CEO", icon: "👑", room: "suite", x: 77, y: 24, blurb: "kendry. Signs off on live trades until Kenai takes them over." },
  { id: "kenai", role: "Kenai, Chief of Staff", icon: "🧭", room: "suite", x: 92, y: 24, blurb: "Runs the day, gives the final sign-off on trades, sends the daily memo." },
  { id: "execution", role: "Execution Desk", icon: "⚡", room: "back", x: 77, y: 70, blurb: "The only desk that places orders, and only fully stamped tickets." },
  { id: "auditor", role: "Auditor", icon: "📒", room: "back", x: 92, y: 70, blurb: "Writes every ticket and decision to the vault." },
];
export const AGENT = Object.fromEntries(AGENTS.map((a) => [a.id, a])) as Record<AgentId, AgentInfo>;
export const CHAIN: AgentId[] = ["scout", "analyst", "headtrader", "risk", "kenai", "execution", "auditor"];

export const OFFICE_URL = (import.meta.env.VITE_OFFICE_URL as string | undefined) || "http://127.0.0.1:8787";

/** Connects to the bot's office stream. onDown fires if the bot isn't reachable. */
export function connectOffice(
  onSnapshot: (s: Snapshot) => void,
  onEvent: (e: OfficeEvent) => void,
  onDown: () => void,
): () => void {
  const es = new EventSource(`${OFFICE_URL}/events`);
  let opened = false;
  es.onopen = () => (opened = true);
  es.onmessage = (m) => {
    const data = JSON.parse(m.data) as Snapshot | OfficeEvent;
    if (data.type === "snapshot") onSnapshot(data);
    else onEvent(data);
  };
  es.onerror = () => {
    // EventSource retries by itself after a drop; give up only if it never connected.
    if (!opened) {
      es.close();
      onDown();
    }
  };
  return () => es.close();
}

export async function sendCeoDecision(id: number, decision: "approve" | "veto"): Promise<boolean> {
  const r = await fetch(`${OFFICE_URL}/ceo`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, decision }),
  });
  return r.ok;
}

// ---------- Demo: a fake trading day so the office runs without the bot ----------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
const DEMO_SYMBOLS: [string, number][] = [["SPY", 598.4], ["QQQ", 521.7], ["BTC/USD", 104250], ["ETH/USD", 3890], ["SOL/USD", 212.5]];
const HEADLINES = [
  "NVDA: \"beats estimates, raises guidance\" (score 4, stock +2.1%, confirmed)",
  "TSLA: \"recall of 40k vehicles\" (score -3, stock -0.4%, not confirmed)",
  "AAPL: \"announces $90B buyback\" (score 3, stock +1.3%, confirmed)",
  "AMD: \"downgraded to neutral\" (score -2, below threshold)",
];
const PUMP = [
  "Scanned 40 busy coins: 2 pass the buyer and volume filters.",
  "Skipped a coin: buy/sell ratio 0.9, sellers in control.",
  "Practice buy 0.01 SOL of a coin with 52 buyers in 5m.",
  "Trailing stop sold a coin at +18%.",
];

export interface Demo {
  stop(): void;
  decide(id: number, ok: boolean): void;
}

/** Runs a scripted, randomized paper day where Kenai gives the final sign-off. */
export function startDemo(emit: (e: OfficeEvent) => void): Demo {
  let stopped = false;
  let id = 100;
  const waiting = new Map<number, (ok: boolean | null) => void>();
  const now = () => new Date().toISOString();
  const say = (agent: AgentId, text: string) => emit({ type: "say", t: now(), agent, text });
  const status = (agent: AgentId, s: AgentStatus, note?: string) => emit({ type: "status", t: now(), agent, status: s, note });
  const push = (t: Ticket, agent: AgentId, text: string) => {
    say(agent, text);
    emit({ type: "ticket", t: now(), ticket: structuredClone(t) });
  };
  const step = (ms = 1800) => sleep(ms + Math.random() * 600);

  async function oneTicket() {
    const [symbol, base] = pick(DEMO_SYMBOLS);
    const price = +(base * (1 + (Math.random() - 0.5) / 100)).toFixed(2);
    const qty = +((10 + Math.random() * 4) / price).toFixed(symbol.includes("/") ? 6 : 4);
    const t: Ticket = {
      id: ++id, symbol, side: "buy", qty, price, notional: qty * price,
      stop: price * 0.99, target: price * 1.02, reason: "EMA crossed up.", desk: "analyst",
      stamps: [], state: "open", approver: "kenai", createdAt: now(),
    };
    const stamp = (agent: AgentId, ok: boolean, note: string) => t.stamps.push({ agent, ok, note, t: now() });
    const reject = (agent: AgentId, note: string) => {
      stamp(agent, false, note);
      t.state = "rejected";
      push(t, agent, `Rejected #${t.id}: ${note}.`);
      status(agent, "idle");
    };

    status("scout", "working", "signal!");
    say("scout", `${symbol}: 9-bar EMA crossed above the 21-bar EMA. Passing it to the Analyst.`);
    await step(1200);
    status("scout", "working", "watching SPY, QQQ, BTC/USD, ETH/USD, SOL/USD");
    status("analyst", "working", `sizing ${symbol}`);
    await step(1400);
    push(t, "analyst", `Ticket #${t.id}: buy ${qty} ${symbol} ~$${t.notional.toFixed(2)}, stop $${t.stop.toFixed(2)}, target $${t.target.toFixed(2)}. ${t.reason}`);
    status("analyst", "idle");
    t.desk = "headtrader";
    status("headtrader", "working", `reviewing #${t.id}`);
    emit({ type: "ticket", t: now(), ticket: structuredClone(t) });
    await step();
    if (Math.random() < 0.15) return reject("headtrader", `just traded ${symbol}, waiting 18 more min`);
    stamp("headtrader", true, "setup looks clean");
    t.desk = "risk";
    push(t, "headtrader", `Approved #${t.id}: setup looks clean. Sending to Risk.`);
    status("headtrader", "idle");
    status("risk", "working", `checking #${t.id}`);
    await step();
    if (Math.random() < 0.15) return reject("risk", "max trades for today reached");
    const atRisk = `$${(t.notional / 100).toFixed(2)} at risk, within limits`;
    stamp("risk", true, atRisk);
    status("risk", "idle", "desk open");
    t.desk = "kenai";
    push(t, "risk", `Cleared #${t.id}: ${atRisk}. Sending to Kenai for sign-off.`);
    status("kenai", "working", `reviewing #${t.id}`);
    await step(1400);
    status("kenai", "idle");
    if (Math.random() < 0.12) return reject("kenai", "2 trades in the last hour, slowing down");
    stamp("kenai", true, `Kenai approved: ${symbol} fits today's plan`);
    t.desk = "execution";
    push(t, "kenai", `Approved #${t.id}: ${symbol} fits today's plan. Sending to Execution.`);
    t.state = "approved";
    status("execution", "working", `placing #${t.id}`);
    await step(1400);
    const fill = `${qty} @ $${(price * (1 + (Math.random() - 0.5) / 500)).toFixed(2)}`;
    stamp("execution", true, fill);
    t.state = "filled";
    t.desk = "auditor";
    push(t, "execution", `🟢 Bought ${fill}. Filled #${t.id}.`);
    status("execution", "idle");
    status("auditor", "working", "writing");
    await step(1000);
    say("auditor", `Logged ticket #${t.id} (filled) to the vault.`);
    status("auditor", "idle");
  }

  (async () => {
    say("kenai", "Good morning, CEO. KenAI is open (demo). I'm signing off on trades today.");
    status("scout", "working", "watching SPY, QQQ, BTC/USD, ETH/USD, SOL/USD");
    status("news", "working", "reading headlines");
    status("pump", "working", "hunting pump.fun (practice)");
    status("risk", "idle", "desk open");
    for (let n = 0; !stopped; n++) {
      await step(2500);
      if (stopped) break;
      if (Math.random() < 0.5) say("news", `📰 ${pick(HEADLINES)}`);
      else say("pump", pick(PUMP));
      await step(2000);
      if (stopped) break;
      await oneTicket();
      if (n % 4 === 3) say("kenai", `Standup: ${n + 1} tickets so far in this demo.`);
    }
  })();

  return {
    stop() {
      stopped = true;
      for (const r of waiting.values()) r(false);
    },
    decide(ticketId, ok) {
      waiting.get(ticketId)?.(ok);
    },
  };
}
