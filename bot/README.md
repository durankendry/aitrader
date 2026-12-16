# AItrader bot (paper trading)

A day-trading bot that trades stocks on an **Alpaca paper account** (fake money), follows hard safety limits, and texts you on **Telegram**. You can control it from your phone.

## What it does

- Every minute during market hours it checks each stock in `SYMBOLS` on 5-minute bars.
- **Crypto runs 24/7**, nights and weekends included: `CRYPTO_SYMBOLS` (default BTC/USD, ETH/USD, SOL/USD) uses the same strategy and limits. Crypto positions are not sold at the stock market close. Set `CRYPTO_SYMBOLS=` (empty) to turn it off.
- **Test strategy:** buys when the 9-bar EMA crosses above the 21-bar EMA, sells when it crosses back below. It is there to prove the system works on paper, not to make money.
- **Safety limits (plain code, not AI), matching your vault's Risk Rules by default:**
  - each trade is sized so hitting the stop loses at most `RISK_PER_TRADE_USD` ($0.20), and never more than `MAX_POSITION_USD` ($15). Fractional shares make that possible.
  - at most `MAX_OPEN_POSITIONS` (1) at once and `MAX_TRADES_PER_DAY` (3)
  - sells a position at `STOP_LOSS_PCT` (1%) down or `TAKE_PROFIT_PCT` (2%) up, so 2:1 reward-to-risk
  - after losing `DAILY_LOSS_LIMIT_USD` ($0.60) in a day it sells everything and stops; no new trades after losing `WEEKLY_LOSS_LIMIT_USD` ($1.20) over 7 days
  - no new trades in the first 15 or last 30 minutes of the session
  - sells all stock positions 10 minutes before the close (no overnight stock holds)
  - live trading is refused unless you set both `ALPACA_MODE=live` and `ALLOW_LIVE=yes`
- **Journal:** every closed trade goes into the Obsidian vault. Stock and crypto trades each get a note in `AIBotTrader/Journal/Trades/` using the Trade Journal Entry fields (entry, stop, exit, P&L, R multiple). Every trade, options and pump.fun included, is also a row in that day's `AIBotTrader/Journal/YYYY-MM-DD Bot Journal.md`, which shows win rate, P&L, exit reasons and results by hour. Raw data is kept in `D:\obsid\data\journal`. Set `JOURNAL=off` to turn it off.
- **Telegram:** a message on every buy and sell, a summary after the close, and these commands:
  - `/status`: account, today's P&L, open positions
  - `/stop`: no new trades (keeps open positions)
  - `/start`: resume
  - `/flatten`: cancel orders, sell everything, and stop

Only messages from your own chat id are obeyed.

## Setup on Windows (PowerShell)

From the `aitrader` folder:

```
git checkout trading-bot
cd bot
npm install
copy .env.example .env
notepad .env
```

In Notepad, paste your keys from your vault after the `=` signs:

- `ALPACA_KEY_ID` and `ALPACA_SECRET_KEY`: your Alpaca **paper** keys
- `TELEGRAM_BOT_TOKEN`: the token from @BotFather

Save and close. Then send your bot "hi" in Telegram and run:

```
npm run telegram:chatid
```

Copy the `TELEGRAM_CHAT_ID=...` line it prints into `.env` (`notepad .env` again), save, and check everything is connected:

```
npm run check
```

You should see your paper balance in PowerShell and a ✅ message on your phone. Then start the bot:

```
npm start
```

Leave the window open. Crypto trades any time; stocks only trade 9:30 AM to 4:00 PM Eastern on trading days. Press Ctrl+C to stop it.

`.env` holds your keys. It is ignored by git, so it never gets uploaded. Never paste it anywhere.

## For developers

- `npm test`: unit tests for the strategy and the safety limits
- `npm run typecheck`
- Secrets: `scripts\secure-setup.ps1` moves `.env` and wallet files into `D:\obsid\secrets` (locked to your account). The bot reads `D:\obsid\secrets\aitrader.env` (or `AITRADER_SECRETS`) after `bot/.env`.
- Logs: everything the bot prints is also written to `D:\obsid\data\logs\bot\bot-YYYY-MM-DD.log` (`LOG_DIR` to change, `LOG_DIR=off` to disable).
- Code: `src/index.ts` (main loop and commands), `src/risk.ts` (limits), `src/strategy.ts`, `src/alpaca.ts`, `src/telegram.ts`

## KenAI office (agent chain of command)

KenAI is the bot run as a small trading company with you as CEO. Every new stock or crypto trade is a **ticket** that has to pass each desk in order:

