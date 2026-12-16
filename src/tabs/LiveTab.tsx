// Live: one screen for everything the bots are doing right now. Trades from every bot, open
// positions, P&L, every account balance, the Phantom wallet and the KenAI office chain.
// Read-only by design: it only listens to the bot's local stream and reads public chain data.
// No keys, no orders, no signing; approvals stay in the KenAI Office tab and Telegram.
import { useEffect, useReducer, useRef, useState } from "react";
import {
  AGENT,
  connectOffice,
  startDemo,
  type BotId,
  type Demo,
  type LiveAccount,
  type LiveTrade,
  type OfficeEvent,
  type Ticket,
} from "../lib/office";
import { BOT, BOTS, money, startLiveDemo, tone, type LiveDemo } from "../lib/live";
import { getPhantom } from "../lib/phantom";
import { BotOffBanner, DemoStripe } from "../components/BotOffBanner";
import { getSolBalance, shorten, solscanAccount } from "../lib/solana";

type TradeEvent = LiveTrade & { t: string; id: number; fresh: boolean };
type SayEvent = Extract<OfficeEvent, { type: "say" }>;

interface State {
  trades: TradeEvent[];
  says: SayEvent[];
  tickets: Record<number, Ticket>;
  accounts: LiveAccount[];
  nextId: number;
}
const empty: State = { trades: [], says: [], tickets: {}, accounts: [], nextId: 1 };

type Action =
  | { kind: "reset"; accounts?: LiveAccount[] }
  | { kind: "events"; events: OfficeEvent[]; fresh: boolean };

function reduce(s: State, a: Action): State {
  if (a.kind === "reset") return { ...empty, accounts: a.accounts ?? [] };
  const next: State = { ...s, trades: [...s.trades], says: [...s.says], tickets: { ...s.tickets } };
  for (const e of a.events) {
    if (e.type === "trade") next.trades.push({ ...e.trade, t: e.t, id: next.nextId++, fresh: a.fresh });
    else if (e.type === "accounts") next.accounts = e.accounts;
    else if (e.type === "say") next.says.push(e);
    else if (e.type === "ticket") next.tickets[e.ticket.id] = e.ticket;
  }
  next.trades = next.trades.slice(-200);
  next.says = next.says.slice(-120);
  const ids = Object.keys(next.tickets).map(Number).sort((x, y) => x - y);
  for (const id of ids.slice(0, Math.max(0, ids.length - 30))) delete next.tickets[id];
  return next;
}

const time = (t: string) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const isToday = (t: string) => new Date(t).toDateString() === new Date().toDateString();

