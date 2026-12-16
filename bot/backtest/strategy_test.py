"""Strategy tester: does a strategy have an edge BEFORE we trade it with money?

    python backtest\\strategy_test.py                       (all strategies, SPY + QQQ)
    python backtest\\strategy_test.py --strategy vwap --symbols SPY,QQQ,IWM
    python backtest\\strategy_test.py --demo                (fake data, to check the install)

Strategies (all long only, flat by the close): orb (opening-range breakout), ema (the bot's
current EMA crossover), vwap (VWAP pullback), gap (gap-and-go). Each is also tried with day
filters: trend (only after an up-trend close) and vol (high or low volatility days).

How it works
1. Simulates every parameter combo (vectorbt) on 5-minute bars saved by fetch_bars.py,
   long only, flat by the close, with fees and slippage.
2. Scores each trade in R (profit / planned loss at the stop), like the bot's journal.
3. Walk-forward test: picks the best combo using only OLDER data, then checks it on the
   NEXT stretch of days it never saw. Only those unseen ("out-of-sample") results count.
4. Verdict: PASS only if out-of-sample average R >= +0.10 over >= 30 trades and most
   test periods were positive. Otherwise the strategy should not go live.
"""
from __future__ import annotations

import argparse
import itertools
import sys
import zlib
from datetime import date

if sys.version_info >= (3, 15):
    sys.exit("vectorbt doesn't support Python 3.15 yet. Use the backtest venv: see bot/backtest/README.md (D:\\obsid\\venv-bt).")

import numpy as np
import pandas as pd
import vectorbt as vbt

from common import data_dir, md_table, write_note

OPEN_MIN = 9 * 60 + 30  # 9:30 ET
SESSION_MIN = 390  # 9:30-16:00

# ---------------------------------------------------------------- data


def load_bars(symbol: str) -> pd.DataFrame:
    path = data_dir() / "bars" / f"{symbol}_5Min.csv"
    if not path.is_file():
        sys.exit(f"No bars for {symbol} at {path}. Run fetch_bars.py first (or use --demo).")
    df = pd.read_csv(path)
    df.index = pd.to_datetime(df.pop("time"), utc=True).dt.tz_convert("America/New_York")
    return regular_session(df)


def regular_session(df: pd.DataFrame) -> pd.DataFrame:
    m = df.index.hour * 60 + df.index.minute - OPEN_MIN
    return df[(m >= 0) & (m < SESSION_MIN)].astype(float)


def demo_bars(symbol: str, days: int = 250) -> pd.DataFrame:
    """Random-walk bars with no edge in them: a real tester should say FAIL on these."""
    rng = np.random.default_rng(zlib.crc32(symbol.encode()))
    sessions = pd.bdate_range("2025-01-02", periods=days, tz="America/New_York")
    idx = pd.DatetimeIndex([d + pd.Timedelta(minutes=OPEN_MIN + 5 * i) for d in sessions for i in range(78)])
    steps = rng.normal(0, 0.0015, len(idx))
    steps[::78] += rng.normal(0, 0.006, days)  # overnight gaps
    close = 100 * np.exp(np.cumsum(steps))
    open_ = np.r_[100.0, close[:-1]] * np.exp(np.where(np.arange(len(idx)) % 78 == 0, steps, 0)) * (1 + rng.normal(0, 0.0003, len(idx)))
    wick = np.abs(rng.normal(0, 0.001, len(idx)))
    high = np.maximum(open_, close) * (1 + wick)
    low = np.minimum(open_, close) * (1 - wick)
    return pd.DataFrame({"open": open_, "high": high, "low": low, "close": close, "volume": 1000.0}, index=idx)


def minute_of_session(idx: pd.DatetimeIndex) -> np.ndarray:
    return np.asarray(idx.hour * 60 + idx.minute - OPEN_MIN)


def last_bar_of_day(idx: pd.DatetimeIndex) -> pd.Series:
    d = pd.Series(idx.date, index=idx)
    return d != d.shift(-1)


# ---------------------------------------------------------------- strategies
# Each returns entries, exits, stop fraction (sl) and target fraction (tp) per bar.


