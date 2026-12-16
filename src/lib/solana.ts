// Read-only Solana JSON-RPC helpers (no SDK needed).
export const RPC_URL: string =
  import.meta.env.VITE_SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const LAMPORTS_PER_SOL = 1_000_000_000;

let nextId = 1;

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  if (!res.ok) throw new Error(`RPC ${method} failed: HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(`RPC ${method} failed: ${body.error.message}`);
  return body.result as T;
}

export async function getSolBalance(address: string): Promise<number> {
  const result = await rpc<{ value: number }>("getBalance", [address, { commitment: "confirmed" }]);
  return result.value / LAMPORTS_PER_SOL;
}

export interface TokenBalance {
  mint: string;
  amount: number;
  decimals: number;
  program: "spl-token" | "token-2022";
}

interface ParsedTokenAccount {
  account: {
    data: {
      parsed: {
        info: { mint: string; tokenAmount: { uiAmount: number | null; decimals: number } };
      };
    };
  };
}

async function tokensForProgram(address: string, programId: string): Promise<TokenBalance[]> {
  const result = await rpc<{ value: ParsedTokenAccount[] }>("getTokenAccountsByOwner", [
    address,
    { programId },
    { encoding: "jsonParsed", commitment: "confirmed" },
  ]);
  return result.value.map(({ account }) => {
    const info = account.data.parsed.info;
    return {
      mint: info.mint,
      amount: info.tokenAmount.uiAmount ?? 0,
      decimals: info.tokenAmount.decimals,
      program: programId === TOKEN_PROGRAM ? "spl-token" : "token-2022",
    };
  });
}

export async function getTokenBalances(address: string): Promise<TokenBalance[]> {
  const [classic, t22] = await Promise.all([
    tokensForProgram(address, TOKEN_PROGRAM),
    tokensForProgram(address, TOKEN_2022_PROGRAM),
  ]);
  return [...classic, ...t22]
    .filter((t) => t.amount > 0)
    .sort((a, b) => b.amount - a.amount);
}

export interface TxSummary {
  signature: string;
  blockTime: number | null;
  ok: boolean;
}

export async function getRecentActivity(address: string, limit = 10): Promise<TxSummary[]> {
  const result = await rpc<{ signature: string; blockTime: number | null; err: unknown }[]>(
    "getSignaturesForAddress",
    [address, { limit, commitment: "confirmed" }],
  );
  return result.map((s) => ({ signature: s.signature, blockTime: s.blockTime, ok: s.err == null }));
}

export const shorten = (s: string, n = 4) => (s.length > 2 * n + 3 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);
export const solscanTx = (sig: string) => `https://solscan.io/tx/${sig}`;
export const solscanAccount = (addr: string) => `https://solscan.io/account/${addr}`;
export const solscanToken = (mint: string) => `https://solscan.io/token/${mint}`;
