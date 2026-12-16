// KenAI office: the shared shapes for agents, trade tickets and the live event stream.
// The dashboard keeps a copy of these in src/lib/office.ts.

export type AgentId =
  | "kenai" // Chief of Staff
  | "scout" // Market Scout (stocks + crypto signals)
  | "news" // News Analyst
  | "pump" // Pump Scout (pump.fun)
  | "options" // Options Desk (paper)
  | "analyst" // writes trade tickets
  | "headtrader" // approves or rejects tickets
  | "risk" // Risk Officer: risk.ts, plain code, final veto
  | "ceo" // kendry
  | "execution" // the only desk that places orders
  | "auditor"; // writes everything down

export type Approver = "kenai" | "ceo";
export type AgentStatus = "idle" | "working" | "waiting" | "blocked";

export interface Stamp {
  agent: AgentId;
  ok: boolean;
  note: string;
  t: string;
}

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
  desk: AgentId; // where the ticket is right now
  stamps: Stamp[];
  state: TicketState;
  approver: Approver; // who gives the final sign-off
  createdAt: string;
}

// ---------- Live feed: every bot's trades, positions and account balances (read-only) ----------

export type BotId = "stocks" | "eu" | "crypto" | "options" | "swing" | "pump";
export type Unit = "$" | "SOL";

/** A trade opening or closing, from any bot. Closes carry the realized P&L. */
export interface LiveTrade {
  bot: BotId;
  action: "open" | "close";
  symbol: string;
  size: string; // "0.025 sh", "0.0100 SOL", "1 contract"
  price: number | null; // fill price ($) or market cap in SOL (pump)
  pnl: number | null; // closes only
  unit: Unit;
  account: "paper" | "live" | "practice";
  reason: string;
  link?: string;
}

export interface LivePosition {
  bot: BotId;
  symbol: string;
  size: string;
  entry: number | null;
  price: number | null;
  pnl: number | null; // unrealized, in the account's unit
  unit: Unit;
  link?: string;
}

/** One money account: an Alpaca paper/live account or the pump.fun Solana wallet. */
export interface LiveAccount {
  id: "main" | "options" | "swing" | "pump";
  label: string;
  kind: "alpaca" | "solana";
  mode: "paper" | "live" | "practice";
  unit: Unit;
  equity: number | null; // account value (Alpaca equity, or the wallet's SOL balance)
  dayPnl: number | null;
  cash: number | null; // buying power for Alpaca, free SOL for the wallet
  positions: LivePosition[];
  error?: string; // set when this account couldn't be read this round
  updated: string;
}

export type OfficeEvent =
  | { type: "say"; t: string; agent: AgentId; text: string }
  | { type: "status"; t: string; agent: AgentId; status: AgentStatus; note?: string }
  | { type: "ticket"; t: string; ticket: Ticket }
  | { type: "trade"; t: string; trade: LiveTrade }
  | { type: "accounts"; t: string; accounts: LiveAccount[] };

/** First message on every stream connection: recent history so the floor fills in at once. */
export interface Snapshot {
  type: "snapshot";
  t: string;
  mode: "paper" | "live";
  approver: Approver; // who signs off on trades in this mode
  events: OfficeEvent[];
  accounts: LiveAccount[]; // latest balances and positions (not part of events, they refresh every few seconds)
}