| Desk | What it does |
|---|---|
| 🔭 Market Scout | Spots the EMA signal. Can't trade. |
| 📊 Analyst | Writes the ticket: size, stop, target, reason. |
| 🧑‍💼 Head Trader | Approves or rejects. Rejects after 2 losing trades in a day, and for 30 min after exiting the same symbol. |
| 🛡️ Risk Officer | `risk.ts`, plain code, final veto: all the safety limits above, plus a check that the ticket fits the $ cap and $ at-risk limit. |
| 🧭 Kenai | The final sign-off on paper **and** live trades, decided on the spot: it vetoes when the account is down half the daily loss limit ($0.30) or after 2 filled trades in the last hour, otherwise approves. After the sign-off, Risk checks again with fresh numbers. Want it back? Set `OFFICE_APPROVER_LIVE=ceo` (or `OFFICE_APPROVER_PAPER=ceo`) and trades wait for your `/approve <n>` or `/veto <n>` on Telegram or the dashboard; no answer in 2 minutes = veto. |
| ⚡ Execution Desk | The only desk that places orders, and only fully stamped tickets. |
| 📒 Auditor | Logs every finished ticket and its stamps to `AIBotTrader/Office/YYYY-MM-DD KenAI Office.md` in the vault. |

The News Analyst, Pump Scout and Options Desk show up in the office too (their Telegram messages appear as them talking). Kenai also posts a standup every 30 minutes and the close summary. All desks are rules for now; Claude can take over the Analyst, Head Trader and Kenai later without touching the Risk Officer.

**Quiet is not broken:** after 2 losing stock/crypto trades in a day the Head Trader cools off until the next day (UTC) and Telegram says so once (🧊). That memory is saved in `D:\obsid\data\office\desk.json`, so restarting the bot doesn't reset it. Every hour (`HEARTBEAT_MIN`) the bot sends a 💓 note saying it is running and what it's waiting for. Run only one copy of the bot: two copies fight over Telegram ("Conflict" errors) and neither gets your commands.

Telegram: `/office` shows today's ticket count; `/approve <n>` and `/veto <n>` sign off on a ticket (the number can be left out when only one is waiting).

**Watch the office:** the bot streams it on `http://127.0.0.1:8787` (your PC only). Start the bot in one PowerShell window, then the dashboard in a second one:

```powershell
cd D:\obsid\aitrader
npm install
npm run dev
```

Open http://localhost:5173 and click **KenAI Office**. If the bot isn't running, the tab shows a red "Bot is OFF" banner and checks again every 15 seconds; it connects by itself once the bot is up. A fake demo day only plays if you press **Show a fake demo instead**.

**Live tab:** the same stream also carries every bot's trades and, every 15 seconds (`LIVE_POLL_SEC`), the balance and open positions of each account it trades: the main Alpaca account, the options and swing paper accounts (when those bots are on), and the pump.fun wallet. Buys show up when the bot spots a new position; sells come from the journal with their real P&L. The dashboard only reads this stream: keys stay in `D:\obsid\secrets` and never reach the browser.

## EU session (European stocks in US pre-market)

Optional (`EU_ENABLED=yes`), **paper only** for now. Alpaca doesn't let personal accounts trade on Europe's exchanges, but many big European companies are also listed in the US (ASML, SAP, Novo Nordisk `NVO`, Shell `SHEL`, AstraZeneca `AZN`) and so are Europe ETFs (`VGK`, `EZU`). US pre-market runs 4:00 to 9:30 AM ET, which is while Frankfurt, Paris and Amsterdam are open, so European news moves these names then.

How it trades: the same EMA test strategy, the same ticket chain (Scout -> Analyst -> Head Trader -> Risk -> Kenai -> Execution -> Auditor) and the same `risk.ts` limits as the US stock bot. EU trades share the **3 trades a day**, the **$0.60 daily stop** and the **$1.20 weekly stop** with US stocks. No entries in the first 15 minutes of pre-market or after 9:00 AM ET. Every EU position is sold by 9:20 AM ET; if one somehow isn't, it's sold right after the 9:30 open.

Pre-market is thinner than the regular session, so:
- Alpaca only takes **limit orders** then. Buys go in at most 0.3% above the last price and are canceled if they don't fill in 20 seconds. Sells go in up to 1% below and are re-priced every minute until they fill.
- A stock with fewer than 6 five-minute bars in the last hour, or no trade in 15 minutes, is skipped.
- At startup the bot asks Alpaca whether each `EU_SYMBOLS` stock is tradable and fractionable and drops any that aren't.

Turn it on (PowerShell, from `D:\obsid\aitrader\bot`):

```powershell
notepad .env
# add these two lines, save, close Notepad:
#   EU_ENABLED=yes
#   EU_SYMBOLS=ASML,SAP,NVO,SHEL,AZN,VGK,EZU
npm run check   # lists each EU stock as OK or skipped, and how many pre-market bars it has
npm start
```

EU trades show up in the vault journal as bot `eu`.

## News scanner

Optional (`NEWS_ENABLED=yes`). Every minute it reads Alpaca's free news feed (your normal Alpaca keys), scores each headline with plain keyword rules ("beats estimates" +3, "raises guidance" +3, "FDA approves" +4, "downgrade" -2, "SEC investigation" -3, and so on), and checks how the stock is moving today. It texts you headlines scoring ±3 or more when the stock is already moving 1%+ the same way ("✅ moving"), plus any scored headline on your watchlist (⭐). At most 8 texts an hour. Every scored headline is logged in `AIBotTrader/News/YYYY-MM-DD News.md` in the vault.

