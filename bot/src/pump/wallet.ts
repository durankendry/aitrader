// The old pump.fun burner wallet from the first version (a Solana keypair file).
// Looked up in: PUMP_OLD_WALLET_FILE, then D:\obsid\secrets\wallets\pump-wallet.json, then bot/pump-wallet.json.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Keypair } from "@solana/web3.js";

export function walletFile(): string {
  const candidates = [
    process.env.PUMP_OLD_WALLET_FILE,
    "D:\\obsid\\secrets\\wallets\\pump-wallet.json",
    fileURLToPath(new URL("../../pump-wallet.json", import.meta.url)),
  ].filter((p): p is string => !!p);
  return candidates.find((p) => existsSync(p)) ?? candidates[candidates.length - 1];
}

export async function loadWallet(): Promise<Keypair | null> {
  const file = walletFile();
  if (!existsSync(file)) return null;
  const bytes = Uint8Array.from(JSON.parse(readFileSync(file, "utf8")) as number[]);
  return Keypair.fromSecretKey(bytes);
}
