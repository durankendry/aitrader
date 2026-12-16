import { useEffect, useReducer, useRef, useState } from "react";
import {
  AGENT,
  AGENTS,
  CHAIN,
  connectOffice,
  sendCeoDecision,
  startDemo,
  type AgentId,
  type AgentStatus,
  type Demo,
  type OfficeEvent,
  type Ticket,
} from "../lib/office";
import { BotOffBanner, DemoStripe } from "../components/BotOffBanner";

interface State {
  feed: Extract<OfficeEvent, { type: "say" }>[];
  status: Partial<Record<AgentId, { status: AgentStatus; note?: string }>>;
  bubble: Partial<Record<AgentId, { text: string; at: number }>>;
  tickets: Record<number, Ticket & { seenAt: number }>;
}
const empty: State = { feed: [], status: {}, bubble: {}, tickets: {} };

type Action = { kind: "reset" } | { kind: "events"; events: OfficeEvent[]; live: boolean };

function reduce(s: State, a: Action): State {
  if (a.kind === "reset") return empty;
  const next: State = { feed: [...s.feed], status: { ...s.status }, bubble: { ...s.bubble }, tickets: { ...s.tickets } };
  for (const e of a.events) {
    const at = a.live ? Date.now() : Date.parse(e.t);
    if (e.type === "say") {
      next.feed.push(e);
      next.bubble[e.agent] = { text: e.text, at };
    } else if (e.type === "status") {
      next.status[e.agent] = { status: e.status, note: e.note };
    } else if (e.type === "ticket") {
      next.tickets[e.ticket.id] = { ...e.ticket, seenAt: at };
    } // trade and accounts events belong to the Live tab

  }
  next.feed = next.feed.slice(-150);
  const ids = Object.keys(next.tickets).map(Number).sort((x, y) => x - y);
  for (const id of ids.slice(0, Math.max(0, ids.length - 30))) delete next.tickets[id];
  return next;
}