Telegram: `/news` last 5 headlines, `/newsoff` and `/newson` pause or resume texts.

## Options paper bot

Optional (`OPTIONS_ENABLED=yes`, needs the news scanner on). **Paper only**: there is no live switch. When the news scanner finds a strong, confirmed headline on one of `OPTIONS_SYMBOLS` (liquid names like SPY, AAPL, NVDA), it buys one near-the-money call (bullish) or put (bearish), 1 to 10 days to expiry, delta 0.30 to 0.60, tight bid/ask spread, $150 or less. It sells at -30%, +50%, or 15 minutes before the close, whichever comes first. At most 2 trades and $100 loss a day, one position at a time, one trade per stock per day, and no entries in the first 15 minutes or last hour.

It runs on a **second Alpaca paper account** so its bigger paper dollars never trip the stock bot's $0.60 daily stop. In the Alpaca dashboard, open the account menu (top left), choose **Open New Paper Account**, generate API keys there, and put them in `D:\obsid\secrets\aitrader.env` as `OPTIONS_ALPACA_KEY_ID` and `OPTIONS_ALPACA_SECRET_KEY`. Trades are journaled in the vault like the others.

Telegram: `/options` status, `/optionsstop` no new trades, `/optionsstart` resume. `/stop` and `/flatten` also cover options.

## Swing ETF paper bot

Optional (`SWING_ENABLED=yes`). **Paper only.** These are the two strategies that passed the swing backtest (`backtest/swing_test.py`, walk-forward 2011-2026): **trend** (hold each ETF while it is above its 150-day average) and **rotation** (at each month end, hold the 2 ETFs with the best 63-day return, only if it is positive). Half the money follows each. ETFs: SPY, QQQ, IWM, EFA, VGK (Europe), TLT, GLD.

Once a day, 15 minutes before the close, it works out today's plan, sells what is out of it, and sends every buy through the KenAI chain (Head Trader, Risk, Kenai or you, Execution, Auditor). It manages a `SWING_CAPITAL_USD` slice ($20 by default) of its **own Alpaca paper account**, because the day bot sells every stock at the close. Hard rules (`src/swing/rules.ts`): never add to a losing position, an emergency stop 20% under the entry, no new buys after a 25% drop from the peak, no buying without cash, and no orders under $1. Its state (cash, peak) lives in `D:\obsid\data\swing\state.json`.

Setup: open a third paper account in the Alpaca dashboard (account menu, **Open New Paper Account**), make API keys there, and put them in `D:\obsid\secrets\aitrader.env` as `SWING_ALPACA_KEY_ID` and `SWING_ALPACA_SECRET_KEY`, then set `SWING_ENABLED=yes`.

Telegram: `/swing` status, `/swingstop` no new buys, `/swingstart` resume. `/stop` and `/flatten` also cover swing. Grade it with `backtest\scorecard.py --bots swing`.

## Pump.fun (high risk)

Optional. Day-trades hot Solana memecoins on pump.fun. Most of these coins go to zero and rugs happen within a single block; only use money you are fine losing.

**How it picks coins:** every 20 seconds it scans the busiest pump.fun coins (GeckoTerminal) and buys ones with 30+ different buyers in the last 5 minutes, more buys than sells, price up 3–100% in 5 minutes, and a market cap between $8k and $2M. Busiest first, up to 3 at once, one buy every 20 seconds, 0.01 SOL each.

**How it gets out:** it streams every trade on the coins it holds and checks these on each trade:
- one trade drops the price 12% or more: sell now (rug or dump)
- down 15%: stop-loss
- once up 15%, sell if it falls 10% from its peak (trailing stop)
- up 100%: take profit
- 4 minutes max

It stops buying for the day after losing 0.03 SOL. Every number is a setting in `.env`.

**Speed:** orders go through PumpPortal's Lightning API (about 1% fee per side), with a higher priority fee and 40% slippage on sells so getting out wins over the exact price.

### Setup
1. Go to https://pumpportal.fun/trading-api/setup, click **Create Wallet & API Key**, and save all three values in your vault (they can't be recovered).
2. Send SOL to that wallet's public address (at least 0.02 SOL; the trade stream also costs a tiny amount from it).
3. In `.env` set `PUMP_ENABLED=yes`, `PUMP_MODE=practice`, `PUMP_API_KEY=` your key, and `PUMP_WALLET_ADDRESS=` the public address. Never put the private key in `.env`.
4. `npm start`. Practice mode simulates fills at live prices. When you're happy, set `PUMP_MODE=live` and restart.

Telegram: `/pump` status, `/pumpstop` no new buys, `/pumpstart` resume, `/pumpsell` sell all now. `/stop` and `/flatten` also cover pump.fun.

**Old burner wallet** (from the first version): `npm run pump:wallet` shows its balance, and `npm run pump:wallet -- send <address>` moves its SOL to another wallet, such as the PumpPortal one.
