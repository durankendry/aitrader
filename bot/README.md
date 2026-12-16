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

## Pump.fun (high risk)

Optional. Trades brand-new Solana memecoins on pump.fun. Most of these coins go to zero; only use money you are fine losing.

How it trades: it watches every new launch (PumpPortal's free feed), buys a coin only if it has a name, the creator's own first buy was 0.2–3 SOL and the market cap is still small, then sells at **+50%**, **-25%**, or after **5 minutes**, whichever comes first. One buy every 2 minutes at most, 2 coins at once, 0.01 SOL each. It stops buying when the wallet drops to 0.01 SOL. All of these are settings in `.env`.

It uses its **own burner wallet**, never your Phantom wallet.

1. **Practice first** (fake trades, real prices, no wallet needed). In `.env` set `PUMP_ENABLED=yes` and `PUMP_MODE=practice`, then `npm start`. Watch the Telegram texts for a while.
2. **Go live:** run `npm run pump:wallet`. It creates `pump-wallet.json` (your burner's key, git-ignored; back it up privately and never share it) and prints an address. In Phantom, send your test SOL to that address. Run `npm run pump:wallet` again to see the balance, then set `PUMP_MODE=live` in `.env` and restart with `npm start`.

Telegram commands: `/pump` status, `/pumpstop` no new buys, `/pumpstart` resume, `/pumpsell` sell all coins now. `/stop` and `/flatten` also cover pump.fun.

Costs: each round trip pays about 1% pump.fun fees plus 0.5% PumpPortal fees each way, plus a tiny network fee. The bot closes each coin's token account after selling to get back its ~0.002 SOL deposit.
