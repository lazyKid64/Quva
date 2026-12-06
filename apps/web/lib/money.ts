import { formatUnits, parseUnits } from "viem";

/** USDC has 6 decimals. All dollar input and output in the app goes through these two helpers. */
export const USDC_DECIMALS = 6;

/** "$2.50", "2.5" or "2" → 2_500_000n. Throws on anything that isn't a plain dollar amount. */
export function toUnits(dollars: string): bigint {
  const clean = dollars.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d+(\.\d{0,6})?$/.test(clean)) throw new Error(`"${dollars}" is not a dollar amount`);
  return parseUnits(clean, USDC_DECIMALS);
}

/** 2_500_000n → "$2.50". */
export function fmt(units: bigint | string | number): string {
  const value = Number(formatUnits(BigInt(units), USDC_DECIMALS));
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
}
