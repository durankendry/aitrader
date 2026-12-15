// pump.fun bonding curve math. Account layout (pump program):
// 8-byte discriminator, then u64 virtual_token_reserves, u64 virtual_sol_reserves,
// u64 real_token_reserves, u64 real_sol_reserves, u64 token_total_supply, bool complete.
export interface Curve {
  vToken: bigint; // raw token units (6 decimals)
  vSol: bigint; // lamports
  complete: boolean; // true once the coin has graduated off the curve
}

export function decodeCurve(data: Uint8Array): Curve | null {
  if (data.length < 8 + 5 * 8 + 1) return null;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    vToken: dv.getBigUint64(8, true),
    vSol: dv.getBigUint64(16, true),
    complete: dv.getUint8(48) === 1,
  };
}

const FEE = 0.0125; // pump.fun fee plus PumpPortal fee, roughly, per side

/** SOL you'd get for selling `tokens` (raw units) into the curve, after fees. */
export function sellQuoteSol(c: Curve, tokens: bigint): number {
  if (tokens <= 0n || c.vToken <= 0n) return 0;
  const out = (c.vSol * tokens) / (c.vToken + tokens);
  return (Number(out) / 1e9) * (1 - FEE);
}

/** Raw tokens you'd get for spending `sol` on the curve, after fees. */
export function buyQuoteTokens(c: Curve, sol: number): bigint {
  const lamports = BigInt(Math.floor(sol * (1 - FEE) * 1e9));
  if (lamports <= 0n) return 0n;
  return (c.vToken * lamports) / (c.vSol + lamports);
}
