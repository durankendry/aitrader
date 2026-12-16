# aitrader

A React + Vite trading dashboard.

## Tabs

- **Dashboard**: live prices for SOL, BTC, ETH, JUP, BONK and JTO with 24h change and 7-day sparklines, a price chart for the selected coin (24H / 7D / 30D / 90D) with range high/low, volume and market cap, and your SOL holdings in USD if Phantom is already connected. Data comes from CoinGecko's free API and refreshes every minute. Edit `WATCHLIST` in `src/lib/market.ts` to change the coins.
- **KenAI Office**: a live view of the bot's agents at their desks, with speech bubbles, trade tickets moving from desk to desk, office chatter, and a CEO inbox for any trade waiting on you (Kenai signs off on trades by default). It connects to the bot on your PC (see [bot/README.md](bot/README.md#kenai-office-agent-chain-of-command)); without the bot it plays a demo.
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
