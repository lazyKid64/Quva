// TS shapes for the QuvaVault types in SPEC section 3. Enum values match the Solidity enum order.
import type { Address, Hex } from "viem";

export const Outcome = { Authorized: 0, NeedsApproval: 1, Blocked: 2 } as const;
export type Outcome = (typeof Outcome)[keyof typeof Outcome];

export const PaymentStatus = { None: 0, Open: 1, Settled: 2, Released: 3, Escrowed: 4, Returned: 5 } as const;
export type PaymentStatus = (typeof PaymentStatus)[keyof typeof PaymentStatus];

export const ApprovalStatus = { None: 0, Pending: 1, Granted: 2, Used: 3, Rejected: 4 } as const;
export type ApprovalStatus = (typeof ApprovalStatus)[keyof typeof ApprovalStatus];

export const ChangeStatus = { None: 0, Pending: 1, Done: 2, Cancelled: 3 } as const;
export type ChangeStatus = (typeof ChangeStatus)[keyof typeof ChangeStatus];

export const ChangeKey = {
  DAILY_CAP: 0,
  DEFAULT_THRESHOLD: 1,
  DEFAULT_MAX_PER_MINUTE: 2,
  UNBLOCK_SELLER: 3,
  ADD_AGENT: 4,
} as const;
export type ChangeKey = (typeof ChangeKey)[keyof typeof ChangeKey];

/** Return value of authorize(). `code` is the block code (Blocked) or the escalation bitmask (NeedsApproval). */
export interface AuthorizeResult {
  outcome: Outcome;
  code: number;
  paymentId: Hex;
  requestId: Hex;
}

export interface Payment {
  taskId: bigint;
  seller: Address;
  amount: bigint;
  validBefore: bigint;
  dayIndex: bigint;
  status: PaymentStatus;
}

/** Auth-capture terms of a payment (SPEC 11). operator == zero address means an `exact` payment. */
export interface EscrowTerms {
  operator: Address;
  authorizationExpiry: number;
  refundExpiry: number;
  receiverAuthorizer: Address;
}

export interface Approval {
  taskId: bigint;
  seller: Address;
  maxAmount: bigint;
  resourceHash: Hex;
  expiresAt: bigint;
  status: ApprovalStatus;
}

export interface Change {
  key: ChangeKey;
  value: bigint;
  executeAfter: bigint;
  status: ChangeStatus;
}

export interface Config {
  dailyCap: bigint;
  defaultApprovalThreshold: bigint;
  defaultMaxPerMinute: bigint;
  breakerBlocks: bigint;
  breakerWindow: bigint;
}

export interface TaskSeller {
  allowed: boolean;
  originHash: Hex;
  maxPrice: bigint;
  tolBps: number;
}
