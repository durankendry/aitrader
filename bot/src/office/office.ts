// The KenAI office: keeps what every agent is doing, streams it to the dashboard's Office tab
// (Server-Sent Events on 127.0.0.1 only) and takes the CEO's approve/veto from the dashboard.
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { Review } from "./chain.ts";
import type { AgentId, AgentStatus, OfficeEvent, Snapshot, Ticket } from "./types.ts";

export interface OfficeConfig {
  enabled: boolean;
  port: number;
  origins: string[]; // dashboard pages allowed to read the stream and send CEO decisions
  ceoPaper: boolean; // also ask the CEO on paper trades (live trades always ask)
  ceoTimeoutSec: number; // no answer in time = veto
  dir: string | null; // where the Auditor writes the daily office log (Obsidian)
}

export function officeConfigFromEnv(): OfficeConfig {
  const vault = "D:\\obsid\\Kenai Vault";
  const dirEnv = process.env.OFFICE_DIR || "";
  return {
    enabled: (process.env.OFFICE_ENABLED || "yes").toLowerCase() === "yes",
    port: Number(process.env.OFFICE_PORT) || 8787,
    origins: (process.env.OFFICE_ORIGINS || "http://localhost:5173,http://127.0.0.1:5173")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    ceoPaper: (process.env.OFFICE_CEO_PAPER || "no").toLowerCase() === "yes",
    ceoTimeoutSec: Number(process.env.OFFICE_CEO_TIMEOUT_SEC) || 120,
    dir: dirEnv.toLowerCase() === "off" ? null : dirEnv || (existsSync(vault) ? join(vault, "AIBotTrader", "Office") : null),
  };
}

const HISTORY = 300;

export class Office {
  private history: OfficeEvent[] = [];
  private clients = new Set<ServerResponse>();
  private pending = new Map<number, (r: Review) => void>();
  private lastStatus = new Map<AgentId, string>();
  private nextId = 1;
  private statsDay = "";
  readonly today = { tickets: 0, filled: 0, rejected: 0 };

  constructor(
    readonly cfg: OfficeConfig,
    readonly mode: "paper" | "live",
  ) {}

  /** New ticket number; also counts it for today's standup. */
  ticketId() {
    this.rollDay();
    this.today.tickets++;
    return this.nextId++;
  }

  private rollDay() {
    const day = new Date().toLocaleDateString("en-CA");
    if (day === this.statsDay) return;
    this.statsDay = day;
    Object.assign(this.today, { tickets: 0, filled: 0, rejected: 0 });
  }

  /** One line for the Chief of Staff's standup and the close summary. */
  standup() {
    this.rollDay();
    const { tickets, filled, rejected } = this.today;
    return `${tickets} ticket(s) today: ${filled} filled, ${rejected} rejected.`;
  }

  /** Live trades always need the CEO. Paper only when OFFICE_CEO_PAPER=yes. */
  get ceoRequired() {
    return this.mode === "live" || this.cfg.ceoPaper;
  }

  say(agent: AgentId, text: string) {
    this.push({ type: "say", t: new Date().toISOString(), agent, text });
  }

  /** Sets an agent's status. Repeats of the same status and note are dropped. */
  status(agent: AgentId, status: AgentStatus, note?: string) {
    const key = `${status}|${note ?? ""}`;
    if (this.lastStatus.get(agent) === key) return;
    this.lastStatus.set(agent, key);
    this.push({ type: "status", t: new Date().toISOString(), agent, status, note });
  }

  ticket(t: Ticket, agent: AgentId, text: string) {
    this.say(agent, text);
    this.push({ type: "ticket", t: new Date().toISOString(), ticket: structuredClone(t) });
    if (t.state === "filled") this.today.filled++;
    if (t.state === "rejected") this.today.rejected++;
    if (t.state === "filled" || t.state === "rejected" || t.state === "failed") this.audit(t);
  }

