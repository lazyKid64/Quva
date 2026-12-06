import { ponder } from "ponder:registry";
import { approval, change, dispute, identity, payment, stats, task, taskSeller, vault } from "ponder:schema";
import { and, eq } from "ponder";
import { getAddress, hexToBigInt, type Hex } from "viem";
import { BLOCK_CODES, blockReason, ChangeKey, escalationReasons, quvaVaultAbi, type BlockCode } from "shared";

// State changes only from events. The one chain read is the vault's starting config at creation.

// ----------------------------------------------------------- live counters (SPEC 13)

type Stats = typeof stats.$inferSelect;
const EMPTY: Omit<Stats, "id"> = { txs: 0, lastTx: null, totalPaid: 0n, attacksBlocked: 0, breakerTrips: 0 };
async function bump(context: { db: any }, change: (row: Stats) => Partial<Stats>) {
  await context.db
    .insert(stats)
    .values({ id: "all", ...EMPTY, ...change({ id: "all", ...EMPTY }) })
    .onConflictDoUpdate((row: Stats) => change(row));
}
// Every handler counts its transaction once: events of one transaction arrive one after another.
const on: typeof ponder.on = (name, fn) =>
  ponder.on(name, async (args: any) => {
    const hash = args.event.transaction.hash as Hex;
    await bump(args.context, (row) => (row.lastTx === hash ? {} : { txs: row.txs + 1, lastTx: hash }));
    return (fn as any)(args);
  });

const taskKey = (v: Hex, taskId: bigint) => `${v}:${taskId}`;
const sellerKey = (v: Hex, taskId: bigint, seller: Hex) => `${v}:${taskId}:${seller.toLowerCase()}`;
const changeKeyName = (k: number) => Object.entries(ChangeKey).find(([, v]) => v === k)?.[0] ?? `KEY_${k}`;

on("QuvaVaultFactory:VaultCreated", async ({ event, context }) => {
  // initialize() runs (and emits AgentAdded for agent 1) before VaultCreated, so read both here.
  const [cfg, firstAgent] = await Promise.all([
    context.client.readContract({ abi: quvaVaultAbi, address: event.args.vault, functionName: "config" }),
    context.client.readContract({ abi: quvaVaultAbi, address: event.args.vault, functionName: "agentKeyOf", args: [1n] }),
  ]);
  await context.db.insert(vault).values({
    id: event.args.vault,
    owner: event.args.owner,
    createdAt: event.block.timestamp,
    frozen: false,
    autoFrozenTx: null,
    dailyCap: cfg[0],
    defaultApprovalThreshold: cfg[1],
    defaultMaxPerMinute: cfg[2],
    blockedSellers: [],
    agents: { "1": firstAgent },
    deposited: 0n,
    withdrawn: 0n,
  });
});

// ------------------------------------------------------------------ tasks

on("QuvaVault:TaskCreated", async ({ event, context }) => {
  const a = event.args;
  await context.db.insert(task).values({
    id: taskKey(event.log.address, a.taskId),
    vault: event.log.address,
    taskId: a.taskId,
    name: a.name,
    agentId: a.agentId,
    budget: a.budget,
    spent: 0n,
    expiry: a.expiry,
    approvalThreshold: a.approvalThreshold,
    maxPerMinute: a.maxPerMinute,
    paused: false,
    autoPaused: false,
    autoPausedTx: null,
    closed: false,
    createdAt: event.block.timestamp,
  });
});

on("QuvaVault:TaskSellerAdded", async ({ event, context }) => {
  const a = event.args;
  await context.db.insert(taskSeller).values({
    id: sellerKey(event.log.address, a.taskId, a.seller),
    vault: event.log.address,
    taskId: a.taskId,
    seller: a.seller,
    origin: a.origin,
    originHash: a.originHash,
    maxPrice: a.maxPrice,
    tolBps: a.tolBps,
    allowed: true,
    autoBlocked: false,
  });
});

on("QuvaVault:TaskLowered", async ({ event, context }) => {
  const a = event.args;
  await context.db
    .update(task, { id: taskKey(event.log.address, a.taskId) })
    .set({ budget: a.budget, approvalThreshold: a.approvalThreshold, maxPerMinute: a.maxPerMinute });
});

