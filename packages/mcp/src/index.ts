#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { isHex } from "viem";
import { addressUrl, ApprovalStatus, identityRegistryAbi } from "../../shared/src/index.js";
import { loadConfig } from "./config.js";
import { createChain } from "./chain.js";
import { quvaFetch } from "./fetch.js";
import { tools } from "./tools.js";

const config = loadConfig();
const chain = createChain(config);
const server = new McpServer({ name: "quva-mcp", version: "0.1.0" });

function json(value: unknown) {
  return {
    content: [
      { type: "text" as const, text: JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) },
    ],
  };
}

async function safely(run: () => Promise<unknown>) {
  try {
    return json(await run());
  } catch (err) {
    return { ...json({ status: "error", reason: err instanceof Error ? err.message : String(err) }), isError: true };
  }
}

server.registerTool(
  "quva_fetch",
  tools.quva_fetch,
  (args) => safely(() => quvaFetch(chain, args)),
);

server.registerTool(
  "quva_budget",
  tools.quva_budget,
  () =>
    safely(async () => {
      const [task, cfg] = await Promise.all([
        chain.publicClient.readContract({ ...chain.vault, functionName: "tasks", args: [config.taskId] }),
        chain.publicClient.readContract({ ...chain.vault, functionName: "config" }),
      ]);
      const block = await chain.publicClient.getBlock();
      const today = await chain.publicClient.readContract({
        ...chain.vault,
        functionName: "dayUsed",
        args: [block.timestamp / 86_400n],
      });
      const [, budget, spent, reserved] = task;
      return {
        taskId: config.taskId,
        budget,
        spent,
        reserved,
        remaining: budget - spent - reserved,
        dailyCap: cfg[0],
        usedToday: today,
      };
    }),
);

server.registerTool(
  "quva_status",
  tools.quva_status,
  ({ requestId }) =>
    safely(async () => {
      const task = await chain.publicClient.readContract({ ...chain.vault, functionName: "tasks", args: [config.taskId] });
      const [, , , , expiry, , , paused, closed] = task;
      const [frozen, block] = await Promise.all([
        chain.publicClient.readContract({ ...chain.vault, functionName: "frozen" }),
        chain.publicClient.getBlock(),
      ]);
      const state = closed ? "closed" : block.timestamp >= expiry ? "expired" : paused || frozen ? "paused" : "active";
      const result: Record<string, unknown> = { taskId: config.taskId, state, walletFrozen: frozen };
      if (config.identity) {
        // The registry records which wallet the agent id belongs to; report whether it is this agent's key.
        const { registry, agentId } = config.identity;
        const wallet = await chain.publicClient
          .readContract({ address: registry, abi: identityRegistryAbi, functionName: "getAgentWallet", args: [agentId] })
          .catch(() => undefined);
        result.identity = {
          standard: "ERC-8004",
          agentId,
          agentRegistry: `${chain.network}:${registry}`,
          verified: wallet?.toLowerCase() === chain.account.address.toLowerCase(),
          explorer: addressUrl(chain.publicClient.chain!.id, registry),
        };
      }
      if (requestId) {
        if (!isHex(requestId) || requestId.length !== 66) throw new Error("requestId must be a 32-byte 0x value");
        const a = await chain.publicClient.readContract({
          ...chain.vault,
          functionName: "approvals",
          args: [requestId],
        });
        const status = Object.entries(ApprovalStatus).find(([, v]) => v === a[5])?.[0] ?? "Unknown";
        const expired = status === "Pending" && block.timestamp >= a[4];
        result.approval = { requestId, status: expired ? "Expired" : status, maxAmount: a[2], expiresAt: a[4] };
      }
      return result;
    }),
);

server.registerTool(
  "quva_flag_dispute",
  tools.quva_flag_dispute,
  ({ paymentId, reason }) =>
    safely(async () => {
      if (!isHex(paymentId) || paymentId.length !== 66) throw new Error("paymentId must be a 32-byte 0x value");
      const tx = await chain.flagDispute(paymentId, reason);
      return { status: "flagged", paymentId, tx, note: "Recorded for the owner. No money moved." };
    }),
);

server.registerTool(
  "quva_history",
  tools.quva_history,
  ({ limit }) =>
    safely(async () => {
      if (!config.indexerUrl) return { status: "unavailable", reason: "QUVA_INDEXER_URL is not configured." };
      const url = new URL("/ledger", config.indexerUrl);
      url.searchParams.set("vault", config.vault);
      url.searchParams.set("task", config.taskId.toString());
      url.searchParams.set("limit", String(limit ?? 20));
      const res = await fetch(url);
      if (!res.ok) throw new Error(`indexer returned ${res.status}`);
      return { rows: await res.json() };
    }),
);

await server.connect(new StdioServerTransport());