export default function LiveTab() {
  const [state, dispatch] = useReducer(reduce, empty);
  const [source, setSource] = useState<"connecting" | "live" | "off" | "demo">("connecting");
  const [mode, setMode] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [focus, setFocus] = useState<BotId | null>(null);
  const demos = useRef<{ office: Demo | null; live: LiveDemo | null }>({ office: null, live: null });

  useEffect(() => {
    let active = true;
    dispatch({ kind: "reset" });
    setSource("connecting");
    const close = connectOffice(
      (snap) => {
        if (!active) return;
        setSource("live");
        setMode(snap.mode);
        dispatch({ kind: "reset", accounts: snap.accounts });
        dispatch({ kind: "events", events: snap.events, fresh: false });
      },
      (e) => active && dispatch({ kind: "events", events: [e], fresh: true }),
      () => {
        if (!active) return;
        // Bot is off: say so. Fake data only plays if kendry asks for the demo.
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

  useEffect(() => {
    if (source !== "demo") return;
    dispatch({ kind: "reset" });
    let on = true;
    const emit = (e: OfficeEvent) => on && dispatch({ kind: "events", events: [e], fresh: true });
    demos.current = { office: startDemo(emit), live: startLiveDemo(emit) };
    return () => {
      on = false;
      demos.current.office?.stop();
      demos.current.live?.stop();
      demos.current = { office: null, live: null };
    };
  }, [source]);

  const { accounts, trades } = state;
  const positions = accounts.flatMap((a) => a.positions);
  const todayTrades = trades.filter((t) => isToday(t.t));
  const sumDay = (unit: "$" | "SOL") =>
    accounts.filter((a) => a.unit === unit && a.dayPnl != null).reduce((x, a) => x + (a.dayPnl ?? 0), 0);
  const hasUnit = (unit: "$" | "SOL") => accounts.some((a) => a.unit === unit && a.dayPnl != null);
  const waiting = Object.values(state.tickets).filter((t) => t.desk === "ceo" && t.state === "open");
  const tape = (focus ? trades.filter((t) => t.bot === focus) : trades).slice().reverse();
  const shownPositions = focus ? positions.filter((p) => p.bot === focus) : positions;

  return (
    <div className="live">
      <section className="live-hero">
        <div>
          <span className="eyebrow">KenAI · live floor</span>
          <h2>Every bot, every trade, live.</h2>
          <p className="live-sub">Read-only. Nothing here can place an order or sign anything.</p>
        </div>
        <div className="live-conn">
          {source === "live" && <span className="chip dark">● Live · {mode} account</span>}
          {source === "connecting" && <span className="chip">Connecting…</span>}
          {source === "off" && <span className="chip off">● Bot off</span>}
          {source === "demo" && <span className="chip off">FAKE DEMO</span>}
        </div>
      </section>
      {source === "off" && <BotOffBanner onRetry={() => setAttempt((n) => n + 1)} onDemo={() => setSource("demo")} />}
      {source === "demo" && <DemoStripe onStop={() => { setSource("connecting"); setAttempt((n) => n + 1); }} />}

      {waiting.map((t) => (
        <div key={t.id} className="hand" role="alert">
          <span className="hand-icon">✋</span>
          <div>
            <strong>Ticket #{t.id} needs your sign-off.</strong> Buy {t.qty} {t.symbol} ~{money(t.notional, "$")}, stop {money(t.stop, "$")}.
            <div className="small">Answer in the KenAI Office tab or with /approve {t.id} · /veto {t.id} in Telegram. No answer = veto.</div>
          </div>
        </div>
      ))}

      <section className="kpis">
        <Kpi label="Today's P&L ($)" value={hasUnit("$") ? money(sumDay("$"), "$", true) : "–"} cls={tone(sumDay("$"))} hint="All Alpaca accounts" />
        <Kpi label="Today's P&L (SOL)" value={hasUnit("SOL") ? money(sumDay("SOL"), "SOL", true) : "–"} cls={tone(sumDay("SOL"))} hint="pump.fun wallet" />
        <Kpi label="Open positions" value={String(positions.length)} hint={`${new Set(positions.map((p) => p.bot)).size} bots holding`} />
        <Kpi label="Trades today" value={String(todayTrades.length)} hint={`${todayTrades.filter((t) => t.action === "close").length} closed`} />
      </section>

      <section className="stage" aria-label="A desk for each bot">
        <div className="stage-glow" />
        {BOTS.map((b) => {
          const mine = trades.filter((t) => t.bot === b.id);
          const held = positions.filter((p) => p.bot === b.id);
          const unit = b.id === "pump" ? "SOL" : "$";
          const realized = mine.filter((t) => t.action === "close" && isToday(t.t)).reduce((x, t) => x + (t.pnl ?? 0), 0);
          const unreal = held.reduce((x, p) => x + (p.pnl ?? 0), 0);
          const acct = accounts.find((a) => a.id === b.account);
          const busy = mine.some((t) => t.fresh && Date.now() - Date.parse(t.t) < 15_000);
          const state = acct?.error ? "err" : held.length ? "holding" : acct ? "watching" : "off";
          return (
            <button key={b.id} className={`bot-desk ${focus === b.id ? "focused" : ""}`} onClick={() => setFocus(focus === b.id ? null : b.id)} title={b.blurb}>
              <div className="glass-stack">
                {mine.slice(-3).reverse().map((t, i) => (
                  <div key={t.id} className={`glass-card ${i === 0 && t.fresh ? "rise" : ""}`} style={{ opacity: 1 - i * 0.28 }}>
                    <span className="glass-label">{t.action === "open" ? "Opened" : "Closed"} · {time(t.t)}</span>
                    <span className="glass-main">{t.symbol}</span>
                    {t.action === "close" ? <span className={`glass-pnl ${tone(t.pnl)}`}>{money(t.pnl, t.unit, true)}</span> : <span className="glass-pnl">{t.size}</span>}
                  </div>
                ))}
                {mine.length === 0 && <div className="glass-card ghost"><span className="glass-label">No trades yet</span></div>}
              </div>
              <div className={`avatar-disc ${busy ? "busy" : ""}`}>
                <span>{b.icon}</span>
                <i className={`dot ${state}`} />
              </div>
              <div className="desk-top" />
              <div className="desk-name">{b.name}</div>
              <div className="desk-meta">
                {held.length} open · <span className={tone(realized + unreal)}>{money(realized + unreal, unit, true)}</span>
              </div>
            </button>
          );
        })}
      </section>
      {focus && (
        <p className="live-note">
          Showing {BOT[focus].name} only. <button className="linkish" onClick={() => setFocus(null)}>Show all bots</button>
        </p>
      )}

      <section className="live-grid">
        <div className="panel">
          <div className="panel-head"><span className="eyebrow">Accounts</span></div>
          {accounts.length === 0 && <p className="muted-d small">Waiting for the first balance read (every 15 seconds).</p>}
          <div className="acct-list">
            {accounts.map((a) => (
              <div key={a.id} className="acct">
                <div className="acct-top">
                  <span className="acct-label">{a.label}</span>
                  <span className={`chip tiny ${a.mode === "live" ? "warn" : ""}`}>{a.mode}</span>
                </div>
                <div className="acct-eq">{money(a.equity, a.unit)}</div>
                <div className="acct-row">
                  <span>Today <b className={tone(a.dayPnl)}>{money(a.dayPnl, a.unit, true)}</b></span>
                  <span>{a.kind === "alpaca" ? "Buying power" : "Free"} <b>{money(a.cash, a.unit)}</b></span>
                </div>
                {a.error && <div className="acct-err small">Couldn't refresh: {a.error}</div>}
              </div>
            ))}
            <PhantomCard />
          </div>
        </div>

        <div className="panel">
          <div className="panel-head"><span className="eyebrow">Open positions</span><span className="small muted-d">{shownPositions.length}</span></div>
          {shownPositions.length === 0 ? (
            <p className="muted-d small">Nothing open{focus ? ` on ${BOT[focus].name}` : ""}.</p>
          ) : (
            <table className="lt">
              <thead><tr><th>Bot</th><th>Symbol</th><th>Size</th><th className="num">Entry</th><th className="num">Now</th><th className="num">P&L</th></tr></thead>
              <tbody>
                {shownPositions.map((p) => (
                  <tr key={`${p.bot}|${p.symbol}`}>
                    <td>{BOT[p.bot]?.icon} {BOT[p.bot]?.name}</td>
                    <td>{p.link ? <a href={p.link} target="_blank" rel="noreferrer">{p.symbol}</a> : p.symbol}</td>
                    <td>{p.size}</td>
                    <td className="num">{p.unit === "SOL" ? p.entry?.toFixed(1) ?? "–" : money(p.entry, "$")}</td>
                    <td className="num">{p.unit === "SOL" ? p.price?.toFixed(1) ?? "–" : money(p.price, "$")}</td>
                    <td className={`num ${tone(p.pnl)}`}>{money(p.pnl, p.unit, true)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {shownPositions.some((p) => p.unit === "SOL") && <p className="small muted-d">pump.fun entry and now are market caps in SOL.</p>}
        </div>
      </section>

      <section className="live-grid">
        <div className="panel">
          <div className="panel-head"><span className="eyebrow">Trade tape · all bots</span><span className="small muted-d">{tape.length}</span></div>
          <ul className="tape">
            {tape.length === 0 && <li className="muted-d small">No trades since the bot started.</li>}
            {tape.slice(0, 60).map((t) => (
              <li key={t.id} className={t.fresh ? "slide" : ""}>
                <span className="tape-time">{time(t.t)}</span>
                <span className={`tape-act ${t.action}`}>{t.action === "open" ? "BUY" : "SELL"}</span>
                <span className="tape-bot">{BOT[t.bot]?.icon}</span>
                <span className="tape-sym">{t.link ? <a href={t.link} target="_blank" rel="noreferrer">{t.symbol}</a> : t.symbol}</span>
                <span className="tape-why">{t.reason}</span>
                <span className={`tape-pnl ${tone(t.pnl)}`}>{t.action === "close" ? money(t.pnl, t.unit, true) : t.size}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="panel">
          <div className="panel-head"><span className="eyebrow">KenAI chain of command</span></div>
          <ul className="tape chain">
            {state.says.length === 0 && <li className="muted-d small">Quiet so far.</li>}
            {state.says.slice().reverse().slice(0, 60).map((e, i) => (
              <li key={`${e.t}-${i}`}>
                <span className="tape-time">{time(e.t)}</span>
                <span className="tape-bot">{AGENT[e.agent]?.icon}</span>
                <span className="chain-text"><b>{AGENT[e.agent]?.role.split(",")[0]}</b> {e.text}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}

function Kpi({ label, value, hint, cls = "" }: { label: string; value: string; hint?: string; cls?: string }) {
  return (
    <div className="kpi">
      <span className="eyebrow">{label}</span>
      <span className={`kpi-value ${cls}`}>{value}</span>
      {hint && <span className="small muted-d">{hint}</span>}
    </div>
  );
}

/** Read-only Phantom balance: uses the public address only, and only if this site is already trusted (no popup). */
function PhantomCard() {
  const phantom = getPhantom();
  const [address, setAddress] = useState<string | null>(null);
  const [sol, setSol] = useState<number | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    phantom?.connect({ onlyIfTrusted: true }).then(({ publicKey }) => setAddress(publicKey.toString())).catch(() => {});
  }, [phantom]);

  useEffect(() => {
    if (!address) return;
    let on = true;
    const load = () =>
      getSolBalance(address)
        .then((b) => on && (setSol(b), setErr("")))
        .catch((e) => on && setErr(e instanceof Error ? e.message : String(e)));
    load();
    const t = setInterval(load, 30_000);
    return () => {
      on = false;
      clearInterval(t);
    };
  }, [address]);

  return (
    <div className="acct">
      <div className="acct-top">
        <span className="acct-label">Phantom wallet</span>
        <span className="chip tiny">view only</span>
      </div>
      {address ? (
        <>
          <div className="acct-eq">{money(sol, "SOL")}</div>
          <div className="acct-row">
            <a href={solscanAccount(address)} target="_blank" rel="noreferrer">{shorten(address)}</a>
            <span className="small muted-d">refreshes every 30s</span>
          </div>
          {err && <div className="acct-err small">{err}</div>}
        </>
      ) : (
        <div className="acct-row">
          <span className="small muted-d">{phantom ? "Not connected. Connect once in the Phantom Wallet tab." : "Phantom isn't installed in this browser."}</span>
        </div>
      )}
    </div>
  );
}