on("QuvaVault:TaskClosed", async ({ event, context }) => {
  await context.db.update(task, { id: taskKey(event.log.address, event.args.taskId) }).set({ closed: true });
});

on("QuvaVault:TaskPaused", async ({ event, context }) => {
  await context.db.update(task, { id: taskKey(event.log.address, event.args.taskId) }).set({ paused: true });
});

on("QuvaVault:AutoPaused", async ({ event, context }) => {
  await bump(context, (row) => ({ breakerTrips: row.breakerTrips + 1 }));
  await context.db
    .update(task, { id: taskKey(event.log.address, event.args.taskId) })
    .set({ paused: true, autoPaused: true, autoPausedTx: event.transaction.hash });
});

on("QuvaVault:TaskUnpaused", async ({ event, context }) => {
  await context.db
    .update(task, { id: taskKey(event.log.address, event.args.taskId) })
    .set({ paused: false, autoPaused: false, autoPausedTx: null });
});

on("QuvaVault:TaskSellerRemoved", async ({ event, context }) => {
  const a = event.args;
  await context.db.update(taskSeller, { id: sellerKey(event.log.address, a.taskId, a.seller) }).set({ allowed: false });
});

on("QuvaVault:TaskSellerPriceLowered", async ({ event, context }) => {
  const a = event.args;
  await context.db
    .update(taskSeller, { id: sellerKey(event.log.address, a.taskId, a.seller) })
    .set({ maxPrice: a.maxPrice });
});

on("QuvaVault:SellerAutoBlocked", async ({ event, context }) => {
  await bump(context, (row) => ({ breakerTrips: row.breakerTrips + 1 }));
  const a = event.args;
  await context.db
    .update(taskSeller, { id: sellerKey(event.log.address, a.taskId, a.seller) })
    .set({ allowed: false, autoBlocked: true, autoBlockedTx: event.transaction.hash });
});

on("QuvaVault:TaskSellerReallowed", async ({ event, context }) => {
  const a = event.args;
  await context.db
    .update(taskSeller, { id: sellerKey(event.log.address, a.taskId, a.seller) })
    .set({ allowed: true, autoBlocked: false, autoBlockedTx: null });
});

// --------------------------------------------------------------- payments

async function originOf(context: { db: any }, v: Hex, taskId: bigint, seller: Hex): Promise<string | null> {
  const row = await context.db.find(taskSeller, { id: sellerKey(v, taskId, seller) });
  return row?.origin ?? null;
}

on("QuvaVault:PaymentAuthorized", async ({ event, context }) => {
  const a = event.args;
  const v = event.log.address;
  await context.db.insert(payment).values({
    id: a.paymentId,
    vault: v,
    taskId: a.taskId,
    outcome: "Authorized",
    code: 0,
    paymentId: a.paymentId,
    seller: a.seller,
    origin: await originOf(context, v, a.taskId, a.seller),
    amount: a.amount,
    resourceHash: a.resourceHash,
    validBefore: a.validBefore,
    status: "Open",
    disputed: false,
    txHash: event.transaction.hash,
    timestamp: event.block.timestamp,
  });
  await context.db
    .update(task, { id: taskKey(v, a.taskId) })
    .set((row) => ({ spent: row.spent + a.amount }));

  // A granted approval for this exact request is consumed by this authorization.
  const granted = await context.db.sql
    .select({ id: approval.id })
    .from(approval)
    .where(
      and(
        eq(approval.vault, v),
        eq(approval.taskId, a.taskId),
        eq(approval.seller, a.seller),
        eq(approval.resourceHash, a.resourceHash),
        eq(approval.status, "Granted"),
      ),
    );
  for (const g of granted) await context.db.update(approval, { id: g.id }).set({ status: "Used" });
});

