# Strategy tester + paper scorecard (Python 3.10-3.14)

Two Python tools that answer "is this strategy any good?" before real money is used.
They only read data and write reports. They never place orders and never touch keys
beyond reading `ALPACA_KEY_ID` / `ALPACA_SECRET_KEY` for market data.

| Script | What it does | Writes |
|---|---|---|
| `fetch_bars.py` | Downloads 5-minute bars from Alpaca (free IEX feed) | `D:\obsid\data\bars\SYM_5Min.csv` |
| `strategy_test.py` | vectorbt sweep of every parameter combo + walk-forward test on unseen days, verdict PASS/FAIL | vault `AIBotTrader/Backtests/`, `D:\obsid\data\reports\` |
| `swing_test.py` | Slower ETF strategies held for days/weeks (trend, momentum rotation, RSI(2) dip-buy), walk-forward by year vs holding the same ETFs | vault `AIBotTrader/Backtests/` |
| `scorecard.py` | Grades the bot's journaled paper trades with a go-live checklist (Risk Rules) + quantstats HTML report | vault `AIBotTrader/Scorecards/`, `D:\obsid\data\reports\` |

Strategies (all long only, flat by the close): `orb` (opening-range breakout), `ema` (the
bot's current EMA crossover), `vwap` (VWAP pullback) and `gap` (gap-and-go). Each one is also
tried with day filters: `trend` (only after yesterday closed above its 20-day average) and
`vol` (only on high- or low-volatility days). The walk-forward test picks the filter too.
Every trade is scored in R = profit / planned loss at the stop. With no `--strategy` it runs
all four and writes a summary note.

## Windows setup (PowerShell, once)

vectorbt doesn't run on Python 3.15 yet, so the tester gets its own Python 3.13 venv
(`D:\obsid\venv-bt`), made with uv. Everything stays on D: because C: is full.

```powershell
cd D:\obsid\aitrader
$env:PIP_CACHE_DIR = "D:\obsid\pip-cache"
$env:UV_CACHE_DIR = "D:\obsid\uv-cache"
$env:UV_PYTHON_INSTALL_DIR = "D:\obsid\uv-python"
D:\obsid\venv\Scripts\python.exe -m pip install uv
D:\obsid\venv\Scripts\python.exe -m uv venv --python 3.13 D:\obsid\venv-bt
D:\obsid\venv\Scripts\python.exe -m uv pip install --python D:\obsid\venv-bt\Scripts\python.exe -r bot\backtest\requirements.txt
D:\obsid\venv-bt\Scripts\python.exe bot\backtest\strategy_test.py --demo   # fake data: should say FAIL
```

## Use

```powershell
cd D:\obsid\aitrader
D:\obsid\venv-bt\Scripts\python.exe bot\backtest\fetch_bars.py --symbols SPY,QQQ --days 365
D:\obsid\venv-bt\Scripts\python.exe bot\backtest\strategy_test.py                  # all strategies
D:\obsid\venv-bt\Scripts\python.exe bot\backtest\strategy_test.py --strategy vwap  # just one
D:\obsid\venv-bt\Scripts\python.exe bot\backtest\swing_test.py                     # swing ETFs (Yahoo daily data)
# after some paper trading days:
D:\obsid\venv-bt\Scripts\python.exe bot\backtest\scorecard.py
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
