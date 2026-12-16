"""Swing tester: slower ETF strategies that hold for days or weeks, so trading costs matter less.

    python backtest\\swing_test.py                    (all strategies, default ETFs, Yahoo daily data)
    python backtest\\swing_test.py --strategy rsi2
    python backtest\\swing_test.py --source alpaca    (use bars from fetch_bars.py --timeframe 1Day)
    python backtest\\swing_test.py --demo             (fake data, to check the install)

Strategies (long only, cash when out, decided a few minutes before the close):
- trend:    hold each ETF while it closes above its N-day average (equal slices per ETF).
- rotation: each month hold the top K ETFs by past return, only if that return is positive.
- rsi2:     buy an ETF that is in an up-trend (above its 200-day average) after a sharp 2-day
            dip (RSI(2) below a level); sell when it closes back above its short average.

Walk-forward by year: for each test year, the settings are chosen on all EARLIER years only.
Verdict: PASS only if the unseen years beat simply holding all the same ETFs in equal
slices ("basket held"): a higher Sharpe (and at least 0.5) AND a smaller worst drawdown.
SPY held is shown for comparison. PASS means worth paper trading, nothing more.
"""
from __future__ import annotations

import argparse
import itertools
import sys
import zlib
from datetime import date

import numpy as np
import pandas as pd

from common import data_dir, md_table, write_note

DEFAULT_ETFS = "SPY,QQQ,IWM,EFA,VGK,TLT,GLD"  # US, Europe (EFA/VGK), bonds, gold

# ---------------------------------------------------------------- data


def load_closes(symbols: list[str], source: str, start: str) -> pd.DataFrame:
    folder = data_dir() / "daily"
    folder.mkdir(parents=True, exist_ok=True)
    closes = {}
    for sym in symbols:
        if source == "alpaca":
            path = data_dir() / "bars" / f"{sym}_1Day.csv"
            if not path.is_file():
                sys.exit(f"No {path}. Run: fetch_bars.py --symbols {sym} --timeframe 1Day --days 3650")
            df = pd.read_csv(path)
            s = pd.Series(df["close"].to_numpy(), index=pd.to_datetime(df["time"], utc=True).dt.tz_convert("America/New_York").dt.normalize().dt.tz_localize(None))
        else:
            path = folder / f"{sym}.csv"
            fresh = path.is_file() and pd.Timestamp(path.stat().st_mtime, unit="s") > pd.Timestamp.now() - pd.Timedelta(hours=12)
            if not fresh:
                import yfinance as yf

                df = yf.download(sym, start=start, auto_adjust=True, progress=False, multi_level_index=False)
                if df.empty:
                    sys.exit(f"Yahoo returned nothing for {sym}. Try again later or use --source alpaca.")
                df[["Close"]].rename(columns={"Close": "close"}).to_csv(path, index_label="date")
            df = pd.read_csv(path, index_col="date", parse_dates=True)
            s = df["close"]
        closes[sym] = s
        print(f"{sym}: {s.index[0].date()} to {s.index[-1].date()}, {len(s)} days")
    return pd.DataFrame(closes).dropna(how="all").ffill()


def demo_closes(symbols: list[str], years: int = 15) -> pd.DataFrame:
    idx = pd.bdate_range(end="2026-12-15", periods=252 * years)
    out = {}
    for sym in symbols:
        rng = np.random.default_rng(zlib.crc32(sym.encode()))
        out[sym] = 100 * np.exp(np.cumsum(rng.normal(0.0002, 0.012, len(idx))))
    return pd.DataFrame(out, index=idx)


# ---------------------------------------------------------------- strategies -> target weights
# Each returns a DataFrame of weights (rows = days, cols = ETFs, sum <= 1) decided at that close.


def trend_weights(c: pd.DataFrame, sma: int) -> pd.DataFrame:
    on = (c > c.rolling(sma).mean()).astype(float)
    return on / c.shape[1]


def rotation_weights(c: pd.DataFrame, lookback: int, top_k: int) -> pd.DataFrame:
    mom = c / c.shift(lookback) - 1
    month_end = c.index.to_series().dt.to_period("M") != c.index.to_series().shift(-1).dt.to_period("M")
    w = pd.DataFrame(np.nan, index=c.index, columns=c.columns)
    for t in c.index[month_end.to_numpy() & mom.notna().any(axis=1).to_numpy()]:
        row = mom.loc[t].dropna()
        best = row[row > 0].nlargest(top_k)
        w.loc[t] = 0.0
        w.loc[t, best.index] = 1.0 / top_k
    return w.ffill().fillna(0.0)


def rsi(c: pd.DataFrame, n: int) -> pd.DataFrame:
    d = c.diff()
    up = d.clip(lower=0).ewm(alpha=1 / n, adjust=False).mean()
    dn = (-d.clip(upper=0)).ewm(alpha=1 / n, adjust=False).mean()
    return 100 - 100 / (1 + up / dn.replace(0, np.nan))