on("QuvaVault:PaymentBlocked", async ({ event, context }) => {
  const a = event.args;
  const v = event.log.address;
  // A payee or price the task never allowed is what an attack (a redirected payTo, an inflated 402) looks like.
  if (a.code === 3 || a.code === 4) await bump(context, (row) => ({ attacksBlocked: row.attacksBlocked + 1 }));
  await context.db.insert(payment).values({
    id: event.id,
    vault: v,
    taskId: a.taskId,
    outcome: "Blocked",
    code: a.code,
    codeName: BLOCK_CODES[a.code as BlockCode] ?? null,
    reason: blockReason(a.code) ?? null,
    seller: a.seller,
    origin: await originOf(context, v, a.taskId, a.seller),
    amount: a.amount,
    disputed: false,
    txHash: event.transaction.hash,
    timestamp: event.block.timestamp,
  });
});

on("QuvaVault:ApprovalRequested", async ({ event, context }) => {
  const a = event.args;
  const v = event.log.address;
  const origin = await originOf(context, v, a.taskId, a.seller);
  const reasons = escalationReasons(a.reasonMask);
  await context.db.insert(payment).values({
    id: event.id,
    vault: v,
    taskId: a.taskId,
    outcome: "NeedsApproval",
    code: a.reasonMask,
    escalation: reasons,
    requestId: a.requestId,
    seller: a.seller,
    origin,
    amount: a.amount,
    resourceHash: a.resourceHash,
    disputed: false,
    txHash: event.transaction.hash,
    timestamp: event.block.timestamp,
  });
  // The vault re-emits for an identical pending request; keep one approval row per requestId.
  await context.db
    .insert(approval)
    .values({
      id: a.requestId,
      vault: v,
      taskId: a.taskId,
      seller: a.seller,
      origin,
      amount: a.amount,
      resourceHash: a.resourceHash,
      reasons,
      expiresAt: a.expiresAt,
      status: "Pending",
      txHash: event.transaction.hash,
      timestamp: event.block.timestamp,
    })
    .onConflictDoNothing();
});

on("QuvaVault:ApprovalGranted", async ({ event, context }) => {
  await context.db.update(approval, { id: event.args.requestId }).set({ status: "Granted" });
});

on("QuvaVault:ApprovalRejected", async ({ event, context }) => {
  await context.db.update(approval, { id: event.args.requestId }).set({ status: "Rejected" });
});

on("QuvaVault:PaymentSettled", async ({ event, context }) => {
  const p = await context.db.update(payment, { id: event.args.paymentId }).set({ status: "Settled" });
  await bump(context, (row) => ({ totalPaid: row.totalPaid + p.amount }));
});

on("QuvaVault:PaymentReleased", async ({ event, context }) => {
  const p = await context.db.update(payment, { id: event.args.paymentId }).set({ status: "Released" });
  await context.db
    .update(task, { id: taskKey(event.log.address, p.taskId) })
    .set((row) => ({ spent: row.spent - p.amount }));
});

// ---------------------------------------------------------- vault and rules

on("QuvaVault:Frozen", async ({ event, context }) => {
  await context.db.update(vault, { id: event.log.address }).set({ frozen: true });
});

on("QuvaVault:VaultAutoFrozen", async ({ event, context }) => {
  await bump(context, (row) => ({ breakerTrips: row.breakerTrips + 1 }));
  await context.db.update(vault, { id: event.log.address }).set({ frozen: true, autoFrozenTx: event.transaction.hash });
});

on("QuvaVault:Unfrozen", async ({ event, context }) => {
  await context.db.update(vault, { id: event.log.address }).set({ frozen: false, autoFrozenTx: null });
});

function applyRule(key: number, value: bigint) {
  if (key === ChangeKey.DAILY_CAP) return { dailyCap: value };
  if (key === ChangeKey.DEFAULT_THRESHOLD) return { defaultApprovalThreshold: value };
  if (key === ChangeKey.DEFAULT_MAX_PER_MINUTE) return { defaultMaxPerMinute: value };
  return {};
}

on("QuvaVault:RuleTightened", async ({ event, context }) => {
  await context.db.update(vault, { id: event.log.address }).set(applyRule(event.args.key, event.args.value));
});

on("QuvaVault:SellerBlocked", async ({ event, context }) => {
  const seller = event.args.seller;
  await context.db
    .update(vault, { id: event.log.address })
    .set((row) => ({ blockedSellers: [...row.blockedSellers.filter((s) => s !== seller), seller] }));
});

