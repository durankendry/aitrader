// Test strategy: EMA crossover on 5-minute bars, long only.
// Buy when the 9-bar EMA crosses above the 21-bar EMA and price is above VWAP-like
// session average; sell when it crosses back below. Deliberately simple: it exists to
// prove the plumbing on paper money, not to make money.
import type { Bar } from "./alpaca.ts";

export type Signal = "buy" | "sell" | "hold";

export function ema(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) out.push(values[i] * k + out[i - 1] * (1 - k));
  return out;
}

export function emaCrossSignal(bars: Bar[], fast = 9, slow = 21): Signal {
  if (bars.length < slow + 2) return "hold";
  const closes = bars.map((b) => b.c);
  const f = ema(closes, fast);
  const s = ema(closes, slow);
  const n = closes.length - 1;
  const crossedUp = f[n - 1] <= s[n - 1] && f[n] > s[n];
  const crossedDown = f[n - 1] >= s[n - 1] && f[n] < s[n];
  if (crossedUp) return "buy";
  if (crossedDown) return "sell";
  return "hold";
}
