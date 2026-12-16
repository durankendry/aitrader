// Old burner wallet tools (bot/pump-wallet.json, from the first pump.fun version).
//   npm run pump:wallet                 -> show its address and balance
//   npm run pump:wallet -- send <addr>  -> send all its SOL (minus the fee) to <addr>
import { Connection, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { loadWallet, walletFile } from "./pump/wallet.ts";
import "./config.ts";

const kp = await loadWallet();
if (!kp) {
  console.log(`No old burner wallet found (${walletFile()}). Nothing to do.`);
  process.exit(0);
}
const conn = new Connection(process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com", "confirmed");
const lamports = BigInt(await conn.getBalance(kp.publicKey));
console.log(`Old burner wallet: ${kp.publicKey.toBase58()}\nBalance: ${Number(lamports) / 1e9} SOL`);

const [cmd, to] = process.argv.slice(2);
if (cmd === "send") {
  if (!to) throw new Error("Usage: npm run pump:wallet -- send <destination address>");
  const dest = new PublicKey(to);
  const fee = 5000n;
  if (lamports <= fee) throw new Error("Not enough SOL to cover the network fee.");
  const { blockhash } = await conn.getLatestBlockhash();
  const msg = new TransactionMessage({
    payerKey: kp.publicKey,
    recentBlockhash: blockhash,
    instructions: [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: dest, lamports: lamports - fee })],
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  await tx.sign([kp]);
  const sig = await conn.sendRawTransaction(tx.serialize());
  console.log(`Sent ${Number(lamports - fee) / 1e9} SOL to ${to}\nhttps://solscan.io/tx/${sig}`);
  console.log("It can take a few seconds to show up. Any memecoin tokens left in this wallet are not moved.");
}
