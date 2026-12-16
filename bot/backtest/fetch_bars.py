"""Download 5-minute stock bars from Alpaca (free IEX feed) for the strategy tester.

    python backtest\\fetch_bars.py --symbols SPY,QQQ --days 365

Saves one CSV per symbol to D:\\obsid\\data\\bars\\<SYMBOL>_5Min.csv. Uses the same
ALPACA_KEY_ID / ALPACA_SECRET_KEY as the bot (paper keys work for market data).
"""
from __future__ import annotations

import argparse
import os
import sys
import time
from datetime import datetime, timedelta, timezone

import pandas as pd
import requests

from common import data_dir, load_settings

DATA_URL = "https://data.alpaca.markets/v2/stocks/bars"


def fetch(symbol: str, start: datetime, end: datetime, timeframe: str) -> pd.DataFrame:
    headers = {
        "APCA-API-KEY-ID": os.environ["ALPACA_KEY_ID"],
        "APCA-API-SECRET-KEY": os.environ["ALPACA_SECRET_KEY"],
    }
    params = {
        "symbols": symbol,
        "timeframe": timeframe,
        "start": start.isoformat().replace("+00:00", "Z"),
        "end": end.isoformat().replace("+00:00", "Z"),
        "feed": "iex",
        "adjustment": "all",
        "limit": 10000,
    }
    rows: list[dict] = []
    while True:
        for attempt in range(5):
            r = requests.get(DATA_URL, headers=headers, params=params, timeout=30)
            if r.status_code != 429:
                break
            time.sleep(2 ** attempt)  # rate limited: back off
        if r.status_code in (401, 403):
            sys.exit("Alpaca refused the keys (401/403). Check ALPACA_KEY_ID / ALPACA_SECRET_KEY.")
        r.raise_for_status()
        body = r.json()
        rows += (body.get("bars") or {}).get(symbol, [])
        token = body.get("next_page_token")
        if not token:
            break
        params["page_token"] = token
    if not rows:
        return pd.DataFrame()
    df = pd.DataFrame(rows).rename(columns={"t": "time", "o": "open", "h": "high", "l": "low", "c": "close", "v": "volume"})
    return df[["time", "open", "high", "low", "close", "volume"]]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--symbols", default="SPY,QQQ")
    ap.add_argument("--days", type=int, default=365)
    ap.add_argument("--timeframe", default="5Min")
    args = ap.parse_args()

    load_settings()
    if not os.environ.get("ALPACA_KEY_ID") or not os.environ.get("ALPACA_SECRET_KEY"):
        sys.exit("Missing ALPACA_KEY_ID / ALPACA_SECRET_KEY (same place the bot reads them).")

    end = datetime.now(timezone.utc) - timedelta(minutes=20)  # free plan: skip the newest 15 min
    start = end - timedelta(days=args.days)
    out_dir = data_dir() / "bars"
    out_dir.mkdir(parents=True, exist_ok=True)
    for sym in [s.strip().upper() for s in args.symbols.split(",") if s.strip()]:
        df = fetch(sym, start, end, args.timeframe)
        path = out_dir / f"{sym}_{args.timeframe}.csv"
        df.to_csv(path, index=False)
        print(f"{sym}: {len(df)} bars -> {path}")


if __name__ == "__main__":
    main()
