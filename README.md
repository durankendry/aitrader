# aitrader

A React + Vite trading dashboard.

## Tabs

- **Dashboard**: placeholder for the trading overview.
- **Phantom Wallet**: connect your Phantom (Solana) wallet to see your address, SOL balance, token balances and the last 10 transactions, each linked to Solscan. It is read-only: it never asks for signatures, seed phrases or private keys.

## Run it

```bash
npm install
npm run dev
```

Open the local URL in a browser with the Phantom extension installed and go to the Phantom Wallet tab.

The public Solana RPC is rate-limited. For reliable loading, copy `.env.example` to `.env` and set `VITE_SOLANA_RPC_URL` to your own endpoint (Helius, QuickNode, Alchemy, etc.).
