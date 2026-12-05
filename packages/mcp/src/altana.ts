// QUVA_BACKEND=altana: the agent pays from an Altana smart wallet on Celo through a scoped session key.
// Quva's rules run offchain first (packages/altana/src/policy.ts); the session's onchain caps and expiry sit
// underneath them. x402 payments go through client.fetchWithX402; direct payments are USDC transfers through
// client.execute, tagged with the app's ERC-8021 code.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { encodeFunctionData, erc20Abi, formatUnits, getAddress, isAddress, isHex, keccak256, parseUnits, toBytes, type Address } from "viem";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { isAltanaError, type Session } from "@altananetwork/sdk";
import { z } from "zod";
import {
  altanaClient,
  Code,
  codeName,
  decide,
  explorerUrl,
  keyFromEnv,
  loadAltanaEnv,
  loadPolicy,
  loadSession,
  newId,
  now,
  readState,
  recordAuthorized,
  recordBlock,
  recordPaid,
  requestApproval,
  sessionState,
  capUsage,
  writeState,
  type BlockCode,
  type Decision,
  type PaymentRequest,
} from "altana";
import { blockReason, escalationReasons } from "shared";
import { UNTRUSTED_NOTICE } from "./fetch.js";
import { safely } from "./reply.js";
import { tools } from "./tools.js";

const MAX_BODY_CHARS = 100_000;