def orb_signals(bars: pd.DataFrame, range_min: int, target_r: float, cutoff_min: int):
    """Opening-range breakout, long only: buy the first close above the first `range_min`
    minutes' high (before `cutoff_min` after the open); stop at the range low; target at
    `target_r` x risk; otherwise out at the close."""
    m = minute_of_session(bars.index)
    day = pd.Series(bars.index.date, index=bars.index)
    in_range = pd.Series(m < range_min, index=bars.index)
    r_high = bars["high"].where(in_range).groupby(day).transform("max")
    r_low = bars["low"].where(in_range).groupby(day).transform("min")
    sl = (bars["close"] - r_low) / bars["close"]
    eod = last_bar_of_day(bars.index)
    brk = (m >= range_min) & (m < cutoff_min) & (bars["close"] > r_high) & (sl > 0.0005) & ~eod
    first = brk & (brk.astype(int).groupby(day).cumsum() == 1)
    return first, eod, sl.where(first), (sl * target_r).where(first)


def ema_signals(bars: pd.DataFrame, fast: int, slow: int, stop_pct: float, tp_mult: float):
    """The bot's current test strategy: EMA fast/slow crossover on 5-min bars, long only,
    fixed % stop and target, out on the cross back down or at the close."""
    m = minute_of_session(bars.index)
    c = bars["close"]
    f, s = c.ewm(span=fast, adjust=False).mean(), c.ewm(span=slow, adjust=False).mean()
    up = (f > s) & (f.shift() <= s.shift())
    down = (f < s) & (f.shift() >= s.shift())
    eod = last_bar_of_day(bars.index)
    entries = up & (m >= 15) & (m < SESSION_MIN - 30) & ~eod
    sl = pd.Series(stop_pct / 100, index=bars.index)
    return entries, down | eod, sl.where(entries), (sl * tp_mult).where(entries)


def daily_features(bars: pd.DataFrame) -> pd.DataFrame:
    """Per-day facts known BEFORE the open (built only from earlier days, so no peeking)."""
    day = pd.Series(bars.index.date, index=bars.index)
    d = bars.groupby(day).agg(open=("open", "first"), high=("high", "max"), low=("low", "min"), close=("close", "last"))
    prev_close = d["close"].shift()
    true_range = pd.concat([d["high"] - d["low"], (d["high"] - prev_close).abs(), (d["low"] - prev_close).abs()], axis=1).max(axis=1)
    atr_pct = (true_range.rolling(14).mean() / d["close"])
    out = pd.DataFrame(index=d.index)
    out["prev_close"] = prev_close
    out["trend_up"] = (d["close"] > d["close"].rolling(20).mean()).shift(fill_value=False).astype(bool)
    vol_high = atr_pct > atr_pct.rolling(60, min_periods=20).median()
    out["vol_known"] = atr_pct.rolling(60, min_periods=20).median().shift().notna()
    out["vol_high"] = vol_high.shift(fill_value=False).astype(bool)
    return out


def day_filter(bars: pd.DataFrame, feats: pd.DataFrame, trend: str, vol: str) -> pd.Series:
    """trend: off | up (only trade when yesterday closed above its 20-day average).
    vol: any | high | low (only trade when recent daily ranges are above / below their 60-day median)."""
    ok = pd.Series(True, index=feats.index)
    if trend == "up":
        ok &= feats["trend_up"]
    if vol == "high":
        ok &= feats["vol_known"] & feats["vol_high"]
    elif vol == "low":
        ok &= feats["vol_known"] & ~feats["vol_high"]
    return pd.Series(ok.reindex(bars.index.date).to_numpy(), index=bars.index)


def session_vwap(bars: pd.DataFrame) -> pd.Series:
    day = pd.Series(bars.index.date, index=bars.index)
    tp = (bars["high"] + bars["low"] + bars["close"]) / 3
    vol = bars["volume"].clip(lower=1)
    return (tp * vol).groupby(day).cumsum() / vol.groupby(day).cumsum()


