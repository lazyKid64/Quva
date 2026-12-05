// The Altana demo on Celo Sepolia, one job, through quva-mcp (QUVA_BACKEND=altana):
//   1. A paid x402 call.
//   2. A call over the session's 2 USDC hourly cap: Quva blocks it. Then the same amount sent straight through the
//      session, skipping Quva, to show the account itself refuses it.
//   3. The owner revokes the session in one transaction.
//   4. The agent's next payment: Quva blocks it (TASK_INACTIVE, from the live KeyStore check), and the account
//      refuses the session when it is used directly.
//   5. The job receipt.
// Needs the sellers running with SELLER_NETWORK=celo-sepolia, an active session and .quva/altana-policy.json.
// Afterwards, grant a fresh session with a new ALTANA_SESSION_KEY: a revoked key never comes back.
//   node scripts/altana/demo.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { encodeFunctionData, erc20Abi, parseUnits, type Address } from "viem";
import { isAltanaError } from "@altananetwork/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { keyFromEnv, loadSession, revokeAgentSession } from "altana";
import { setup } from "./common.ts";

const { cfg, client, admin } = setup();
const SELLERS = process.env.E2E_SELLERS_URL ?? "http://localhost:4021";
const job = `demo-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;
const { session } = loadSession(cfg.sessionFile, keyFromEnv("ALTANA_SESSION_KEY"));

const mcp = new Client({ name: "quva-altana-demo", version: "0.0.0" });
await mcp.connect(
  new StdioClientTransport({
    command: "node",
    args: ["packages/mcp/dist/index.js"],
    env: { ...(process.env as Record<string, string>), QUVA_BACKEND: "altana", QUVA_JOB: job },
    stderr: "inherit",
  }),
);

async function call(name: string, args: Record<string, unknown> = {}) {
  const res = await mcp.callTool({ name, arguments: args });
  const out = JSON.parse((res.content as { text: string }[])[0].text);
  console.log(`${name} ${JSON.stringify(args)}\n  -> ${out.status}${out.code ? ` ${out.code}` : ""}${out.reason ? `: ${out.reason}` : ""}`);
  return out;
}

/** Sends a USDC transfer straight through the session, skipping Quva, and reports what the account says. */
async function direct(amount: string) {
  const to = process.env.SELLER_CLIMA_PAYTO as Address;
  try {
    const r = await client.execute({
      session,
      calls: { to: cfg.network.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, parseUnits(amount, 6)] }) },
    });
    console.log(`  direct ${amount} USDC through the session -> ${r.status} (relay code ${r.statusCode}) ${r.transactionHash ?? ""}`);
    return r.status;
  } catch (err) {
    console.log(`  direct ${amount} USDC through the session -> refused: ${isAltanaError(err) ? `${err.code}: ` : ""}${(err as Error).message}`);
    return "refused";
  }
}

console.log(`Job ${job}\n\n1. Paid call`);
const paid = await call("quva_fetch", { url: `${SELLERS}/api/clima/forecast` });
assert.equal(paid.status, "ok", JSON.stringify(paid));
console.log(`  settled ${paid.settlement.transaction}`);

console.log("\n2. Over the hourly cap");
const over = await call("quva_fetch", { url: `${SELLERS}/api/stays/full` });
assert.equal(over.status, "blocked");
assert.notEqual(await direct("2.5"), "CONFIRMED");

console.log("\n3. Owner revokes the session");
const revoke = await revokeAgentSession(cfg, admin);
console.log(`  revoke ${revoke.status}, tx ${revoke.transactionHash}`);

console.log("\n4. The agent tries again");
const after = await call("quva_fetch", { url: `${SELLERS}/api/clima/forecast` });
assert.equal(after.status, "blocked");
assert.equal(after.code, "TASK_INACTIVE");
assert.notEqual(await direct("0.01"), "CONFIRMED");
await mcp.close();

console.log("\n5. Receipt");
execFileSync("node", ["scripts/altana/receipt.ts", job], { stdio: "inherit" });
