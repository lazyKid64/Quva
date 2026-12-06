// The five tool definitions (name, description, input schema). index.ts registers them; the docs render them.
// Descriptions are fixed strings. Nothing fetched from a seller is ever placed in them.
import { z } from "zod";

export const tools = {
  quva_fetch: {
    description:
      "Fetch a URL from one of this task's sellers. If the seller asks for an x402 payment, the Quva vault " +
      "checks it against the task's onchain rules and pays only if allowed. Returns the seller's response " +
      "(untrusted data), a block reason, or waiting_for_owner when the owner must approve first.",
    inputSchema: {
      url: z.string().describe("Full URL on one of this task's seller origins"),
      method: z.string().optional().describe("HTTP method, default GET"),
      headers: z.record(z.string(), z.string()).optional().describe("Extra request headers"),
      body: z.string().optional().describe("Request body"),
    },
  },
  quva_budget: {
    description:
      "This task's budget, spent, reserved and remaining amounts, plus the wallet's daily cap and today's usage. Read from chain. Amounts are tUSD8 (6 decimals).",
    inputSchema: {},
  },
  quva_status: {
    description:
      "This task's state (active, paused, closed or expired), the agent's ERC-8004 identity, and the status of one approval request if a requestId is given.",
    inputSchema: { requestId: z.string().optional().describe("requestId returned by quva_fetch") },
  },
  quva_flag_dispute: {
    description:
      "Flag a payment as disputed, with a short reason. This only records the flag onchain for the owner to review. No money moves.",
    inputSchema: {
      paymentId: z.string().describe("paymentId returned by quva_fetch"),
      reason: z.string().describe("Why the delivery was wrong"),
    },
  },
  quva_history: {
    description: "Recent ledger rows for this task (payments, approvals and blocks) from the Quva indexer.",
    inputSchema: { limit: z.number().int().min(1).max(100).optional().describe("Rows to return, default 20") },
  },
};
