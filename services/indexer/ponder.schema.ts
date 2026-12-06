import { index, onchainTable } from "ponder";

// Ids are text: `${vault}` for vaults, `${vault}:${taskId}` for tasks, `${vault}:${taskId}:${seller}` for task sellers.
export const vault = onchainTable("vault", (t) => ({
  id: t.hex().primaryKey(),
  owner: t.hex().notNull(),
  createdAt: t.bigint().notNull(),
  frozen: t.boolean().notNull(),
  /** Set when the breaker froze the vault (VaultAutoFrozen), cleared on unfreeze. */
  autoFrozenTx: t.hex(),
  dailyCap: t.bigint().notNull(),
  defaultApprovalThreshold: t.bigint().notNull(),
  defaultMaxPerMinute: t.bigint().notNull(),
  blockedSellers: t.jsonb().$type<`0x${string}`[]>().notNull(),
  agents: t.jsonb().$type<Record<string, `0x${string}`>>().notNull(),
  deposited: t.bigint().notNull(),
  withdrawn: t.bigint().notNull(),
}), (t) => ({ ownerIdx: index().on(t.owner) }));

export const task = onchainTable("task", (t) => ({
  id: t.text().primaryKey(),
  vault: t.hex().notNull(),
  taskId: t.bigint().notNull(),
  name: t.text().notNull(),
  agentId: t.bigint().notNull(),
  budget: t.bigint().notNull(),
  spent: t.bigint().notNull(),
  expiry: t.bigint().notNull(),
  approvalThreshold: t.bigint().notNull(),
  maxPerMinute: t.bigint().notNull(),
  paused: t.boolean().notNull(),
  autoPaused: t.boolean().notNull(),
  autoPausedTx: t.hex(),
  closed: t.boolean().notNull(),
  createdAt: t.bigint().notNull(),
}), (t) => ({ vaultIdx: index().on(t.vault) }));

export const taskSeller = onchainTable("task_seller", (t) => ({
  id: t.text().primaryKey(),
  vault: t.hex().notNull(),
  taskId: t.bigint().notNull(),
  seller: t.hex().notNull(),
  origin: t.text().notNull(),
  originHash: t.hex().notNull(),
  maxPrice: t.bigint().notNull(),
  tolBps: t.integer().notNull(),
  allowed: t.boolean().notNull(),
  autoBlocked: t.boolean().notNull(),
  autoBlockedTx: t.hex(),
}), (t) => ({ taskIdx: index().on(t.vault, t.taskId) }));

/** One row per authorize call, whatever the outcome. id is the paymentId when Authorized, else the log id. */
export const payment = onchainTable("payment", (t) => ({
  id: t.text().primaryKey(),
  vault: t.hex().notNull(),
  taskId: t.bigint().notNull(),
  outcome: t.text().$type<"Authorized" | "NeedsApproval" | "Blocked">().notNull(),
  code: t.integer().notNull(),
  codeName: t.text(),
  reason: t.text(),
  escalation: t.jsonb().$type<string[]>(),
  paymentId: t.hex(),
  requestId: t.hex(),
  seller: t.hex().notNull(),
  origin: t.text(),
  amount: t.bigint().notNull(),
  resourceHash: t.hex(),
  validBefore: t.bigint(),
  status: t.text().$type<"Open" | "Settled" | "Released">(),
  disputed: t.boolean().notNull(),
  txHash: t.hex().notNull(),
  timestamp: t.bigint().notNull(),
}), (t) => ({
  vaultIdx: index().on(t.vault, t.timestamp),
  paymentIdIdx: index().on(t.paymentId),
  statusIdx: index().on(t.status),
}));

export const approval = onchainTable("approval", (t) => ({
  id: t.hex().primaryKey(),
  vault: t.hex().notNull(),
  taskId: t.bigint().notNull(),
  seller: t.hex().notNull(),
  origin: t.text(),
  amount: t.bigint().notNull(),
  resourceHash: t.hex().notNull(),
  reasons: t.jsonb().$type<string[]>().notNull(),
  expiresAt: t.bigint().notNull(),
  status: t.text().$type<"Pending" | "Granted" | "Used" | "Rejected">().notNull(),
  txHash: t.hex().notNull(),
  timestamp: t.bigint().notNull(),
}), (t) => ({ vaultIdx: index().on(t.vault, t.status) }));

export const change = onchainTable("change", (t) => ({
  id: t.text().primaryKey(),
  vault: t.hex().notNull(),
  changeId: t.bigint().notNull(),
  key: t.text().notNull(),
  value: t.bigint().notNull(),
  executeAfter: t.bigint().notNull(),
  status: t.text().$type<"Pending" | "Done" | "Cancelled">().notNull(),
  txHash: t.hex().notNull(),
  timestamp: t.bigint().notNull(),
}), (t) => ({ vaultIdx: index().on(t.vault, t.status) }));

export const dispute = onchainTable("dispute", (t) => ({
  id: t.hex().primaryKey(),
  vault: t.hex().notNull(),
  evidenceHash: t.hex().notNull(),
  confirmed: t.boolean().notNull(),
  seller: t.hex(),
  flaggedAt: t.bigint().notNull(),
  confirmedAt: t.bigint(),
}));

/** ERC-8004 identities (SPEC 12) from the Identity Registry. vault and taskId come from the quva metadata. */
export const identity = onchainTable("identity", (t) => ({
  id: t.bigint().primaryKey(),
  owner: t.hex().notNull(),
  vault: t.hex(),
  taskId: t.bigint(),
  txHash: t.hex().notNull(),
  timestamp: t.bigint().notNull(),
}), (t) => ({ vaultIdx: index().on(t.vault) }));

/** Live counters (SPEC 13). One row, id "all". */
export const stats = onchainTable("stats", (t) => ({
  id: t.text().primaryKey(),
  /** Distinct transactions that emitted a Quva or registry event. */
  txs: t.integer().notNull(),
  lastTx: t.hex(),
  /** Settled tUSD8 (6 decimals). */
  totalPaid: t.bigint().notNull(),
  /** Blocked attempts with PAYEE_NOT_ALLOWED or PRICE_ABOVE_QUOTE. */
  attacksBlocked: t.integer().notNull(),
  /** AutoPaused, SellerAutoBlocked and VaultAutoFrozen events. */
  breakerTrips: t.integer().notNull(),
}));