def rsi2_weights(c: pd.DataFrame, entry: int, exit_sma: int) -> pd.DataFrame:
    r = rsi(c, 2)
    uptrend = c > c.rolling(200).mean()
    buy = (r < entry) & uptrend
    sell = c > c.rolling(exit_sma).mean()
    pos = pd.DataFrame(np.nan, index=c.index, columns=c.columns)
    pos[buy] = 1.0
    pos[sell & ~buy] = 0.0
    return pos.ffill().fillna(0.0) / c.shape[1]


STRATEGIES = {
    "trend": (trend_weights, {"sma": [50, 100, 150, 200]}),
    "rotation": (rotation_weights, {"lookback": [63, 126, 252], "top_k": [1, 2, 3]}),
    "rsi2": (rsi2_weights, {"entry": [5, 10, 15], "exit_sma": [5, 10]}),
}

# ---------------------------------------------------------------- simulation + stats


def daily_returns(c: pd.DataFrame, w: pd.DataFrame, slippage: float) -> pd.Series:
    """Weights decided at today's close earn tomorrow's return; every change pays slippage."""
    rets = c.pct_change().fillna(0.0)
    held = w.shift().fillna(0.0)
    turnover = w.diff().abs().fillna(w.abs()).sum(axis=1)
    return (held * rets).sum(axis=1) - turnover * slippage


def stats(r: pd.Series) -> dict:
    if len(r) < 2:
        return {"cagr": np.nan, "sharpe": np.nan, "max_dd": np.nan, "days": len(r)}
    eq = (1 + r).cumprod()
    years = len(r) / 252
    sd = r.std()
    return {
        "cagr": eq.iloc[-1] ** (1 / years) - 1,
        "sharpe": r.mean() / sd * np.sqrt(252) if sd > 0 else np.nan,
        "max_dd": (eq / eq.cummax() - 1).min(),
        "days": len(r),
    }


def pct(v) -> str:
    return "-" if v is None or not np.isfinite(v) else f"{v:+.1%}"


def num(v) -> str:
    return "-" if v is None or not np.isfinite(v) else f"{v:.2f}"


