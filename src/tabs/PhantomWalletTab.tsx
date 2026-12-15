import { useCallback, useEffect, useState } from "react";
import { getPhantom, PHANTOM_DOWNLOAD_URL } from "../lib/phantom";
import {
  getRecentActivity,
  getSolBalance,
  getTokenBalances,
  RPC_URL,
  shorten,
  solscanAccount,
  solscanToken,
  solscanTx,
  type TokenBalance,
  type TxSummary,
} from "../lib/solana";

interface WalletData {
  sol: number;
  tokens: TokenBalance[];
  activity: TxSummary[];
}

export default function PhantomWalletTab() {
  const phantom = getPhantom();
  const [address, setAddress] = useState<string | null>(null);
  const [data, setData] = useState<WalletData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async (addr: string) => {
    setLoading(true);
    setError(null);
    try {
      const [sol, tokens, activity] = await Promise.all([
        getSolBalance(addr),
        getTokenBalances(addr),
        getRecentActivity(addr),
      ]);
      setData({ sol, tokens, activity });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  // Reconnect silently if the user already approved this site, and follow account switches.
  useEffect(() => {
    if (!phantom) return;
    phantom
      .connect({ onlyIfTrusted: true })
      .then(({ publicKey }) => setAddress(publicKey.toString()))
      .catch(() => {});
    const onAccountChanged = (pk?: { toString(): string } | null) => setAddress(pk ? pk.toString() : null);
    const onDisconnect = () => setAddress(null);
    phantom.on("accountChanged", onAccountChanged);
    phantom.on("disconnect", onDisconnect);
    return () => {
      phantom.removeListener?.("accountChanged", onAccountChanged as (...a: unknown[]) => void);
      phantom.removeListener?.("disconnect", onDisconnect);
    };
  }, [phantom]);

  useEffect(() => {
    if (address) load(address);
    else setData(null);
  }, [address, load]);

  const connect = async () => {
    if (!phantom) return;
    setError(null);
    try {
      const { publicKey } = await phantom.connect();
      setAddress(publicKey.toString());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Connection request was rejected.");
    }
  };

  const disconnect = async () => {
    await phantom?.disconnect();
    setAddress(null);
  };

  const copy = async () => {
    if (!address) return;
    await navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  if (!phantom) {
    return (
      <section className="card">
        <h2>Phantom Wallet</h2>
        <p>Phantom wasn't detected in this browser.</p>
        <a className="button" href={PHANTOM_DOWNLOAD_URL} target="_blank" rel="noreferrer">
          Install Phantom
        </a>
      </section>
    );
  }

  if (!address) {
    return (
      <section className="card">
        <h2>Phantom Wallet</h2>
        <p className="muted">
          Connect to view your SOL balance, tokens and recent activity. This tab is read-only: it never asks you to
          sign anything or for your seed phrase.
        </p>
        <button className="button" onClick={connect}>
          Connect Phantom
        </button>
        {error && <p className="error">{error}</p>}
      </section>
    );
  }

  return (
    <div className="wallet">
      <section className="card">
        <div className="row">
          <h2>Phantom Wallet</h2>
          <div className="actions">
            <button className="button secondary" onClick={() => load(address)} disabled={loading}>
              {loading ? "Refreshing…" : "Refresh"}
            </button>
            <button className="button secondary" onClick={disconnect}>
              Disconnect
            </button>
          </div>
        </div>
        <p className="address">
          <a href={solscanAccount(address)} target="_blank" rel="noreferrer">
            {shorten(address, 6)}
          </a>
          <button className="link" onClick={copy}>
            {copied ? "Copied" : "Copy"}
          </button>
        </p>
        <p className="balance">
          {data ? data.sol.toLocaleString(undefined, { maximumFractionDigits: 6 }) : "—"} <span>SOL</span>
        </p>
        {error && <p className="error">{error}</p>}
      </section>

      <section className="card">
        <h3>Tokens</h3>
        {data && data.tokens.length === 0 && <p className="muted">No token balances.</p>}
        {data && data.tokens.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Mint</th>
                <th className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {data.tokens.map((t) => (
                <tr key={`${t.program}:${t.mint}`}>
                  <td>
                    <a href={solscanToken(t.mint)} target="_blank" rel="noreferrer">
                      {shorten(t.mint, 5)}
                    </a>
                  </td>
                  <td className="num">{t.amount.toLocaleString(undefined, { maximumFractionDigits: t.decimals })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card">
        <h3>Recent activity</h3>
        {data && data.activity.length === 0 && <p className="muted">No transactions yet.</p>}
        {data && data.activity.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Signature</th>
                <th>Time</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.activity.map((tx) => (
                <tr key={tx.signature}>
                  <td>
                    <a href={solscanTx(tx.signature)} target="_blank" rel="noreferrer">
                      {shorten(tx.signature, 6)}
                    </a>
                  </td>
                  <td>{tx.blockTime ? new Date(tx.blockTime * 1000).toLocaleString() : "—"}</td>
                  <td className={tx.ok ? "ok" : "error"}>{tx.ok ? "Success" : "Failed"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <p className="muted small">RPC: {new URL(RPC_URL).host}</p>
    </div>
  );
}