def cap_per_day(entries: pd.Series, n: int) -> pd.Series:
    day = pd.Series(entries.index.date, index=entries.index)
    return entries & (entries.astype(int).groupby(day).cumsum() <= n)


def vwap_signals(bars: pd.DataFrame, touch_pct: float, target_r: float, stop_buf_pct: float, feats=None):
    """VWAP pullback, long only: price has been above VWAP, dips to within `touch_pct`% of it,
    and closes back above it. Stop a little under VWAP / the bar's low; target `target_r` x risk.
    10:00-14:30 only, max 3 entries a day, out at the close."""
    m = minute_of_session(bars.index)
    vw = session_vwap(bars)
    c, lo = bars["close"], bars["low"]
    was_above = (c.shift() > vw.shift()) & (c.shift(2) > vw.shift(2))
    touch = lo <= vw * (1 + touch_pct / 100)
    stop = np.minimum(lo, vw * (1 - stop_buf_pct / 100))
    sl = (c - stop) / c
    eod = last_bar_of_day(bars.index)
    e = was_above & touch & (c > vw) & (m >= 30) & (m < 300) & (sl > 0.0005) & ~eod
    e = cap_per_day(e, 3)
    return e, eod, sl.where(e), (sl * target_r).where(e)


def gap_signals(bars: pd.DataFrame, gap_min_pct: float, target_r: float, window_min: int, feats=None):
    """Gap-and-go, long only: the day opens at least `gap_min_pct`% above yesterday's close;
    buy the first close above the first 5-min bar's high within `window_min` minutes; stop at
    that bar's low; target `target_r` x risk; out at the close."""
    feats = daily_features(bars) if feats is None else feats
    m = minute_of_session(bars.index)
    day = pd.Series(bars.index.date, index=bars.index)
    first = pd.Series(m == 0, index=bars.index)
    day_open = bars["open"].where(first).groupby(day).transform("first")
    prev_close = pd.Series(feats["prev_close"].reindex(bars.index.date).to_numpy(), index=bars.index)
    gapped = (day_open / prev_close - 1) * 100 >= gap_min_pct
    f_high = bars["high"].where(first).groupby(day).transform("max")
    f_low = bars["low"].where(first).groupby(day).transform("min")
    sl = (bars["close"] - f_low) / bars["close"]
    eod = last_bar_of_day(bars.index)
    brk = gapped & (m >= 5) & (m < window_min) & (bars["close"] > f_high) & (sl > 0.0005) & ~eod
    e = brk & (brk.astype(int).groupby(day).cumsum() == 1)
    return e, eod, sl.where(e), (sl * target_r).where(e)


STRATEGIES = {
    "orb": (orb_signals, {"range_min": [5, 15, 30], "target_r": [1.0, 1.5, 2.0, 3.0], "cutoff_min": [60, 120]}),
    "ema": (ema_signals, {"fast": [5, 9, 12], "slow": [21, 34, 50], "stop_pct": [0.5, 1.0, 1.5], "tp_mult": [1.0, 2.0, 3.0]}),
    "vwap": (vwap_signals, {"touch_pct": [0.0, 0.05, 0.1], "target_r": [1.0, 1.5, 2.0], "stop_buf_pct": [0.1, 0.2]}),
    "gap": (gap_signals, {"gap_min_pct": [0.2, 0.5, 1.0], "target_r": [1.0, 2.0, 3.0], "window_min": [30, 60]}),
}
# Every strategy is also tried with and without these day filters.
FILTERS = {"trend": ["off", "up"], "vol": ["any", "high", "low"]}

# ---------------------------------------------------------------- simulation


