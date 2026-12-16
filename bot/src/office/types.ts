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

export type OfficeEvent =
  | { type: "say"; t: string; agent: AgentId; text: string }
  | { type: "status"; t: string; agent: AgentId; status: AgentStatus; note?: string }
  | { type: "ticket"; t: string; ticket: Ticket };

/** First message on every stream connection: recent history so the floor fills in at once. */
export interface Snapshot {
  type: "snapshot";
  t: string;
  mode: "paper" | "live";
  approver: Approver; // who signs off on trades in this mode
  events: OfficeEvent[];
}
