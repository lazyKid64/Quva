// Quva's payment rules, run offchain for the Altana backend. Same checks and order as QuvaVault.authorize
// (SPEC 3.4) and the same breaker (SPEC 3.6); the Altana session's onchain caps and expiry sit underneath them.
// The rules are the owner's file; the state (approvals, counters, ledger) is a JSON file next to it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { getAddress, isAddress, isAddressEqual, parseUnits, type Address, type Hex } from "viem";
import { USDC_DECIMALS } from "./config.js";

export const Code = {
  FROZEN: 1,
  TASK_INACTIVE: 2,
  PAYEE_NOT_ALLOWED: 3,
  PRICE_ABOVE_QUOTE: 4,
  OVER_BUDGET: 5,
  OVER_DAILY_CAP: 6,
} as const;
export type BlockCode = (typeof Code)[keyof typeof Code];

/** Escalation bits, as in the vault: 1 over threshold, 2 first payment to this seller, 4 too fast. */
export const Escalation = { OVER_THRESHOLD: 1, NEW_SELLER: 2, TOO_FAST: 4 } as const;

const APPROVAL_TTL = 300;
const BREAKER_BLOCKS = 3;
const BREAKER_WINDOW = 300;
const LEDGER_MAX = 500;

export interface Seller {
  origin: string;
  payTo: Address;
  maxPrice: bigint;
  tolBps: number;
}

export interface Policy {
  budget: bigint;
  approvalThreshold: bigint;
  maxPerMinute: number;
  sellers: Seller[];
}

/** Reads the owner's rules. Amounts in the file are USDC decimal strings ("0.50"). */
export function loadPolicy(path: string): Policy {
  if (!existsSync(path)) throw new Error(`No Quva policy at ${path}. Copy scripts/altana/policy.example.json there.`);
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const usdc = (v: unknown, field: string) => {
    if (typeof v !== "string" || !/^\d+(\.\d{1,6})?$/.test(v)) throw new Error(`policy ${field} must be a USDC amount like "0.50"`);
    return parseUnits(v, USDC_DECIMALS);
  };
  if (!Number.isInteger(raw.maxPerMinute) || raw.maxPerMinute < 1) throw new Error("policy maxPerMinute must be a whole number ≥ 1");
  if (!Array.isArray(raw.sellers)) throw new Error("policy sellers must be a list");
  return {
    budget: usdc(raw.budget, "budget"),
    approvalThreshold: usdc(raw.approvalThreshold, "approvalThreshold"),
    maxPerMinute: raw.maxPerMinute,
    sellers: raw.sellers.map((s: Record<string, unknown>, i: number) => {
      if (typeof s.origin !== "string" || new URL(s.origin).origin !== s.origin) throw new Error(`policy sellers[${i}].origin must be an origin like https://api.example`);
      if (typeof s.payTo !== "string" || !isAddress(s.payTo)) throw new Error(`policy sellers[${i}].payTo must be a 0x address`);
      if (!Number.isInteger(s.tolBps) || (s.tolBps as number) < 0) throw new Error(`policy sellers[${i}].tolBps must be a whole number`);
      return { origin: s.origin, payTo: getAddress(s.payTo), maxPrice: usdc(s.maxPrice, `sellers[${i}].maxPrice`), tolBps: s.tolBps as number };
    }),
  };
}

export type ApprovalStatus = "Pending" | "Granted" | "Used" | "Rejected";

export interface Approval {
  requestId: Hex;
  seller: Address;
  maxAmount: string;
  resourceHash: Hex;
  reasonMask: number;
  expiresAt: number;
  status: ApprovalStatus;
}

export interface LedgerRow {
  at: number;
  kind: "paid" | "blocked" | "approval_requested" | "approval_granted" | "approval_rejected" | "auto_paused" | "seller_auto_blocked" | "unpaused" | "seller_reallowed" | "dispute_flagged";
  /** The job (the named task run) the row belongs to, from QUVA_JOB. */
  job?: string;
  /** The session key that paid; caps are per key, so usage counts only its own payments. */
  sessionKey?: Address;
  /** What was being bought: "GET https://…" or "transfer". */
  resource?: string;
  seller?: Address;
  amount?: string;
  code?: string;
  reason?: string;
  requestId?: Hex;
  paymentId?: Hex;
  tx?: string;
  via?: "x402" | "transfer";
}

export interface State {
  paused: boolean;
  spent: string;
  disabledSellers: Address[];
  seenSellers: Address[];
  minute: { start: number; count: number };
  lastBlocks: { at: number; seller: Address }[];
  approvals: Record<string, Approval>;
  ledger: LedgerRow[];
}

const emptyState = (): State => ({
  paused: false,
  spent: "0",
  disabledSellers: [],
  seenSellers: [],
  minute: { start: 0, count: 0 },
  lastBlocks: [],
  approvals: {},
  ledger: [],
});

export function readState(path: string): State {
  return existsSync(path) ? { ...emptyState(), ...JSON.parse(readFileSync(path, "utf8")) } : emptyState();
}

export function writeState(path: string, state: State): void {
  mkdirSync(dirname(path), { recursive: true });
  state.ledger = state.ledger.slice(-LEDGER_MAX);
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
}

export const now = () => Math.floor(Date.now() / 1000);
export const newId = (): Hex => `0x${randomBytes(32).toString("hex")}`;
const has = (list: Address[], a: Address) => list.some((x) => isAddressEqual(x, a));

export interface PaymentRequest {
  sessionKey?: Address;
  job?: string;
  resource: string;
  origin: string;
  seller: Address;
  amount: bigint;
  resourceHash: Hex;
}