def simulate(bars: pd.DataFrame, strategy: str, fees: float, slippage: float) -> pd.DataFrame:
    """One vectorbt run over every parameter combo x day filter. Returns one row per closed trade."""
    fn, grid = STRATEGIES[strategy]
    full = {**grid, **FILTERS}
    names = list(full)
    combos = [dict(zip(names, v)) for v in itertools.product(*full.values())]
    if strategy == "ema":
        combos = [p for p in combos if p["fast"] < p["slow"]]
    keys = [tuple(p.values()) for p in combos]
    cols = pd.MultiIndex.from_tuples(keys, names=names)
    feats = daily_features(bars)
    sig_cache, filt_cache = {}, {}
    E, X, SL, TP = ({}, {}, {}, {})
    for k, p in zip(keys, combos):
        sp = {n: p[n] for n in grid}
        sk, fk = tuple(sp.values()), (p["trend"], p["vol"])
        if sk not in sig_cache:
            sig_cache[sk] = fn(bars, **sp, **({"feats": feats} if fn in (vwap_signals, gap_signals) else {}))
        if fk not in filt_cache:
            filt_cache[fk] = day_filter(bars, feats, *fk)
        e, x, sl, tp = sig_cache[sk]
        e = e & filt_cache[fk]
        E[k], X[k], SL[k], TP[k] = e, x, sl.where(e), tp.where(e)
    frame = lambda d: pd.DataFrame(d, index=bars.index).set_axis(cols, axis=1)  # noqa: E731
    E, X, SL, TP = frame(E), frame(X), frame(SL), frame(TP)
    pf = vbt.Portfolio.from_signals(
        close=bars["close"], open=bars["open"], high=bars["high"], low=bars["low"],
        entries=E, exits=X, sl_stop=SL, tp_stop=TP,
        fees=fees, slippage=slippage, freq="5min", init_cash=10_000,
    )
    rec = pf.trades.closed.records
    if len(rec) == 0:
        return pd.DataFrame()
    col_keys = [keys[c] for c in rec["col"]]
    entry_idx = rec["entry_idx"]
    planned = SL.to_numpy()[entry_idx, rec["col"]]
    trades = pd.DataFrame(col_keys, columns=names)
    trades["entry_time"] = bars.index[entry_idx]
    trades["day"] = trades["entry_time"].dt.date
    trades["return"] = rec["return"]
    trades["R"] = rec["return"] / planned
    return trades


# ---------------------------------------------------------------- scoring


def summarize(t: pd.DataFrame) -> dict:
    if t.empty:
        return {"trades": 0, "avg_R": np.nan, "win_rate": np.nan, "total_R": 0.0, "profit_factor": np.nan}
    wins, losses = t.loc[t.R > 0, "R"].sum(), -t.loc[t.R < 0, "R"].sum()
    return {
        "trades": len(t),
        "avg_R": t.R.mean(),
        "win_rate": (t.R > 0).mean(),
        "total_R": t.R.sum(),
        "profit_factor": wins / losses if losses > 0 else np.inf,
    }


def walk_forward(trades: pd.DataFrame, params: list[str], days: list[date], folds: int, min_trades: int):
    """Anchored walk-forward: for each test block, choose params on all earlier days only."""
    blocks = np.array_split(np.array(days, dtype=object), folds + 1)
    results, oos = [], []
    for k in range(1, folds + 1):
        train_days = set(np.concatenate(blocks[:k]))
        test_days = set(blocks[k])
        train = trades[trades.day.isin(train_days)]
        g = train.groupby(params)["R"].agg(["mean", "count"])
        g = g[g["count"] >= min_trades]
        if g.empty:
            results.append({"fold": k, "params": "not enough trades", "train_avg_R": np.nan, **summarize(pd.DataFrame())})
            continue
        best = g["mean"].idxmax()
        best = best if isinstance(best, tuple) else (best,)
        mask = np.logical_and.reduce([trades[p] == v for p, v in zip(params, best)])
        test = trades[mask & trades.day.isin(test_days)]
        oos.append(test)
        results.append({
            "fold": k,
            "test_period": f"{min(test_days)} to {max(test_days)}",
            "params": ", ".join(f"{p}={v}" for p, v in zip(params, best)),
            "train_avg_R": g.loc[best if len(best) > 1 else best[0], "mean"],
            **summarize(test),
        })
    return results, (pd.concat(oos) if oos else pd.DataFrame(columns=trades.columns))


