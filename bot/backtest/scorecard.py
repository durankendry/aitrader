"""Paper-trading scorecard: grades the bot's real (paper) trades from its journal.

    python backtest\\scorecard.py                 (stocks + crypto, the $20 account)
    python backtest\\scorecard.py --bots options  (the separate options paper account)
    python backtest\\scorecard.py --days 7        (last 7 days only)

Reads the journal rows the bot saves to D:\\obsid\\data\\journal\\<day>.json, then:
- writes "AIBotTrader/Scorecards/<date> Scorecard.md" in the vault (go-live checklist), and
- writes a full quantstats HTML report to D:\\obsid\\data\\reports\\ (open it in a browser).

The checklist is the gate for ALLOW_LIVE: every line must pass before risking real money.
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import sys
import warnings
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

from common import data_dir, md_table, write_note

logging.getLogger("matplotlib.font_manager").setLevel(logging.ERROR)  # quiet "Arial not found"


def load_journal(folder, bots: set[str], since: date | None) -> pd.DataFrame:
    rows = []
    for f in sorted(folder.glob("*.json")):
        try:
            day = date.fromisoformat(f.stem)
        except ValueError:
            continue
        if since and day < since:
            continue
        rows += json.loads(f.read_text(encoding="utf-8"))
    df = pd.DataFrame(rows)
    if df.empty:
        return df
    df = df[df["bot"].isin(bots)].copy()
    df["exitTime"] = pd.to_datetime(df["exitTime"], utc=True).dt.tz_convert("America/New_York")
    df["day"] = df["exitTime"].dt.date
    df["riskUsd"] = pd.to_numeric(df.get("riskUsd"), errors="coerce")
    df["R"] = np.where(df["riskUsd"] > 0, df["pnl"] / df["riskUsd"], np.nan)
    return df.sort_values("exitTime")


def stats(t: pd.DataFrame) -> dict:
    wins, losses = t.loc[t.pnl > 0, "pnl"].sum(), -t.loc[t.pnl < 0, "pnl"].sum()
    equity = t["pnl"].cumsum()
    return {
        "trades": len(t),
        "pnl": t["pnl"].sum(),
        "win_rate": (t.pnl > 0).mean() if len(t) else np.nan,
        "avg_R": t["R"].mean(),
        "r_trades": int(t["R"].notna().sum()),
        "profit_factor": wins / losses if losses > 0 else (np.inf if wins > 0 else np.nan),
        "max_dd": (equity.cummax().clip(lower=0) - equity).max() if len(t) else 0.0,
        "worst_day": t.groupby("day")["pnl"].sum().min() if len(t) else 0.0,
        "max_trades_day": int(t.groupby("day").size().max()) if len(t) else 0,
    }


def money(v) -> str:
    return "-" if v is None or not np.isfinite(v) else f"{'-' if v < 0 else ''}${abs(v):.2f}"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bots", default="stocks,crypto", help="comma list: stocks,crypto,options,swing,pump")
    ap.add_argument("--days", type=int, default=0, help="only the last N days (0 = everything)")
    ap.add_argument("--capital", type=float, default=20.0)
    # Gate thresholds: defaults follow AIBotTrader/Risk Rules.md
    ap.add_argument("--min-trades", type=int, default=20)
    ap.add_argument("--min-avg-r", type=float, default=0.10)
    ap.add_argument("--min-profit-factor", type=float, default=1.2)
    ap.add_argument("--daily-stop", type=float, default=0.60)
    ap.add_argument("--weekly-stop", type=float, default=1.20)
    ap.add_argument("--max-trades-day", type=int, default=3)
    args = ap.parse_args()

    bots = {b.strip().lower() for b in args.bots.split(",") if b.strip()}
    if "pump" in bots and len(bots) > 1:
        sys.exit("pump P&L is in SOL; score it on its own: --bots pump")
    folder = Path(os.environ.get("JOURNAL_DATA_DIR", str(data_dir() / "journal")))
    since = date.today() - timedelta(days=args.days) if args.days else None
    t = load_journal(folder, bots, since)
    if t.empty:
        sys.exit(f"No closed {'/'.join(sorted(bots))} trades in {folder} yet. Let the bot paper trade first.")

    s = stats(t)
    unit = "SOL" if bots == {"pump"} else "$"
    checks = [
        (f"At least {args.min_trades} closed trades", s["trades"] >= args.min_trades, f"{s['trades']}"),
        (f"Average R >= +{args.min_avg_r:.2f}", s["r_trades"] > 0 and s["avg_R"] >= args.min_avg_r,
         f"{s['avg_R']:+.2f}R over {s['r_trades']} trades" if s["r_trades"] else "no trades with a planned risk"),
        (f"Profit factor >= {args.min_profit_factor}", np.isfinite(s["profit_factor"]) and s["profit_factor"] >= args.min_profit_factor
         or s["profit_factor"] == np.inf, f"{s['profit_factor']:.2f}" if np.isfinite(s["profit_factor"]) else str(s["profit_factor"])),
        (f"Max drawdown <= weekly stop {money(args.weekly_stop)}", round(s["max_dd"], 2) <= args.weekly_stop, money(s["max_dd"])),
        (f"No day lost more than the daily stop {money(args.daily_stop)}", round(s["worst_day"], 2) >= -args.daily_stop, money(s["worst_day"])),
        (f"No day had more than {args.max_trades_day} trades", s["max_trades_day"] <= args.max_trades_day, str(s["max_trades_day"])),
    ]
    if unit == "SOL":
        checks = [checks[0], checks[2]]  # $ rules don't apply to SOL P&L
    ready = all(ok for _, ok, _ in checks)
    verdict = "READY for a small live test (kendry/Kenai still decide)" if ready else "KEEP PAPER TRADING"

    # quantstats HTML report: daily returns on the account
    daily = t.groupby("day")["pnl"].sum()
    daily.index = pd.to_datetime(daily.index)
    equity_before = args.capital + daily.cumsum().shift(fill_value=0)
    returns = (daily / equity_before).rename("bot")
    title = f"{date.today()} Scorecard ({', '.join(sorted(bots))})"
    html = data_dir() / "reports" / f"{title}.html"
    qs_line = ""
    try:
        import quantstats as qs

        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            sharpe = qs.stats.sharpe(returns) if len(returns) > 1 else np.nan
            html.parent.mkdir(parents=True, exist_ok=True)
            qs.reports.html(returns, output=str(html), title=title, download_filename=str(html))
        qs_line = f"Sharpe (daily, annualized): {sharpe:.2f}. Full report: `{html}`"
    except Exception as e:  # the checklist matters more than the charts
        qs_line = f"quantstats report skipped: {e}"

    by_bot = [[b, len(g), money(g.pnl.sum()) if unit == "$" else f"{g.pnl.sum():.4f} SOL",
               f"{(g.pnl > 0).mean():.0%}", f"{g.R.mean():+.2f}" if g.R.notna().any() else "-"]
              for b, g in t.groupby("bot")]
    by_strategy = [[k, len(g), f"{(g.pnl > 0).mean():.0%}", f"{g.R.mean():+.2f}" if g.R.notna().any() else "-"]
                   for k, g in t.groupby("strategy")]
    approx = int(t.get("approx", pd.Series(dtype=bool)).fillna(False).astype(bool).sum())
    lines = [
        "---", "tags: [kenai/scorecard]", f"date: {date.today()}", f"bots: [{', '.join(sorted(bots))}]",
        f"verdict: {'ready' if ready else 'paper'}", "---",
        f"# {title}", "",
        f"**{verdict}**", "",
        f"{s['trades']} trades from {t['day'].min()} to {t['day'].max()}, P&L "
        f"{money(s['pnl']) if unit == '$' else str(round(s['pnl'], 4)) + ' SOL'}, win rate {s['win_rate']:.0%}.",
        "", "## Go-live checklist", "",
        md_table(["Check", "Result", "Pass"], [[c, v, "✅" if ok else "❌"] for c, ok, v in checks]),
        "", "## By bot", "", md_table(["Bot", "Trades", "P&L", "Win rate", "Avg R"], by_bot),
        "", "## By strategy", "", md_table(["Strategy", "Trades", "Win rate", "Avg R"], by_strategy),
        "", qs_line,
    ]
    if approx:
        lines += ["", f"_{approx} exit price(s) were estimated (close-all orders), so P&L is approximate._"]
    report = "\n".join(lines) + "\n"
    print(f"{verdict}")
    for c, ok, v in checks:
        print(f"  {'PASS' if ok else 'FAIL'}  {c}: {v}")
    print(qs_line)
    note = write_note("Scorecards", title, report)
    print(f"Scorecard note: {note}" if note else report)


if __name__ == "__main__":
    main()
