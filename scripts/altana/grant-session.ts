// Grants the agent's session on the stablecoin: it may only call transfer(address,uint256) on that token, spend
// within an hourly and a daily cap (the caps also pay the relay fees, in the stablecoin, so the agent needs no
// CELO), and pay x402 in it. Expires in 7 days. Prints the cost first.
// Usage: node scripts/altana/grant-session.ts [dailyCapUsdc=5] [hourlyCapUsdc=2] [--quote]
import { parseUnits } from "viem";
import { signerFromPrivateKey } from "@altananetwork/sdk";
import { keyFromEnv, saveSession } from "altana";
import { printQuote, setup, usdc } from "./common.ts";

const { cfg, client, admin } = setup();
const [daily = "5", hourly = "2"] = process.argv.filter((a) => /^\d+(\.\d+)?$/.test(a));
const dayCap = parseUnits(daily, 6);
const hourCap = parseUnits(hourly, 6);
const quoteOnly = process.argv.includes("--quote");

const wallet = await client.createWallet({ signer: admin });
const token = cfg.network.usdc;
const options = {
  wallet,
  signer: admin,
  sessionSigner: signerFromPrivateKey(keyFromEnv("ALTANA_SESSION_KEY")),
  permissions: {
    calls: [{ to: token, signature: "transfer(address,uint256)" }],
    spend: [
      { limit: dayCap, period: "day" as const, token },
      { limit: hourCap, period: "hour" as const, token },
    ],
  },
  expiry: Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60,
  x402Tokens: [token],
  // Relay fees in the stablecoin. The token is already capped, so these caps bound fees and payments together.
  feeToken: token,
};

console.log(`Session for ${wallet.address}: ${usdc(dayCap)} a day and ${usdc(hourCap)} an hour (fees included),`);
console.log(`  transfer(address,uint256) on ${token} only, 7 days.`);
console.log("Cost:");
printQuote(await client.quoteGrantSession(options));
if (quoteOnly) process.exit(0);

const session = await client.grantSession(options);
saveSession(cfg.sessionFile, session, session.transactionHash);
console.log(`Granted: ${session.status}, tx ${session.transactionHash}`);
console.log(`Saved the public half to ${cfg.sessionFile} (the key stays in .env as ALTANA_SESSION_KEY).`);
for (const leg of session.legs) console.log(`  ${leg.kind} ${leg.status}${leg.reason ? `: ${leg.reason}` : ""}`);