def verdict(oos: dict, fold_results: list[dict], min_oos_trades: int, min_avg_r: float) -> str:
    positive = sum(1 for f in fold_results if f.get("trades", 0) and f["avg_R"] > 0)
    if oos["trades"] < min_oos_trades:
        return f"NOT ENOUGH DATA: only {oos['trades']} unseen trades (need {min_oos_trades}). Fetch more days."
    if oos["avg_R"] >= min_avg_r and positive > len(fold_results) / 2:
        return f"PASS: unseen trades averaged {oos['avg_R']:+.2f}R and {positive}/{len(fold_results)} test periods were positive."
    return (f"FAIL: unseen trades averaged {oos['avg_R']:+.2f}R (need {min_avg_r:+.2f}R) with "
            f"{positive}/{len(fold_results)} test periods positive. Don't trade this live.")


def fmt(v, kind="r"):
    if v is None or (isinstance(v, float) and not np.isfinite(v)):
        return "-"
    return {"r": f"{v:+.3f}", "pct": f"{v:.0%}", "n": f"{v}", "x": f"{v:.2f}"}[kind]


def run_one(strategy: str, args, symbols: list[str], bars_by_sym: dict) -> dict:
    params = list(STRATEGIES[strategy][1]) + list(FILTERS)
    all_trades = []
    print(f"\n== {strategy.upper()} ==")
    for sym in symbols:
        bars = bars_by_sym[sym]
        t = simulate(bars, strategy, args.fees, args.slippage)
        if not t.empty:
            t.insert(0, "symbol", sym)
            all_trades.append(t)
        print(f"{sym}: {bars.index[0].date()} to {bars.index[-1].date()}, {len(bars)} bars, {len(t)} simulated trades")
    if not all_trades:
        print("No trades at all.")
        return {"strategy": strategy, "verdict": "NO TRADES", "oos": summarize(pd.DataFrame()), "est": 0.0, "note": None}
    trades = pd.concat(all_trades, ignore_index=True)
    days = sorted(trades.day.unique())

    # In-sample table (every combo on all data) - for curiosity only, it is optimistic.
    ins = trades.groupby(params).apply(lambda g: pd.Series(summarize(g)), include_groups=False)
    ins = ins.sort_values("avg_R", ascending=False)
    folds, oos_trades = walk_forward(trades, params, days, args.folds, args.min_trades)
    oos = summarize(oos_trades)
    v = verdict(oos, folds, args.min_oos_trades, args.min_avg_r)
    n_days = max(len(set(oos_trades.day)) if not oos_trades.empty else 0, 1)
    per_day = oos["trades"] / n_days if oos["trades"] else 0
    est = (oos["avg_R"] if oos["trades"] else 0) * args.risk_usd * per_day

    # How the day filters did across all combos (in-sample, to see what helps).
    filt = trades.groupby(list(FILTERS))["R"].agg(["count", "mean"]).reset_index()

    label = "DEMO (fake data) " if args.demo else ""
    title = f"{date.today()} {label}{strategy.upper()} backtest"
    lines = [
        "---", "tags: [kenai/backtest]", f"date: {date.today()}", f"strategy: {strategy}",
        f"symbols: [{', '.join(symbols)}]", f"verdict: {v.split(':')[0]}", "---",
        f"# {title}", "",
        f"**{v}**", "",
        f"Data: {days[0]} to {days[-1]} ({len(days)} trading days with trades), {', '.join(symbols)}, "
        f"long only, flat by the close, slippage {args.slippage:.2%} per side.",
        "Filters tried on every combo: trend (off, or only when yesterday closed above its 20-day average) and "
        "vol (any, high or low recent daily ranges vs their 60-day median).",
        "", "## Unseen (walk-forward) results", "",
        md_table(["Fold", "Test period", "Chosen on older data", "Train avg R", "Trades", "Avg R", "Win rate", "Profit factor"],
                 [[f["fold"], f.get("test_period", "-"), f["params"], fmt(f["train_avg_R"]), f["trades"], fmt(f["avg_R"]),
                   fmt(f["win_rate"], "pct"), fmt(f["profit_factor"], "x")] for f in folds]),
        "",
        f"All unseen trades: {oos['trades']} trades, avg {fmt(oos['avg_R'])}R, win rate {fmt(oos['win_rate'], 'pct')}, "
        f"profit factor {fmt(oos['profit_factor'], 'x')}.",
        f"At ${args.risk_usd:.2f} risk per trade that is about **${est:+.3f} per trading day** "
        f"({per_day:.1f} trades/day before the 3-trades/day cap).",
        "", "## Day filters (all combos, all data)", "",
        md_table(["Trend", "Vol", "Trades", "Avg R"], [[r.trend, r.vol, int(r["count"]), fmt(r["mean"])] for _, r in filt.iterrows()]),
        "", "## Best combos on ALL data (optimistic, for curiosity)", "",
        md_table(params + ["Trades", "Avg R", "Win rate", "Profit factor"],
                 [[*(k if isinstance(k, tuple) else (k,)), int(r.trades), fmt(r.avg_R), fmt(r.win_rate, "pct"), fmt(r.profit_factor, "x")]
                  for k, r in ins.head(10).iterrows()]),
        "", "_Made by bot/backtest/strategy_test.py. Past results don't guarantee anything; PASS only means it is worth paper trading._",
    ]
    report = "\n".join(lines) + "\n"
    print(v)
    print(f"Unseen trades: {oos['trades']}, avg R {fmt(oos['avg_R'])}, est ${est:+.3f}/day at ${args.risk_usd:.2f} risk")
    note = write_note("Backtests", title, report)
    out = data_dir() / "reports"
    try:
        out.mkdir(parents=True, exist_ok=True)
        (out / f"{title}.md").write_text(report, encoding="utf-8")
        trades.to_csv(out / f"{title} trades.csv", index=False)
        print(f"Report: {note or out / (title + '.md')}")
    except OSError:
        print(report)
    return {"strategy": strategy, "verdict": v.split(":")[0], "oos": oos, "est": est, "note": note}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--strategy", choices=sorted(STRATEGIES) + ["all"], default="all")
    ap.add_argument("--symbols", default="SPY,QQQ")
    ap.add_argument("--fees", type=float, default=0.0, help="fraction per side (Alpaca stocks: 0)")
    ap.add_argument("--slippage", type=float, default=0.0005, help="fraction per side, default 0.05%%")
    ap.add_argument("--folds", type=int, default=4)
    ap.add_argument("--min-trades", type=int, default=20, help="min training trades to trust a combo")
    ap.add_argument("--min-oos-trades", type=int, default=30)
    ap.add_argument("--min-avg-r", type=float, default=0.10)
    ap.add_argument("--risk-usd", type=float, default=0.20, help="$ risked per trade, for the $ estimate")
    ap.add_argument("--demo", action="store_true", help="use fake random data (checks the install)")
    args = ap.parse_args()

    symbols = [s.strip().upper() for s in args.symbols.split(",") if s.strip()]
    bars_by_sym = {sym: demo_bars(sym) if args.demo else load_bars(sym) for sym in symbols}
    strategies = list(STRATEGIES) if args.strategy == "all" else [args.strategy]
    results = [run_one(st, args, symbols, bars_by_sym) for st in strategies]
    if len(results) > 1:
        rows = [[r["strategy"].upper(), r["verdict"], r["oos"]["trades"], fmt(r["oos"]["avg_R"]), f"${r['est']:+.3f}"] for r in results]
        table = md_table(["Strategy", "Verdict", "Unseen trades", "Avg R", "$/day"], rows)
        print("\n== SUMMARY ==\n" + table)
        label = "DEMO (fake data) " if args.demo else ""
        title = f"{date.today()} {label}Backtest summary"
        body = "\n".join([
            "---", "tags: [kenai/backtest]", f"date: {date.today()}", "---", f"# {title}", "",
            f"Symbols: {', '.join(symbols)}. Only PASS strategies are worth paper trading.", "", table, "",
            *[f"- [[{r['note'].stem}]]" for r in results if r["note"]],
        ]) + "\n"
        note = write_note("Backtests", title, body)
        if note:
            print(f"Summary: {note}")


if __name__ == "__main__":
    main()
