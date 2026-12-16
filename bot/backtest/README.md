# Strategy tester + paper scorecard (Python 3.10+)

Two Python tools that answer "is this strategy any good?" before real money is used.
They only read data and write reports. They never place orders and never touch keys
beyond reading `ALPACA_KEY_ID` / `ALPACA_SECRET_KEY` for market data.

| Script | What it does | Writes |
|---|---|---|
| `fetch_bars.py` | Downloads 5-minute bars from Alpaca (free IEX feed) | `D:\obsid\data\bars\SYM_5Min.csv` |
| `strategy_test.py` | vectorbt sweep of every parameter combo + walk-forward test on unseen days, verdict PASS/FAIL | vault `AIBotTrader/Backtests/`, `D:\obsid\data\reports\` |
| `scorecard.py` | Grades the bot's journaled paper trades with a go-live checklist (Risk Rules) + quantstats HTML report | vault `AIBotTrader/Scorecards/`, `D:\obsid\data\reports\` |

Strategies: `orb` (opening-range breakout, long only) and `ema` (the bot's current EMA
crossover). Every trade is scored in R = profit / planned loss at the stop.

## Windows setup (PowerShell, once)

```powershell
cd D:\obsid\aitrader
$env:PIP_CACHE_DIR = "D:\obsid\pip-cache"   # C: is full, keep pip's cache on D:
D:\obsid\venv\Scripts\python.exe -m pip install -r bot\backtest\requirements.txt
D:\obsid\venv\Scripts\python.exe bot\backtest\strategy_test.py --demo   # fake data: should say FAIL
```

## Use

```powershell
cd D:\obsid\aitrader
D:\obsid\venv\Scripts\python.exe bot\backtest\fetch_bars.py --symbols SPY,QQQ --days 365
D:\obsid\venv\Scripts\python.exe bot\backtest\strategy_test.py --strategy orb
D:\obsid\venv\Scripts\python.exe bot\backtest\strategy_test.py --strategy ema
# after some paper trading days:
D:\obsid\venv\Scripts\python.exe bot\backtest\scorecard.py
```

Useful options: `--slippage 0.001` (be harsher), `--folds 6`, `--min-avg-r 0.15`,
`scorecard.py --days 7` (last week only), `scorecard.py --bots options`.

Paths can be changed with `BACKTEST_DATA_DIR`, `VAULT_DIR` and `JOURNAL_DATA_DIR`.

## How to read the verdicts

- **Backtest PASS** = worth paper trading, nothing more. FAIL = don't trade it.
- **Scorecard READY** = every Risk Rules check passed on paper; Kenai/kendry still decide
  before setting `ALLOW_LIVE=yes`.
- Simplifications: entries fill at the signal bar's close plus slippage; the 3-trades/day cap
  isn't simulated (the report shows trades/day); IEX bars are thinner than the full market.
