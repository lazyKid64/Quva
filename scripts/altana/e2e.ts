// End-to-end on Celo Sepolia with QUVA_BACKEND=altana: starts packages/mcp over stdio and runs one job.
//   1. First payment to ClimaAPI waits for the owner; the owner approves; the retry pays over x402.
//   2. A direct USDC transfer to ClimaAPI through client.execute (tagged with the app code).
//   3. SkyFare premium at $7.00 is blocked by the price guard (its max is $1.00).
//   4. An origin not on the list is refused without a request.
// Needs the sellers running with SELLER_NETWORK=celo-sepolia, a granted session and .quva/altana-policy.json.
// Run from the repo root after `pnpm --filter shared build && pnpm --filter altana build && pnpm --filter mcp build`:
//   node scripts/altana/e2e.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

process.loadEnvFile(".env");
const SELLERS = process.env.E2E_SELLERS_URL ?? "http://localhost:4021";
const job = `e2e-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;

const transport = new StdioClientTransport({
  command: "node",
  args: ["packages/mcp/dist/index.js"],
  env: { ...(process.env as Record<string, string>), QUVA_BACKEND: "altana", QUVA_JOB: job },
  stderr: "inherit",
});
const client = new Client({ name: "quva-altana-e2e", version: "0.0.0" });
await client.connect(transport);

async function call(name: string, args: Record<string, unknown> = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { type: string; text: string }[])[0].text;
  const out = JSON.parse(text);
  console.log(`${name} ${JSON.stringify(args)} -> ${out.status ?? "ok"}${out.code ? ` ${out.code}` : ""}`);
  return out;
}

console.log(`Job ${job}`);
const forecast = `${SELLERS}/api/clima/forecast`;
let res = await call("quva_fetch", { url: forecast });
if (res.status === "waiting_for_owner") {
  execFileSync("node", ["scripts/altana/owner.ts", "approve", res.requestId], { stdio: "inherit" });
  res = await call("quva_fetch", { url: forecast });
}
assert.equal(res.status, "ok", JSON.stringify(res));
assert.equal(res.settlement?.success, true);
console.log(`  settled ${res.settlement.transaction}`);

const pay = await call("quva_pay", { seller: process.env.SELLER_CLIMA_PAYTO, amount: "0.05", memo: "tip for the forecast" });
assert.equal(pay.status, "paid", JSON.stringify(pay));
console.log(`  transfer ${pay.tx}`);

const premium = await call("quva_fetch", { url: `${SELLERS}/api/fares/premium` });
assert.equal(premium.status, "blocked");
assert.equal(premium.code, "PRICE_ABOVE_QUOTE");

const stranger = await call("quva_fetch", { url: "https://example.com/" });
assert.equal(stranger.status, "refused");

console.log(JSON.stringify(await call("quva_budget"), null, 2));
console.log(JSON.stringify(await call("quva_status"), null, 2));
await client.close();

execFileSync("node", ["scripts/altana/receipt.ts", job], { stdio: "inherit" });
