import { formatUnits, parseUnits } from "viem";

/** tUSD8 has 6 decimals. All amount input and output in the app goes through these helpers. */
export const TOKEN_DECIMALS = 6;

/** "2.50", "2.5" or "2" → 2_500_000n. Throws on anything that isn't a plain amount. */
export function toUnits(amount: string): bigint {
  const clean = amount.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d+(\.\d{0,6})?$/.test(clean)) throw new Error(`"${amount}" is not an amount`);
  return parseUnits(clean, TOKEN_DECIMALS);
}

/** 2_500_000n → "2.50", for places that name the token once. */
export function fmtNum(units: bigint | string | number): string {
  const value = Number(formatUnits(BigInt(units), TOKEN_DECIMALS));
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
}

/** 2_500_000n → "2.50 tUSD8". */
export function fmt(units: bigint | string | number): string {
  return `${fmtNum(units)} tUSD8`;
}
