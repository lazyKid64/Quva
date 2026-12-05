// Live check: can the agent's Altana session pay a Celo Sepolia x402 seller through Celo's facilitator?
// Prints the seller's challenge, then the paid response or the exact error.
// Usage: node scripts/altana/pay-test.ts [url=http://localhost:4021/api/clima/forecast]
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { isAltanaError } from "@altananetwork/sdk";
import { keyFromEnv, loadSession, readState, sessionState, capUsage } from "altana";
import { setup, usdc } from "./common.ts";

const url = process.argv[2] ?? "http://localhost:4021/api/clima/forecast";
const { cfg, client } = setup();
const { session, file } = loadSession(cfg.sessionFile, keyFromEnv("ALTANA_SESSION_KEY"));
console.log(`Session ${session.signer.address} for wallet ${session.walletAddress}: ${await sessionState(cfg, session, file)}`);

const unpaid = await fetch(url);
console.log(`Unpaid: HTTP ${unpaid.status}`);
const challenge = unpaid.headers.get("PAYMENT-REQUIRED");
if (challenge) console.log(JSON.stringify(decodePaymentRequiredHeader(challenge).accepts, null, 2));

try {
  const res = await client.fetchWithX402({ session, url, preferRail: "eip3009" });
  console.log(`Paid: HTTP ${res.status}`);
  for (const [k, v] of res.headers) if (/payment/i.test(k)) console.log(`  ${k}: ${v}`);
  const settlement = res.headers.get("PAYMENT-RESPONSE");
  if (settlement) console.log(JSON.stringify(decodePaymentResponseHeader(settlement), null, 2));
  console.log(await res.text());
} catch (err) {
  console.log("fetchWithX402 threw:");
  if (isAltanaError(err)) {
    console.log({ code: err.code, message: err.message, relayMessage: err.relayMessage, detail: err.detail });
  } else {
    console.log(err);
  }
  process.exitCode = 1;
}
for (const cap of await capUsage(cfg, session, readState(cfg.stateFile).ledger)) console.log(`Cap: spent ${usdc(cap.spent)} of ${usdc(cap.limit)}`);
