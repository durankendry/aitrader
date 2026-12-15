# AItrader bot (paper trading)

A day-trading bot that trades stocks on an **Alpaca paper account** (fake money), follows hard safety limits, and texts you on **Telegram**. You can control it from your phone.

## What it does

- Every minute during market hours it checks each stock in `SYMBOLS` on 5-minute bars.
- **Crypto runs 24/7**, nights and weekends included: `CRYPTO_SYMBOLS` (default BTC/USD, ETH/USD, SOL/USD) uses the same strategy and limits. Crypto positions are not sold at the stock market close. Set `CRYPTO_SYMBOLS=` (empty) to turn it off.
- **Test strategy:** buys when the 9-bar EMA crosses above the 21-bar EMA, sells when it crosses back below. It is there to prove the system works on paper, not to make money.
- **Safety limits (plain code, not AI):**
  - at most `MAX_POSITION_USD` per symbol and `MAX_OPEN_POSITIONS` at once
  - sells a position at `STOP_LOSS_PCT` down or `TAKE_PROFIT_PCT` up
  - after losing `DAILY_LOSS_LIMIT_USD` in a day it sells everything and stops
  - no new trades in the first 15 or last 30 minutes of the session
  - sells all stock positions 10 minutes before the close (no overnight stock holds)
  - live trading is refused unless you set both `ALPACA_MODE=live` and `ALLOW_LIVE=yes`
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
- Code: `src/index.ts` (main loop and commands), `src/risk.ts` (limits), `src/strategy.ts`, `src/alpaca.ts`, `src/telegram.ts`