on("QuvaVault:ChangeProposed", async ({ event, context }) => {
  const a = event.args;
  await context.db.insert(change).values({
    id: `${event.log.address}:${a.changeId}`,
    vault: event.log.address,
    changeId: a.changeId,
    key: changeKeyName(a.key),
    value: a.value,
    executeAfter: a.executeAfter,
    status: "Pending",
    txHash: event.transaction.hash,
    timestamp: event.block.timestamp,
  });
});

on("QuvaVault:ChangeCancelled", async ({ event, context }) => {
  await context.db.update(change, { id: `${event.log.address}:${event.args.changeId}` }).set({ status: "Cancelled" });
});

on("QuvaVault:ChangeExecuted", async ({ event, context }) => {
  const v = event.log.address;
  const c = await context.db.update(change, { id: `${v}:${event.args.changeId}` }).set({ status: "Done" });
  const key = ChangeKey[c.key as keyof typeof ChangeKey];
  if (key === ChangeKey.UNBLOCK_SELLER) {
    const seller = `0x${c.value.toString(16).padStart(40, "0")}`.toLowerCase();
    await context.db
      .update(vault, { id: v })
      .set((row) => ({ blockedSellers: row.blockedSellers.filter((s) => s.toLowerCase() !== seller) }));
  } else if (key !== ChangeKey.ADD_AGENT) {
    await context.db.update(vault, { id: v }).set(applyRule(key, c.value));
  }
});

// ------------------------------------------------------- agents and funds

on("QuvaVault:AgentAdded", async ({ event, context }) => {
  const { agentId, key } = event.args;
  if (!(await context.db.find(vault, { id: event.log.address }))) return; // agent 1, handled at VaultCreated
  await context.db
    .update(vault, { id: event.log.address })
    .set((row) => ({ agents: { ...row.agents, [agentId.toString()]: key } }));
});

on("QuvaVault:AgentRotated", async ({ event, context }) => {
  const { agentId, newKey } = event.args;
  await context.db
    .update(vault, { id: event.log.address })
    .set((row) => ({ agents: { ...row.agents, [agentId.toString()]: newKey } }));
});

on("QuvaVault:Deposited", async ({ event, context }) => {
  await context.db
    .update(vault, { id: event.log.address })
    .set((row) => ({ deposited: row.deposited + event.args.amount }));
});

on("QuvaVault:Withdrawn", async ({ event, context }) => {
  await context.db
    .update(vault, { id: event.log.address })
    .set((row) => ({ withdrawn: row.withdrawn + event.args.amount }));
});

// --------------------------------------------------------------- disputes

on("QuvaVault:DisputeFlagged", async ({ event, context }) => {
  const { paymentId, evidenceHash } = event.args;
  await context.db
    .insert(dispute)
    .values({
      id: paymentId,
      vault: event.log.address,
      evidenceHash,
      confirmed: false,
      flaggedAt: event.block.timestamp,
    })
    .onConflictDoUpdate({ evidenceHash, flaggedAt: event.block.timestamp });
  await context.db.update(payment, { id: paymentId }).set({ disputed: true });
});

on("QuvaVault:DisputeConfirmed", async ({ event, context }) => {
  await context.db
    .update(dispute, { id: event.args.paymentId })
    .set({ confirmed: true, seller: event.args.seller, confirmedAt: event.block.timestamp });
});

// ------------------------------------------------------- ERC-8004 identity

on("IdentityRegistry:Registered", async ({ event, context }) => {
  await context.db.insert(identity).values({
    id: event.args.agentId,
    owner: event.args.owner,
    txHash: event.transaction.hash,
    timestamp: event.block.timestamp,
  });
});

on("IdentityRegistry:MetadataSet", async ({ event, context }) => {
  const { agentId, metadataKey, metadataValue } = event.args;
  if (metadataKey === "quvaVault" && metadataValue.length === 42) {
    await context.db.update(identity, { id: agentId }).set({ vault: getAddress(metadataValue).toLowerCase() as Hex });
  } else if (metadataKey === "quvaTask" && metadataValue.length === 66) {
    await context.db.update(identity, { id: agentId }).set({ taskId: hexToBigInt(metadataValue) });
  }
});
