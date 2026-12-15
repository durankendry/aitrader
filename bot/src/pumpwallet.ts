// Creates the bot's burner wallet (once) and shows its address and balance.
import { Connection } from "@solana/web3.js";
import { createWallet, loadWallet, WALLET_FILE } from "./pump/wallet.ts";
import "./config.ts";

let kp = await loadWallet();
if (!kp) {
  kp = await createWallet();
  console.log(`Created a new burner wallet. Its key is saved in ${WALLET_FILE}`);
  console.log("Back that file up somewhere private. Anyone with it can take the funds. Never share or upload it.");
}
const conn = new Connection(process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com", "confirmed");
const bal = Number(await conn.getBalance(kp.publicKey)) / 1e9;
console.log(`\nBurner wallet address (send SOL here from Phantom):\n${kp.publicKey.toBase58()}\n`);
console.log(`Balance: ${bal} SOL`);