const BUBBLE_MS = 7000;
const TICKET_LINGER_MS = 6000;
const time = (t: string) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export default function OfficeTab() {
  const [state, dispatch] = useReducer(reduce, empty);
  const [source, setSource] = useState<"connecting" | "live" | "off" | "demo">("connecting");
  const [mode, setMode] = useState<string>("");
  const [selected, setSelected] = useState<AgentId | null>(null);
  const [, tick] = useState(0);
  const demo = useRef<Demo | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Re-render every second so bubbles and finished tickets fade out on time.
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let active = true;
    dispatch({ kind: "reset" });
    setSource("connecting");
    const close = connectOffice(
      (snap) => {
        if (!active) return;
        setSource("live");
        setMode(`${snap.mode} account · ${snap.approver === "kenai" ? "Kenai signs off" : "you sign off"}`);
        dispatch({ kind: "reset" });
        dispatch({ kind: "events", events: snap.events, live: false });
      },
      (e) => active && dispatch({ kind: "events", events: [e], live: true }),
      () => {
        if (!active) return;
        // Bot is off: show that plainly. A demo only plays if kendry asks for it.
        setSource("off");
        setMode("");
      },
    );
    return () => {
      active = false;
      close();
    };
  }, [attempt]);

  // While the bot is off, look for it again every 15 seconds.
  useEffect(() => {
    if (source !== "off") return;
    const t = setTimeout(() => setAttempt((n) => n + 1), 15_000);
    return () => clearTimeout(t);
  }, [source, attempt]);

  // The fake demo day, only after pressing "Show a fake demo instead".
  useEffect(() => {
    if (source !== "demo") return;
    dispatch({ kind: "reset" });
    let on = true;
    demo.current = startDemo((e) => on && dispatch({ kind: "events", events: [e], live: true }));
    return () => {
      on = false;
      demo.current?.stop();
      demo.current = null;
    };
  }, [source]);

  const now = Date.now();
  const tickets = Object.values(state.tickets);
  const moving = tickets.filter((t) => t.state === "open" || t.state === "approved" || now - t.seenAt < TICKET_LINGER_MS);
  const inbox = tickets.filter((t) => t.desk === "ceo" && t.state === "open");
  const recent = tickets.sort((a, b) => b.id - a.id).slice(0, 8);
  const feed = selected ? state.feed.filter((e) => e.agent === selected) : state.feed;

  async function decide(t: Ticket, ok: boolean) {
    if (source === "demo") demo.current?.decide(t.id, ok);
    else if (!(await sendCeoDecision(t.id, ok ? "approve" : "veto").catch(() => false))) {
      alertless(`Ticket #${t.id} is no longer waiting.`);
    }
  }
  const [notice, setNotice] = useState("");
  const alertless = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(""), 4000);
  };

  return (
    <div className="office">
      <div className="card office-head">
        <div>
          <h2>KenAI headquarters</h2>
          <p className="muted small">
            Chain of command: {CHAIN.map((id) => AGENT[id].role.split(",")[0]).join(" → ")}. The Risk Officer is plain code and has the final veto.
          </p>
        </div>
        <div className="office-source">
          {source === "live" && <span className="pill live">● Connected · {mode}</span>}
          {source === "demo" && <span className="pill rejected">FAKE DEMO</span>}
          {source === "off" && <span className="pill rejected">● Bot off</span>}
          {source === "connecting" && <span className="pill">Connecting…</span>}
        </div>
      </div>
      {source === "off" && <BotOffBanner onRetry={() => setAttempt((n) => n + 1)} onDemo={() => setSource("demo")} />}
      {source === "demo" && <DemoStripe onStop={() => { setSource("connecting"); setAttempt((n) => n + 1); }} />}

      <div className="office-grid">
        <div className="floor" role="img" aria-label="Office floor with a desk for each agent">
          <div className="room research"><span>Research</span></div>
          <div className="room trading"><span>Trading floor</span></div>
          <div className="room suite"><span>Executive suite</span></div>
          <div className="room back"><span>Back office</span></div>

          {AGENTS.map((a) => {
            const st = state.status[a.id]?.status ?? "idle";
            const note = state.status[a.id]?.note;
            const b = state.bubble[a.id];
            const show = b && now - b.at < BUBBLE_MS;
            return (
              <button
                key={a.id}
                className={`desk ${st} ${selected === a.id ? "selected" : ""}`}
                style={{ left: `${a.x}%`, top: `${a.y}%` }}
                onClick={() => setSelected(selected === a.id ? null : a.id)}
                title={`${a.role}: ${a.blurb}${note ? `\nNow: ${note}` : ""}`}
              >
                {show && <span className={a.x > 85 ? "bubble right" : "bubble"}>{b.text}</span>}
                <span className="avatar">{a.icon}</span>
                <span className="desk-role">{a.role.split(",")[0]}</span>
                <span className="desk-note">{note ?? st}</span>
              </button>
            );
          })}

          {moving.map((t, i) => {
            const d = AGENT[t.desk];
            return (
              <div
                key={t.id}
                className={`ticket-token ${t.state}`}
                style={{ left: `calc(${d.x}% + ${18 + i * 6}px)`, top: `calc(${d.y}% - ${30 + i * 6}px)` }}
                title={`#${t.id} ${t.side} ${t.symbol}: ${t.state}`}
              >
                🧾<span>#{t.id}</span>
              </div>
            );
          })}
        </div>

        <aside className="office-side">
          <div className="card">
            <h3>CEO inbox</h3>
            {inbox.length === 0 && <p className="muted small">Nothing needs you right now.</p>}
            {inbox.map((t) => (
              <div key={t.id} className="inbox-item">
                <div>
                  <strong>#{t.id}</strong> buy {t.qty} {t.symbol} ~${t.notional.toFixed(2)}
                  <div className="muted small">
                    stop ${t.stop.toFixed(2)} · target ${t.target.toFixed(2)} · {t.stamps.map((s) => `${AGENT[s.agent].icon}${s.ok ? "✅" : "❌"}`).join(" ")}
                  </div>
                </div>
                <div className="actions">
                  <button className="button" onClick={() => decide(t, true)}>Approve</button>
                  <button className="button secondary" onClick={() => decide(t, false)}>Veto</button>
                </div>
              </div>
            ))}
            {notice && <p className="error small">{notice}</p>}
          </div>

          <div className="card feed-card">
            <div className="row">
              <h3>{selected ? AGENT[selected].role : "Office chatter"}</h3>
              {selected && <button className="link" onClick={() => setSelected(null)}>show all</button>}
            </div>
            <ol className="feed">
              {[...feed].reverse().slice(0, 60).map((e, i) => (
                <li key={`${e.t}-${i}`}>
                  <span className="feed-who">{AGENT[e.agent]?.icon} {AGENT[e.agent]?.role.split(",")[0]}</span>
                  <span className="muted small"> {time(e.t)}</span>
                  <div>{e.text}</div>
                </li>
              ))}
              {feed.length === 0 && <li className="muted small">Quiet so far.</li>}
            </ol>
          </div>
        </aside>
      </div>

      <div className="card">
        <h3>Recent tickets</h3>
        {recent.length === 0 ? (
          <p className="muted small">No tickets yet. A ticket starts when the Scout spots a signal.</p>
        ) : (
          <table>
            <thead>
              <tr><th>#</th><th>Ticket</th><th>Stamps</th><th>Result</th></tr>
            </thead>
            <tbody>
              {recent.map((t) => (
                <tr key={t.id}>
                  <td>{t.id}</td>
                  <td>{t.side} {t.qty} {t.symbol} <span className="muted small">~${t.notional.toFixed(2)}</span></td>
                  <td className="small">
                    {t.stamps.map((s, i) => (
                      <span key={i} title={s.note} className={s.ok ? "ok" : "error"}>{AGENT[s.agent].icon}{s.ok ? "✓" : "✗"} </span>
                    ))}
                    {t.stamps.length > 0 && <span className="muted"> {t.stamps[t.stamps.length - 1].note}</span>}
                  </td>
                  <td><span className={`pill ${t.state}`}>{t.state === "open" ? `at ${AGENT[t.desk].role.split(",")[0]}` : t.state}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
