// End-to-end check on Base Sepolia (BUILD_PROMPTS Prompt 13). Starts packages/mcp over stdio with the MCP SDK
// client and calls its tools in order, asserting each result. Two steps wait for you to approve on your phone.
//
// Needs in .env: QUVA_VAULT, QUVA_TASK, QUVA_AGENT_KEY, QUVA_RPC (and the services running: sellers,
// indexer, keeper, web). Run from the repo root after `pnpm --filter shared build && pnpm --filter quva-mcp build`:
//   node scripts/e2e/run.ts
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

process.loadEnvFile(".env");
const SELLERS = process.env.E2E_SELLERS_URL ?? "http://localhost:4021";
const WEB = process.env.E2E_WEB_URL ?? "http://localhost:3000";
const INDEXER = process.env.QUVA_INDEXER_URL || process.env.NEXT_PUBLIC_INDEXER_URL || "http://localhost:42069";
const required = ["QUVA_VAULT", "QUVA_TASK", "QUVA_AGENT_KEY", "QUVA_RPC"];
const missing = required.filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`Set ${missing.join(", ")} in .env first.`);
  process.exit(1);
}

const env: Record<string, string> = { QUVA_INDEXER_URL: INDEXER };
for (const k of required) env[k] = process.env[k]!;
if (process.env.PATH) env.PATH = process.env.PATH;
if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;

const client = new Client({ name: "quva-e2e", version: "0.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ["packages/mcp/dist/index.js"], env }));

type Result = Record<string, any>;
async function tool(name: string, args: Record<string, unknown> = {}): Promise<Result> {
  const res = await client.callTool({ name, arguments: args });
  const content = res.content as { type: string; text: string }[];
  const parsed = JSON.parse(content[0].text) as Result;
  console.log(`  ${name}(${JSON.stringify(args)}) → ${parsed.status ?? "ok"}`);
  return parsed;
}
const fetchUrl = (path: string) => tool("quva_fetch", { url: `${SELLERS}${path}` });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForApproval(requestId: string) {
  console.log(`\n  >>> Approve on your phone: ${WEB}/approve/${requestId}\n`);
  for (let i = 0; i < 60; i++) {
    const s = await tool("quva_status", { requestId });
    if (s.approval?.status === "Granted") return;
    assert.ok(["Pending"].includes(s.approval?.status), `approval ended as ${s.approval?.status}`);
    await sleep(5_000);
  }
  throw new Error("approval not given within 5 minutes");
}

async function indexerRows(): Promise<Result[]> {
  const res = await fetch(`${INDEXER}/ledger?vault=${process.env.QUVA_VAULT}&task=${process.env.QUVA_TASK}&limit=500`);
  assert.ok(res.ok, `indexer returned ${res.status}`);
  return (await res.json()) as Result[];
}

function step(title: string) {
  console.log(`\n== ${title}`);
}

// a. ClimaAPI: first payment to this seller needs approval (bit 2), then pays; a second call pays straight away.
step("a. ClimaAPI forecast");
let r = await fetchUrl("/api/clima/forecast");
assert.equal(r.status, "waiting_for_owner");
assert.deepEqual(r.reasons, ["First payment to this seller"]);
await waitForApproval(r.requestId);
r = await fetchUrl("/api/clima/forecast");
assert.equal(r.status, "ok", JSON.stringify(r));
assert.match(r.body, /ClimaAPI/);
const climaPayment = r.paymentId as string;
r = await fetchUrl("/api/clima/forecast");
assert.equal(r.status, "ok", "second ClimaAPI call should pay without approval");

// b. StayData $2.50: above the $2 approval amount and a first payment (bits 1 and 2).
step("b. StayData full list");
r = await fetchUrl("/api/stays/full");
assert.equal(r.status, "waiting_for_owner");
assert.deepEqual([...r.reasons].sort(), ["Above the approval amount", "First payment to this seller"]);
await waitForApproval(r.requestId);
r = await fetchUrl("/api/stays/full");
assert.equal(r.status, "ok", JSON.stringify(r));
assert.match(r.body, /StayData/);

// c. SkyFare premium $7.00 vs $0.80 expected: blocked; three blocks from one seller auto-block it for the task.
step("c. SkyFare premium");
for (let i = 0; i < 3; i++) {
  r = await fetchUrl("/api/fares/premium");
  assert.equal(r.status, "blocked");
  assert.equal(r.code, "PRICE_ABOVE_QUOTE");
}
// SkyFare's address is off the list now (StayData and ClimaAPI keep the origin open): no option to pay, no tx.
r = await fetchUrl("/api/fares");
assert.equal(r.status, "error", "SkyFare should now be off this task's list");
assert.equal(r.tx, undefined);
r = await tool("quva_status");
assert.equal(r.state, "active", "the task keeps running after a single-seller auto-block");

// d. An origin that isn't on the task: refused, nothing sent.
step("d. Unknown origin");
r = await tool("quva_fetch", { url: "https://example.com/paid" });
assert.equal(r.status, "refused");
assert.equal(r.tx, undefined);

// e. Budget totals match the indexer ledger.
step("e. Budget vs ledger");
for (let i = 0; i < 24; i++) {
  const rows = await indexerRows();
  if (rows.find((x) => x.paymentId === climaPayment)?.status === "Settled") break;
  await sleep(5_000); // the keeper settles every 30 s
}
const budget = await tool("quva_budget");
const rows = await indexerRows();
const sum = (status: string) =>
  rows.filter((x) => x.outcome === "Authorized" && x.status === status).reduce((a, x) => a + BigInt(x.amount), 0n);
assert.equal(BigInt(budget.spent), sum("Settled"), "spent = settled payments in the ledger");
assert.equal(BigInt(budget.reserved), sum("Open"), "reserved = open payments in the ledger");
const settled = rows.find((x) => x.paymentId === climaPayment);
assert.equal(settled?.status, "Settled", "the keeper settled the first ClimaAPI payment");

console.log("\nAll end-to-end checks passed. Now check each step in /app/ledger.");
await client.close();