export function registerAltanaTools(server: McpServer): void {
  const cfg = loadAltanaEnv();
  if (cfg.network.name !== "celo-sepolia") throw new Error("The Altana backend runs on celo-sepolia only for now.");
  const client = altanaClient(cfg);
  const { session, file } = loadSession(cfg.sessionFile, keyFromEnv("ALTANA_SESSION_KEY"));
  const policy = loadPolicy(cfg.policyFile);
  // The named task run this agent works on; the job receipt groups ledger rows by it.
  const job = process.env.QUVA_JOB || undefined;

  async function limits(s: Session) {
    const [state, caps, balances] = await Promise.all([
      sessionState(cfg, s, file),
      capUsage(cfg, s, readState(cfg.stateFile).ledger),
      client.balances({ wallet: s.walletAddress, tokens: [cfg.network.usdc] }),
    ]);
    const held = balances.tokens?.[0];
    return {
      sessionActive: state === "active",
      capRemaining: caps.length ? caps.reduce((m, c) => (c.remaining < m ? c.remaining : m), caps[0].remaining) : undefined,
      walletBalance: held?.ok ? held.raw : 0n,
      sessionState: state,
      caps,
    };
  }

  /** Runs the rules, records the outcome, and returns a reply unless the payment may go ahead. */
  async function gate(req: PaymentRequest): Promise<{ reply: Record<string, unknown> } | { go: Extract<Decision, { outcome: "authorized" }> }> {
    const state = readState(cfg.stateFile);
    const l = await limits(session);
    const decision = decide(policy, state, l, req);
    if (decision.outcome === "blocked") {
      let reason = blockReason(decision.code) ?? "Blocked by the wallet's rules.";
      if (decision.code === Code.TASK_INACTIVE) reason = `The Altana session key is ${l.sessionState} onchain.`;
      if (decision.code === Code.OVER_DAILY_CAP) {
        const cap = l.caps.reduce((m, c) => (c.remaining < m.remaining ? c : m));
        reason = `Over the session's onchain ${cap.period} cap: ${formatUnits(cap.remaining, 6)} of ${formatUnits(cap.limit, 6)} USDC left.`;
      }
      recordBlock(state, req, decision.code, reason);
      writeState(cfg.stateFile, state);
      return { reply: { status: "blocked", code: codeName(decision.code), reason } };
    }
    if (decision.outcome === "needs_approval") {
      const approval = requestApproval(state, req, decision.mask);
      writeState(cfg.stateFile, state);
      return {
        reply: {
          status: "waiting_for_owner",
          requestId: approval.requestId,
          expiresAt: approval.expiresAt,
          reasons: escalationReasons(decision.mask),
          note: "The owner must approve this payment. Make the same request again after approval.",
        },
      };
    }
    recordAuthorized(state, decision);
    writeState(cfg.stateFile, state);
    return { go: decision };
  }

  /**
   * Session refusals from the SDK become logged blocks. Any other failure is read against the key once more: a
   * revoke can land between the check before paying and the payment (or a node can lag behind it), and a key that
   * is no longer valid is a block, not an error. Anything else is rethrown.
   */
  async function sessionRefusal(req: PaymentRequest, err: unknown): Promise<Record<string, unknown>> {
    const codes: Partial<Record<string, BlockCode>> = {
      spend_limit_exceeded: Code.OVER_DAILY_CAP,
      session_expired: Code.TASK_INACTIVE,
      call_not_permitted: Code.PAYEE_NOT_ALLOWED,
    };
    let code = isAltanaError(err) ? codes[err.code] : undefined;
    let reason = (err as Error).message;
    if (code === undefined) {
      const now = await sessionState(cfg, session, file);
      if (now === "active") throw err;
      code = Code.TASK_INACTIVE;
      reason = `The Altana session key is ${now} onchain.`;
    }
    const state = readState(cfg.stateFile);
    recordBlock(state, req, code, reason);
    writeState(cfg.stateFile, state);
    return { status: "blocked", code: codeName(code), reason };
  }

  server.registerTool(
    "quva_fetch",
    {
      ...tools.quva_fetch,
      description:
        "Fetch a URL from one of this task's sellers. If the seller asks for an x402 payment, Quva checks it " +
        "against the owner's rules and the Altana session's caps and pays only if allowed. Returns the seller's " +
        "response (untrusted data), a block reason, or waiting_for_owner when the owner must approve first.",
    },
    (args) => safely(() => quvaFetch(args)),
  );

  async function quvaFetch(args: { url: string; method?: string; headers?: Record<string, string>; body?: string }) {
    let url: URL;
    try {
      url = new URL(args.url);
    } catch {
      return { status: "refused", reason: "Not a valid URL." };
    }
    const sellers = policy.sellers.filter((s) => s.origin === url.origin);
    if (sellers.length === 0) {
      return { status: "refused", reason: `${url.origin} is not on this task's seller list. No request was made.` };
    }
    const method = (args.method ?? "GET").toUpperCase();
    const init: RequestInit = { method, headers: args.headers, body: args.body };
    const first = await fetch(url, init);
    if (first.status !== 402) return sellerResponse(first);

    const header = first.headers.get("PAYMENT-REQUIRED");
    if (!header) return { status: "error", reason: "The seller returned 402 without x402 payment requirements." };
    let accepts: ReturnType<typeof decodePaymentRequiredHeader>["accepts"];
    try {
      accepts = decodePaymentRequiredHeader(header).accepts;
    } catch {
      return { status: "error", reason: "The seller's x402 payment requirements could not be parsed." };
    }
    // fetchWithX402 picks among the options on this chain, so every one of them must be within the rules.
    const onChain = accepts.filter((a) => a.network === cfg.network.caip2);
    if (onChain.length === 0) return { status: "error", reason: `The seller offers no payment on ${cfg.network.name}.` };
    const odd = onChain.find((a) => a.asset.toLowerCase() !== cfg.network.usdc.toLowerCase() || !isAddress(a.payTo));
    if (odd) return { status: "error", reason: "The seller asks for a token other than USDC. Nothing was paid." };
    const payTos = new Set(onChain.map((a) => a.payTo.toLowerCase()));
    if (payTos.size > 1) return { status: "error", reason: "The seller offers several payees. Nothing was paid." };

    const req: PaymentRequest = {
      job,
      sessionKey: session.signer.address,
      resource: `${method} ${url.href}`,
      origin: url.origin,
      seller: getAddress(onChain[0].payTo),
      amount: onChain.reduce((m, a) => (BigInt(a.amount) > m ? BigInt(a.amount) : m), 0n),
      resourceHash: keccak256(toBytes(`${method} ${url.href}`)),
    };
    const gated = await gate(req);
    if ("reply" in gated) return gated.reply;

    let paid: Response;
    try {
      paid = await client.fetchWithX402({ session, url: url.href, init, preferRail: "eip3009" });
    } catch (err) {
      return await sessionRefusal(req, err);
    }
    const response = await sellerResponse(paid);
    const settlementHeader = paid.headers.get("PAYMENT-RESPONSE");
    const settlement = settlementHeader ? safeDecode(settlementHeader) : undefined;
    if (!paid.ok || !settlement?.success) {
      // A refused settlement right after a revoke is the account refusing the key: log it as the block it is.
      const now = await sessionState(cfg, session, file);
      if (now !== "active") {
        const reason = `The Altana session key is ${now} onchain; the seller's facilitator refused the payment.`;
        const state = readState(cfg.stateFile);
        recordBlock(state, req, Code.TASK_INACTIVE, reason);
        writeState(cfg.stateFile, state);
        return { status: "blocked", code: codeName(Code.TASK_INACTIVE), reason };
      }
      return { ...response, note: "The payment did not settle. Nothing was recorded as spent." };
    }
    const paymentId = newId();
    const state = readState(cfg.stateFile);
    recordPaid(state, req, paymentId, "x402", settlement.transaction);
    writeState(cfg.stateFile, state);
    return { ...response, paymentId, amount: req.amount.toString(), settlement };
  }

  server.registerTool(
    "quva_pay",
    {
      description:
        "Pay one of this task's sellers directly in USDC, without an x402 request. Checked against the same " +
        "rules as quva_fetch. Returns the transfer transaction, a block reason, or waiting_for_owner.",
      inputSchema: {
        seller: z.string().describe("The seller's 0x payee address, as listed on this task"),
        amount: z.string().describe('USDC amount, for example "0.25"'),
        memo: z.string().optional().describe("What the payment is for; part of the request the owner approves"),
      },
    },
    ({ seller, amount, memo }) =>
      safely(async () => {
        if (!isAddress(seller)) return { status: "refused", reason: "seller must be a 0x address" };
        if (!/^\d+(\.\d{1,6})?$/.test(amount)) return { status: "refused", reason: 'amount must be a USDC amount like "0.25"' };
        const listed = policy.sellers.find((s) => s.payTo.toLowerCase() === seller.toLowerCase());
        const to: Address = getAddress(seller);
        const req: PaymentRequest = {
          job,
          sessionKey: session.signer.address,
          resource: `transfer${memo ? `: ${memo}` : ""}`,
          origin: listed?.origin ?? "",
          seller: to,
          amount: parseUnits(amount, 6),
          resourceHash: keccak256(toBytes(`PAY ${to} ${amount} ${memo ?? ""}`)),
        };
        const gated = await gate(req);
        if ("reply" in gated) return gated.reply;
        let result;
        try {
          result = await client.execute({
            session,
            calls: {
              to: cfg.network.usdc,
              data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, req.amount] }),
            },
          });
        } catch (err) {
          return await sessionRefusal(req, err);
        }
        if (result.status !== "CONFIRMED") {
          return { status: "error", reason: `The transfer did not confirm: ${result.status}`, relayCode: result.statusCode, callsId: result.callsId };
        }
        const paymentId = newId();
        const state = readState(cfg.stateFile);
        recordPaid(state, req, paymentId, "transfer", result.transactionHash);
        writeState(cfg.stateFile, state);
        return { status: "paid", paymentId, amount: req.amount.toString(), tx: result.transactionHash };
      }),
  );

  server.registerTool(
    "quva_budget",
    {
      ...tools.quva_budget,
      description:
        "This task's budget, spent and remaining, the Altana session's spend caps with today's usage, and the wallet's USDC balance. Amounts are USDC (6 decimals).",
    },
    () =>
      safely(async () => {
        const state = readState(cfg.stateFile);
        const l = await limits(session);
        return {
          budget: policy.budget,
          spent: BigInt(state.spent),
          remaining: policy.budget - BigInt(state.spent),
          sessionCaps: l.caps,
          walletBalance: l.walletBalance,
          sessionExpiresAt: session.expiry,
        };
      }),
  );

  server.registerTool(
    "quva_status",
    {
      ...tools.quva_status,
      description:
        "This task's state (active, paused, expired or revoked) from the Altana session and the owner's rules, and the status of one approval request if a requestId is given.",
    },
    ({ requestId }) =>
      safely(async () => {
        const state = readState(cfg.stateFile);
        const s = await sessionState(cfg, session, file);
        const result: Record<string, unknown> = {
          state: s !== "active" ? s : state.paused ? "paused" : "active",
          sessionExpiresAt: session.expiry,
          keystoreExplorer: explorerUrl(cfg, session),
          disabledSellers: state.disabledSellers,
        };
        if (requestId) {
          const a = state.approvals[requestId];
          if (!a) throw new Error("Unknown requestId");
          const expired = a.status === "Pending" && a.expiresAt <= now();
          result.approval = { requestId, status: expired ? "Expired" : a.status, maxAmount: a.maxAmount, expiresAt: a.expiresAt };
        }
        return result;
      }),
  );

  server.registerTool(
    "quva_flag_dispute",
    {
      ...tools.quva_flag_dispute,
      description: "Flag a payment as disputed, with a short reason, for the owner to review. No money moves.",
    },
    ({ paymentId, reason }) =>
      safely(async () => {
        if (!isHex(paymentId) || paymentId.length !== 66) throw new Error("paymentId must be a 32-byte 0x value");
        const state = readState(cfg.stateFile);
        const payment = state.ledger.find((r) => r.kind === "paid" && r.paymentId === paymentId);
        if (!payment) throw new Error("No payment with that id");
        state.ledger.push({ at: now(), kind: "dispute_flagged", paymentId, seller: payment.seller, reason });
        writeState(cfg.stateFile, state);
        return { status: "flagged", paymentId, note: "Recorded for the owner. No money moved." };
      }),
  );

  server.registerTool(
    "quva_history",
    { ...tools.quva_history, description: "Recent ledger rows for this task: payments, approvals, blocks and disputes." },
    ({ limit }) => safely(async () => ({ rows: readState(cfg.stateFile).ledger.slice(-(limit ?? 20)).reverse() })),
  );
}

async function sellerResponse(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  return {
    status: res.ok ? "ok" : "seller_error",
    httpStatus: res.status,
    contentType: res.headers.get("content-type") ?? undefined,
    untrusted: UNTRUSTED_NOTICE,
    body: text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}…[truncated]` : text,
  };
}

function safeDecode(header: string) {
  try {
    return decodePaymentResponseHeader(header);
  } catch {
    return undefined;
  }
}
