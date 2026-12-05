// Revokes the agent's session everywhere it lives. Prints the cost first.
// Usage: node scripts/altana/revoke-session.ts [--quote]
import { readSessionFile, revokeAgentSession } from "altana";
import { printQuote, setup } from "./common.ts";

const { cfg, client, admin } = setup();
const { session } = readSessionFile(cfg.sessionFile);
const wallet = await client.createWallet({ signer: admin });

console.log("Cost:");
printQuote(await client.quoteRevokeSession({ wallet, signer: admin, session: session.publicKey }));
if (process.argv.includes("--quote")) process.exit(0);

const result = await revokeAgentSession(cfg, admin);
console.log(`Revoke: ${result.status}, tx ${result.transactionHash}`);
for (const leg of result.legs) console.log(`  ${leg.kind} ${leg.status}${leg.reason ? `: ${leg.reason}` : ""}`);