def run_one(name: str, c: pd.DataFrame, bench: pd.Series, spy: pd.Series, args) -> dict:
    fn, grid = STRATEGIES[name]
    combos = [dict(zip(grid, v)) for v in itertools.product(*grid.values())]
    series, trades_per_year = {}, {}
    for p in combos:
        w = fn(c, **p)
        k = ", ".join(f"{a}={b}" for a, b in p.items())
        series[k] = daily_returns(c, w, args.slippage)
        trades_per_year[k] = (w.diff().abs() > 1e-9).sum().sum() / (len(c) / 252)
    R = pd.DataFrame(series)
    warm = c.index[min(252, len(c) - 1)]  # skip the first year (indicators warming up)
    R = R.loc[warm:]
    years = sorted(set(R.index.year))
    test_years = [y for y in years if y - years[0] >= args.min_train_years]
    folds, oos = [], []
    for y in test_years:
        train = R[R.index.year < y]
        sh = train.apply(lambda s: stats(s)["sharpe"])
        best = sh.idxmax()
        test = R.loc[R.index.year == y, best]
        oos.append(test)
        st, b = stats(test), stats(bench.loc[test.index])
        folds.append([y, best, num(sh[best]), pct(st["cagr"]), num(st["sharpe"]), pct(st["max_dd"]), pct(b["cagr"]), pct(stats(spy.loc[test.index])["cagr"])])
    oos_r = pd.concat(oos) if oos else pd.Series(dtype=float)
    s, b = stats(oos_r), stats(bench.loc[oos_r.index]) if len(oos_r) else stats(pd.Series(dtype=float))
    sp = stats(spy.loc[oos_r.index]) if len(oos_r) else stats(pd.Series(dtype=float))
    passed = len(oos_r) > 252 and s["sharpe"] >= max(args.min_sharpe, b["sharpe"]) and s["max_dd"] > b["max_dd"]
    if len(oos_r) <= 252:
        verdict = "NOT ENOUGH DATA: need more years of history."
    elif passed:
        verdict = (f"PASS: unseen years made {pct(s['cagr'])}/yr, Sharpe {num(s['sharpe'])}, worst drop {pct(s['max_dd'])} "
                   f"(basket held: {pct(b['cagr'])}/yr, Sharpe {num(b['sharpe'])}, worst drop {pct(b['max_dd'])}).")
    else:
        verdict = (f"FAIL: unseen years made {pct(s['cagr'])}/yr, Sharpe {num(s['sharpe'])}, worst drop {pct(s['max_dd'])}; "
                   f"basket held made {pct(b['cagr'])}/yr, Sharpe {num(b['sharpe'])}, worst drop {pct(b['max_dd'])}. "
                   f"Needs a higher Sharpe (min {args.min_sharpe}) and a smaller drop.")
    full = pd.DataFrame({k: stats(R[k]) for k in R}).T.sort_values("sharpe", ascending=False)
    label = "DEMO (fake data) " if args.demo else ""
    title = f"{date.today()} {label}Swing {name.upper()} backtest"
    lines = [
        "---", "tags: [kenai/backtest]", f"date: {date.today()}", f"strategy: swing-{name}", f"verdict: {verdict.split(':')[0]}", "---",
        f"# {title}", "", f"**{verdict}**", "",
        f"ETFs: {', '.join(c.columns)}. Long only, decided near the close, slippage {args.slippage:.2%} per change.",
        f"On ${args.capital:.0f} that is about **${args.capital * (s['cagr'] if np.isfinite(s['cagr']) else 0):+.2f} per year**.",
        "", "## Unseen years (settings chosen on earlier years only)", "",
        md_table(["Year", "Chosen settings", "Train Sharpe", "Return", "Sharpe", "Worst drop", "Basket held", "SPY held"], folds),
        "", "## Every setting on all years (optimistic, for curiosity)", "",
        md_table(["Settings", "Return/yr", "Sharpe", "Worst drop", "Changes/yr"],
                 [[k, pct(r.cagr), num(r.sharpe), pct(r.max_dd), f"{trades_per_year[k]:.0f}"] for k, r in full.iterrows()]),
        "", "_Made by bot/backtest/swing_test.py. PASS only means it is worth paper trading._",
    ]
    report = "\n".join(lines) + "\n"
    print(f"\n== SWING {name.upper()} ==\n{verdict}")
    note = write_note("Backtests", title, report)
    out = data_dir() / "reports"
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{title}.md").write_text(report, encoding="utf-8")
    print(f"Report: {note or out / (title + '.md')}")
    return {"name": name, "verdict": verdict.split(":")[0], "s": s, "b": b, "spy": sp, "note": note}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--strategy", choices=sorted(STRATEGIES) + ["all"], default="all")
    ap.add_argument("--symbols", default=DEFAULT_ETFS)
    ap.add_argument("--benchmark", default="SPY", help="shown for comparison")
    ap.add_argument("--source", choices=["yahoo", "alpaca"], default="yahoo")
    ap.add_argument("--start", default="2008-01-01")
    ap.add_argument("--slippage", type=float, default=0.0005, help="fraction per weight change, default 0.05%%")
    ap.add_argument("--min-train-years", type=int, default=3)
    ap.add_argument("--min-sharpe", type=float, default=0.5)
    ap.add_argument("--capital", type=float, default=20.0)
    ap.add_argument("--demo", action="store_true", help="use fake random data (checks the install)")
    args = ap.parse_args()

    symbols = [s.strip().upper() for s in args.symbols.split(",") if s.strip()]
    if args.benchmark not in symbols:
        symbols.append(args.benchmark)
    c = demo_closes(symbols) if args.demo else load_closes(symbols, args.source, args.start)
    c = c.dropna()  # only days where every ETF has a price
    rets = c.pct_change().fillna(0.0)
    basket = rets.mean(axis=1)  # equal slices of every ETF, rebalanced daily
    spy = rets[args.benchmark]
    names = list(STRATEGIES) if args.strategy == "all" else [args.strategy]
    results = [run_one(n, c, basket, spy, args) for n in names]
    rows = [[r["name"].upper(), r["verdict"], pct(r["s"]["cagr"]), num(r["s"]["sharpe"]), pct(r["s"]["max_dd"])] for r in results]
    rows.append(["Basket held", "-", pct(results[0]["b"]["cagr"]), num(results[0]["b"]["sharpe"]), pct(results[0]["b"]["max_dd"])])
    rows.append([f"{args.benchmark} held", "-", pct(results[0]["spy"]["cagr"]), num(results[0]["spy"]["sharpe"]), pct(results[0]["spy"]["max_dd"])])
    table = md_table(["Strategy", "Verdict", "Return/yr (unseen)", "Sharpe", "Worst drop"], rows)
    print("\n== SWING SUMMARY ==\n" + table)
    if len(results) > 1:
        label = "DEMO (fake data) " if args.demo else ""
        title = f"{date.today()} {label}Swing summary"
        body = "\n".join(["---", "tags: [kenai/backtest]", f"date: {date.today()}", "---", f"# {title}", "",
                          f"ETFs: {', '.join(c.columns)}. Only PASS strategies are worth paper trading.", "", table, "",
                          *[f"- [[{r['note'].stem}]]" for r in results if r["note"]]]) + "\n"
        note = write_note("Backtests", title, body)
        if note:
            print(f"Summary: {note}")


if __name__ == "__main__":
    main()
