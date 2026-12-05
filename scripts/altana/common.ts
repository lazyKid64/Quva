// Shared setup for the Altana owner scripts. Run from the repo root after `pnpm --filter altana build`.
import { formatUnits } from "viem";
import { signerFromPrivateKey, type SessionQuote } from "@altananetwork/sdk";
import { altanaClient, keyFromEnv, loadAltanaEnv } from "altana";

process.loadEnvFile(".env");

export function setup() {
  const cfg = loadAltanaEnv();
  // Testnet only until the owner decides otherwise.
  if (cfg.network.name !== "celo-sepolia") throw new Error("These scripts run on celo-sepolia only.");
  const client = altanaClient(cfg);
  const admin = signerFromPrivateKey(keyFromEnv("ALTANA_ADMIN_KEY"));
  return { cfg, client, admin };
}

export const usdc = (amount: bigint) => `${formatUnits(amount, 6)} USDC`;

export function printQuote(quote: SessionQuote): void {
  for (const line of quote.lines) {
    console.log(`  ${line.kind} leg on ${line.chainId}: fee ${line.fee ?? "?"} (token ${line.feeToken}), value ${line.value}`);
  }
  for (const b of quote.balances) {
    const amount = (v: bigint) => `${formatUnits(v, b.decimals)} ${b.symbol}`;
    console.log(`  ${b.address} holds ${amount(b.balance)}, needs ${amount(b.needed)}: ${b.sufficient ? "enough" : "NOT ENOUGH"}`);
  }
  if (!quote.complete) console.log("  (quote incomplete: some legs are priced later)");
}
