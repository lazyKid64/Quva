// The wallet's balances and the agent session's caps, expiry, state and spending today.
// Usage: node scripts/altana/status.ts
import { existsSync } from "node:fs";
import { formatEther } from "viem";
import { explorerUrl, keyFromEnv, loadSession, readState, sessionState, capUsage } from "altana";
import { setup, usdc } from "./common.ts";

const { cfg, client, admin } = setup();
const wallet = await client.createWallet({ signer: admin });
const { native, tokens } = await client.balances({ wallet, tokens: [cfg.network.usdc] });
const held = tokens?.[0];
console.log(`Wallet ${wallet.address} on ${cfg.network.name}`);
console.log(`  ${formatEther(native)} CELO, ${held?.ok ? usdc(held.raw) : "USDC unreadable"}`);

if (!existsSync(cfg.sessionFile)) {
  console.log("No session yet. Run scripts/altana/grant-session.ts.");
  process.exit(0);
}
const { session, file } = loadSession(cfg.sessionFile, keyFromEnv("ALTANA_SESSION_KEY"));
console.log(`Session key ${session.signer.address} (${explorerUrl(cfg, session)})`);
console.log(`  state:   ${await sessionState(cfg, session, file)}`);
console.log(`  expires: ${new Date(session.expiry * 1000).toISOString()}`);
for (const cap of await capUsage(cfg, session, readState(cfg.stateFile).ledger)) {
  console.log(`  cap ${usdc(cap.limit)} per ${cap.period}: spent ${usdc(cap.spent)} (account ${usdc(cap.onChain)}, x402 ${usdc(cap.x402)}), left ${usdc(cap.remaining)}`);
}