  /** Waits for kendry's decision from Telegram or the dashboard. Silence = veto. */
  askCeo(t: Ticket): Promise<Review> {
    this.status("ceo", "waiting", `Ticket #${t.id} needs you`);
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.decide(t.id, false, "no answer in time"), this.cfg.ceoTimeoutSec * 1000);
      this.pending.set(t.id, (r) => {
        clearTimeout(timer);
        this.status("ceo", "idle");
        resolve(r);
      });
    });
  }

  /** Returns false when there is no ticket waiting with that id. */
  decide(id: number, ok: boolean, via: string): boolean {
    const resolve = this.pending.get(id);
    if (!resolve) return false;
    this.pending.delete(id);
    resolve({ ok, note: ok ? `CEO approved (${via})` : `CEO vetoed (${via})` });
    return true;
  }

  get waitingIds() {
    return [...this.pending.keys()];
  }

  private push(e: OfficeEvent) {
    this.history.push(e);
    if (this.history.length > HISTORY) this.history.shift();
    const line = `data: ${JSON.stringify(e)}\n\n`;
    for (const c of this.clients) c.write(line);
  }

  /** Auditor: one line per finished ticket in the vault's daily office note. */
  private audit(t: Ticket) {
    const stamps = t.stamps.map((s) => `${s.agent} ${s.ok ? "✅" : "❌"} ${s.note}`).join(" · ");
    this.say("auditor", `Logged ticket #${t.id} (${t.state}).`);
    if (!this.cfg.dir) return;
    try {
      mkdirSync(this.cfg.dir, { recursive: true });
      const day = new Date().toLocaleDateString("en-CA");
      const file = join(this.cfg.dir, `${day} KenAI Office.md`);
      if (!existsSync(file)) {
        appendFileSync(file, `---\ntags: [kenai/office]\ndate: ${day}\n---\n# KenAI office log ${day}\n\n| Time | # | Ticket | Result | Desks |\n|---|---|---|---|---|\n`);
      }
      const time = new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      const cell = (s: string) => s.replace(/\|/g, "/").replace(/\n/g, " ");
      appendFileSync(
        file,
        `| ${time} | ${t.id} | ${t.side} ${t.qty} ${t.symbol} ~$${t.notional.toFixed(2)} | ${t.state} | ${cell(stamps)} |\n`,
      );
    } catch (e) {
      console.log(`Office log write failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  /** Starts the local stream server for the dashboard. */
  listen() {
    if (!this.cfg.enabled) return;
    const server = createServer((req, res) => this.handle(req, res));
    server.on("error", (e) => console.log(`Office stream off: ${e.message}`));
    server.listen(this.cfg.port, "127.0.0.1", () =>
      console.log(`🏢 KenAI office streaming on http://127.0.0.1:${this.cfg.port}/events`),
    );
    // Keep proxies and browsers from closing idle streams.
    setInterval(() => {
      for (const c of this.clients) c.write(": ping\n\n");
    }, 25_000).unref();
  }

  private cors(req: IncomingMessage, res: ServerResponse): boolean {
    const origin = req.headers.origin;
    if (!origin) return true; // same-machine tools like curl
    if (!this.cfg.origins.includes(origin)) return false;
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return true;
  }

  private handle(req: IncomingMessage, res: ServerResponse) {
    if (!this.cors(req, res)) {
      res.writeHead(403).end("origin not allowed");
      return;
    }
    const path = (req.url || "/").split("?")[0];
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }
    if (req.method === "GET" && path === "/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      const snap: Snapshot = {
        type: "snapshot",
        t: new Date().toISOString(),
        mode: this.mode,
        ceoPaper: this.cfg.ceoPaper,
        events: this.history,
      };
      res.write(`data: ${JSON.stringify(snap)}\n\n`);
      this.clients.add(res);
      req.on("close", () => this.clients.delete(res));
      return;
    }
    if (req.method === "POST" && path === "/ceo") {
      // JSON only: a plain cross-site form cannot send this without passing the origin check above.
      if (!String(req.headers["content-type"] || "").startsWith("application/json")) {
        res.writeHead(415).end("send JSON");
        return;
      }
      let body = "";
      req.on("data", (c) => {
        body += c;
        if (body.length > 1000) req.destroy();
      });
      req.on("end", () => {
        try {
          const { id, decision } = JSON.parse(body) as { id: number; decision: string };
          if (decision !== "approve" && decision !== "veto") throw new Error("decision must be approve or veto");
          const done = this.decide(Number(id), decision === "approve", "dashboard");
          res.writeHead(done ? 200 : 404, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: done }));
        } catch (e) {
          res.writeHead(400).end(e instanceof Error ? e.message : "bad request");
        }
      });
      return;
    }
    res.writeHead(404).end("not found");
  }
}
