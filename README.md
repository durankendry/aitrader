# aitrader

A React + Vite trading dashboard.

## Tabs

- **Live** (opens first): one screen for everything happening right now. A desk for every bot (stocks, EU pre-market, crypto, options, swing, pump.fun) with its latest trades floating above it, today's P&L in $ and SOL, every open position, the balance of each Alpaca account and the pump.fun wallet, your Phantom wallet's SOL (view only), a trade tape across all bots, and the KenAI chain-of-command chatter. A ✋ banner shows when a trade waits on your sign-off. It is read-only: it only listens to the bot's local stream on `127.0.0.1:8787` and can't place orders or sign anything. If the bot is off it shows a red "Bot is OFF" banner and no data (demo only on request).
- **Dashboard**: live prices for SOL, BTC, ETH, JUP, BONK and JTO with 24h change and 7-day sparklines, a price chart for the selected coin (24H / 7D / 30D / 90D) with range high/low, volume and market cap, and your SOL holdings in USD if Phantom is already connected. Data comes from CoinGecko's free API and refreshes every minute. Edit `WATCHLIST` in `src/lib/market.ts` to change the coins.
- **KenAI Office**: a live view of the bot's agents at their desks, with speech bubbles, trade tickets moving from desk to desk, office chatter, and a CEO inbox for any trade waiting on you (Kenai signs off on trades by default). It connects to the bot on your PC (see [bot/README.md](bot/README.md#kenai-office-agent-chain-of-command)). If the bot is off it says so in a red banner; a fake demo only plays if you press "Show a fake demo instead", under a yellow FAKE TRADES stripe.
- **Phantom Wallet**: connect your Phantom (Solana) wallet to see your address, SOL balance, token balances and the last 10 transactions, each linked to Solscan. It is read-only: it never asks for signatures, seed phrases or private keys.

## Run it

```bash
npm install
npm run dev
```

Open the local URL in a browser with the Phantom extension installed and go to the Phantom Wallet tab.

The public Solana RPC is rate-limited. For reliable loading, copy `.env.example` to `.env` and set `VITE_SOLANA_RPC_URL` to your own endpoint (Helius, QuickNode, Alchemy, etc.).

## Trading bot

The `bot/` folder has a paper-trading bot (Alpaca) with hard safety limits and Telegram alerts and commands. See [bot/README.md](bot/README.md).