/** What the session and the wallet allow right now, read before deciding. */
export interface Limits {
  sessionActive: boolean;
  /** Smallest remaining amount over the session's USDC caps; undefined when it has none. */
  capRemaining?: bigint;
  walletBalance: bigint;
}

export type Decision =
  | { outcome: "authorized"; approval?: Approval }
  | { outcome: "blocked"; code: BlockCode }
  | { outcome: "needs_approval"; mask: number };

/** The checks, in the vault's order. The first failing one decides. Reads state; changes nothing. */
export function decide(policy: Policy, state: State, limits: Limits, req: PaymentRequest, t = now()): Decision {
  if (state.paused || has(state.disabledSellers, req.seller)) return { outcome: "blocked", code: Code.FROZEN };
  if (!limits.sessionActive) return { outcome: "blocked", code: Code.TASK_INACTIVE };
  const seller = policy.sellers.find((s) => s.origin === req.origin && isAddressEqual(s.payTo, req.seller));
  if (!seller) return { outcome: "blocked", code: Code.PAYEE_NOT_ALLOWED };
  if (req.amount * 10_000n > seller.maxPrice * BigInt(10_000 + seller.tolBps)) return { outcome: "blocked", code: Code.PRICE_ABOVE_QUOTE };
  if (req.amount > policy.budget - BigInt(state.spent) || req.amount > limits.walletBalance) return { outcome: "blocked", code: Code.OVER_BUDGET };
  if (limits.capRemaining !== undefined && req.amount > limits.capRemaining) return { outcome: "blocked", code: Code.OVER_DAILY_CAP };

  const granted = Object.values(state.approvals).find(
    (a) =>
      a.status === "Granted" &&
      a.expiresAt > t &&
      isAddressEqual(a.seller, req.seller) &&
      a.resourceHash === req.resourceHash &&
      req.amount <= BigInt(a.maxAmount),
  );
  if (granted) return { outcome: "authorized", approval: granted };

  let mask = 0;
  if (req.amount > policy.approvalThreshold) mask |= Escalation.OVER_THRESHOLD;
  if (!has(state.seenSellers, req.seller)) mask |= Escalation.NEW_SELLER;
  if (t - state.minute.start < 60 && state.minute.count >= policy.maxPerMinute) mask |= Escalation.TOO_FAST;
  return mask ? { outcome: "needs_approval", mask } : { outcome: "authorized" };
}

/** Logs a block and runs the breaker: three blocks in five minutes disable that seller, or pause the task. */
export function recordBlock(state: State, req: PaymentRequest, code: BlockCode, reason: string, t = now()): void {
  state.ledger.push({ at: t, kind: "blocked", job: req.job, resource: req.resource, seller: req.seller, amount: req.amount.toString(), code: codeName(code), reason });
  state.lastBlocks = [...state.lastBlocks, { at: t, seller: req.seller }].slice(-BREAKER_BLOCKS);
  if (state.lastBlocks.length < BREAKER_BLOCKS || t - state.lastBlocks[0].at > BREAKER_WINDOW) return;
  if (state.lastBlocks.every((b) => isAddressEqual(b.seller, req.seller))) {
    if (!has(state.disabledSellers, req.seller)) state.disabledSellers.push(req.seller);
    state.ledger.push({ at: t, kind: "seller_auto_blocked", seller: req.seller });
  } else {
    state.paused = true;
    state.ledger.push({ at: t, kind: "auto_paused" });
  }
  state.lastBlocks = [];
}

/** Creates an approval request for the owner, or returns the identical one already pending. */
export function requestApproval(state: State, req: PaymentRequest, mask: number, t = now()): Approval {
  const pending = Object.values(state.approvals).find(
    (a) =>
      a.status === "Pending" &&
      a.expiresAt > t &&
      isAddressEqual(a.seller, req.seller) &&
      a.resourceHash === req.resourceHash &&
      a.maxAmount === req.amount.toString(),
  );
  if (pending) return pending;
  const approval: Approval = {
    requestId: newId(),
    seller: req.seller,
    maxAmount: req.amount.toString(),
    resourceHash: req.resourceHash,
    reasonMask: mask,
    expiresAt: t + APPROVAL_TTL,
    status: "Pending",
  };
  state.approvals[approval.requestId] = approval;
  state.ledger.push({ at: t, kind: "approval_requested", job: req.job, resource: req.resource, seller: req.seller, amount: approval.maxAmount, requestId: approval.requestId });
  return approval;
}

/** Counts an authorized payment against the minute window, and uses up the approval it rode on. */
export function recordAuthorized(state: State, decision: Extract<Decision, { outcome: "authorized" }>, t = now()): void {
  if (decision.approval) state.approvals[decision.approval.requestId].status = "Used";
  if (t - state.minute.start >= 60) state.minute = { start: t, count: 0 };
  state.minute.count += 1;
}

export function recordPaid(state: State, req: PaymentRequest, paymentId: Hex, via: "x402" | "transfer", tx?: string, t = now()): void {
  state.spent = (BigInt(state.spent) + req.amount).toString();
  if (!has(state.seenSellers, req.seller)) state.seenSellers.push(req.seller);
  state.ledger.push({ at: t, kind: "paid", job: req.job, sessionKey: req.sessionKey, resource: req.resource, seller: req.seller, amount: req.amount.toString(), paymentId, via, tx });
}

export function codeName(code: BlockCode): string {
  return Object.entries(Code).find(([, v]) => v === code)![0];
}
