// The bot's own burner wallet. Its key lives only in bot/pump-wallet.json (git-ignored).
// Never put your main Phantom wallet's key here.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Keypair } from "@solana/web3.js";

export const WALLET_FILE = fileURLToPath(new URL("../../pump-wallet.json", import.meta.url));

export async function loadWallet(): Promise<Keypair | null> {
  if (!existsSync(WALLET_FILE)) return null;
  const bytes = Uint8Array.from(JSON.parse(readFileSync(WALLET_FILE, "utf8")) as number[]);
  return Keypair.fromSecretKey(bytes);
}

export async function createWallet(): Promise<Keypair> {
  if (existsSync(WALLET_FILE)) throw new Error(`${WALLET_FILE} already exists; not overwriting it.`);
  const kp = await Keypair.generate();
  writeFileSync(WALLET_FILE, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  return kp;
}
