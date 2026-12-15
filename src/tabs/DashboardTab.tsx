import { useCallback, useEffect, useState } from "react";
import Sparkline from "../components/Sparkline";
import { formatCompact, formatPct, formatUsd, getChart, getMarkets, type Market, type Range } from "../lib/market";
import { getPhantom } from "../lib/phantom";
import { getSolBalance } from "../lib/solana";

const REFRESH_MS = 60_000;
const RANGES: { id: Range; label: string }[] = [
  { id: "1", label: "24H" },
  { id: "7", label: "7D" },
  { id: "30", label: "30D" },
  { id: "90", label: "90D" },
];

export default function DashboardTab() {
  const [markets, setMarkets] = useState<Market[]>([]);
  const [updated, setUpdated] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState("solana");
  const [range, setRange] = useState<Range>("7");
  const [chart, setChart] = useState<[number, number][]>([]);
  const [chartLoading, setChartLoading] = useState(false);
  const [solBalance, setSolBalance] = useState<number | null>(null);

  const loadMarkets = useCallback(async () => {
    try {
      setMarkets(await getMarkets());
      setUpdated(new Date());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    loadMarkets();
    const t = setInterval(loadMarkets, REFRESH_MS);
    return () => clearInterval(t);
  }, [loadMarkets]);

  useEffect(() => {
    let cancelled = false;
    setChartLoading(true);
    getChart(selected, range)
      .then((p) => !cancelled && setChart(p))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => !cancelled && setChartLoading(false));
    return () => {
      cancelled = true;
    };
  }, [selected, range]);

  // If the user already approved this site in Phantom, show their SOL holdings without prompting.
  useEffect(() => {
    const phantom = getPhantom();
    if (!phantom) return;
    phantom
      .connect({ onlyIfTrusted: true })
      .then(({ publicKey }) => getSolBalance(publicKey.toString()))
      .then(setSolBalance)
      .catch(() => {});
  }, []);

  const current = markets.find((m) => m.id === selected);
  const sol = markets.find((m) => m.id === "solana");
  const prices = chart.map(([, p]) => p);
  const rangeChange = prices.length > 1 ? ((prices[prices.length - 1] - prices[0]) / prices[0]) * 100 : null;
  const rangeHigh = prices.length ? Math.max(...prices) : null;
  const rangeLow = prices.length ? Math.min(...prices) : null;

  return (
    <div className="dashboard">
      <div className="row status">
        <span className="muted small">
          {updated ? `Updated ${updated.toLocaleTimeString()} · refreshes every minute` : "Loading prices…"}
        </span>
        <button className="link" onClick={loadMarkets}>
          Refresh
        </button>
      </div>
      {error && <p className="error small">{error}</p>}

      <div className="tickers">
        {markets.map((m) => (
          <button
            key={m.id}
            className={m.id === selected ? "ticker active" : "ticker"}
            onClick={() => setSelected(m.id)}
          >
            <div className="ticker-head">
              <img src={m.image} alt="" width={18} height={18} />
              <span className="sym">{m.symbol}</span>
              <span className={(m.change24h ?? 0) >= 0 ? "chg up" : "chg down"}>{formatPct(m.change24h)}</span>
            </div>
            <div className="ticker-price">{formatUsd(m.price)}</div>
            <Sparkline data={m.sparkline} height={28} />
          </button>
        ))}
      </div>

      <section className="card">
        <div className="row">
          <div>
            <h2 className="chart-title">
              {current?.name ?? selected} <span className="muted">{current?.symbol}</span>
            </h2>
            <div className="chart-price">
              {formatUsd(current?.price)}{" "}
              <span className={(rangeChange ?? 0) >= 0 ? "chg up" : "chg down"}>{formatPct(rangeChange)}</span>
            </div>
          </div>
          <div className="seg">
            {RANGES.map((r) => (
              <button key={r.id} className={r.id === range ? "active" : ""} onClick={() => setRange(r.id)}>
                {r.label}
              </button>
            ))}
          </div>
        </div>
        <div className={chartLoading ? "chart loading" : "chart"}>
          <Sparkline data={prices} width={800} height={240} fill />
        </div>
        <div className="stats">
          <Stat label="Range high" value={formatUsd(rangeHigh)} />
          <Stat label="Range low" value={formatUsd(rangeLow)} />
          <Stat label="24h volume" value={formatCompact(current?.volume24h)} />
          <Stat label="Market cap" value={formatCompact(current?.marketCap)} />
        </div>
      </section>

      {solBalance != null && sol && (
        <section className="card">
          <h3>Your SOL</h3>
          <div className="row">
            <span className="balance">
              {solBalance.toLocaleString(undefined, { maximumFractionDigits: 4 })} <span>SOL</span>
            </span>
            <span className="balance">{formatUsd(solBalance * sol.price)}</span>
          </div>
        </section>
      )}

      <p className="muted small">Market data: CoinGecko. Prices are informational, not trading advice.</p>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <div className="muted small">{label}</div>
      <div>{value}</div>
    </div>
  );
}
