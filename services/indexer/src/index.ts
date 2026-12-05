import { ponder } from "ponder:registry";
import { approval, change, dispute, payment, task, taskSeller, vault } from "ponder:schema";
import { and, eq } from "ponder";
import type { Hex } from "viem";
import { BLOCK_CODES, blockReason, ChangeKey, escalationReasons, quvaVaultAbi, type BlockCode } from "shared";

// State changes only from events. The one chain read is the vault's starting config at creation.

const taskKey = (v: Hex, taskId: bigint) => `${v}:${taskId}`;
const sellerKey = (v: Hex, taskId: bigint, seller: Hex) => `${v}:${taskId}:${seller.toLowerCase()}`;
const changeKeyName = (k: number) => Object.entries(ChangeKey).find(([, v]) => v === k)?.[0] ?? `KEY_${k}`;

ponder.on("QuvaVaultFactory:VaultCreated", async ({ event, context }) => {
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
    dailyCap: cfg[0],
    defaultApprovalThreshold: cfg[1],
    defaultMaxPerMinute: cfg[2],
    blockedSellers: [],
    agents: { "1": firstAgent },
    captureOperators: {},
    deposited: 0n,
    withdrawn: 0n,
  });
});

// ------------------------------------------------------------------ tasks

ponder.on("QuvaVault:TaskCreated", async ({ event, context }) => {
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
    closed: false,
    createdAt: event.block.timestamp,
  });
});

ponder.on("QuvaVault:TaskSellerAdded", async ({ event, context }) => {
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

ponder.on("QuvaVault:TaskLowered", async ({ event, context }) => {
  const a = event.args;
  await context.db
    .update(task, { id: taskKey(event.log.address, a.taskId) })
    .set({ budget: a.budget, approvalThreshold: a.approvalThreshold, maxPerMinute: a.maxPerMinute });
});

ponder.on("QuvaVault:TaskClosed", async ({ event, context }) => {
  await context.db.update(task, { id: taskKey(event.log.address, event.args.taskId) }).set({ closed: true });
});

ponder.on("QuvaVault:TaskPaused", async ({ event, context }) => {
  await context.db.update(task, { id: taskKey(event.log.address, event.args.taskId) }).set({ paused: true });
});

ponder.on("QuvaVault:AutoPaused", async ({ event, context }) => {
  await context.db
    .update(task, { id: taskKey(event.log.address, event.args.taskId) })
    .set({ paused: true, autoPaused: true });
});

ponder.on("QuvaVault:TaskUnpaused", async ({ event, context }) => {
  await context.db
    .update(task, { id: taskKey(event.log.address, event.args.taskId) })
    .set({ paused: false, autoPaused: false });
});

ponder.on("QuvaVault:TaskSellerRemoved", async ({ event, context }) => {
  const a = event.args;
  await context.db.update(taskSeller, { id: sellerKey(event.log.address, a.taskId, a.seller) }).set({ allowed: false });
});

ponder.on("QuvaVault:TaskSellerPriceLowered", async ({ event, context }) => {
  const a = event.args;
  await context.db
    .update(taskSeller, { id: sellerKey(event.log.address, a.taskId, a.seller) })
    .set({ maxPrice: a.maxPrice });
});

ponder.on("QuvaVault:SellerAutoBlocked", async ({ event, context }) => {
  const a = event.args;
  await context.db
    .update(taskSeller, { id: sellerKey(event.log.address, a.taskId, a.seller) })
    .set({ allowed: false, autoBlocked: true });
});

ponder.on("QuvaVault:TaskSellerReallowed", async ({ event, context }) => {
  const a = event.args;
  await context.db
    .update(taskSeller, { id: sellerKey(event.log.address, a.taskId, a.seller) })
    .set({ allowed: true, autoBlocked: false });
});

// --------------------------------------------------------------- payments

async function originOf(context: { db: any }, v: Hex, taskId: bigint, seller: Hex): Promise<string | null> {
  const row = await context.db.find(taskSeller, { id: sellerKey(v, taskId, seller) });
  return row?.origin ?? null;
}

ponder.on("QuvaVault:PaymentAuthorized", async ({ event, context }) => {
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

ponder.on("QuvaVault:PaymentBlocked", async ({ event, context }) => {
  const a = event.args;
  const v = event.log.address;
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

ponder.on("QuvaVault:ApprovalRequested", async ({ event, context }) => {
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

ponder.on("QuvaVault:ApprovalGranted", async ({ event, context }) => {
  await context.db.update(approval, { id: event.args.requestId }).set({ status: "Granted" });
});

ponder.on("QuvaVault:ApprovalRejected", async ({ event, context }) => {
  await context.db.update(approval, { id: event.args.requestId }).set({ status: "Rejected" });
});

ponder.on("QuvaVault:PaymentSettled", async ({ event, context }) => {
  await context.db.update(payment, { id: event.args.paymentId }).set({ status: "Settled" });
});

// Auth-capture (SPEC 11): terms right after PaymentAuthorized, Escrowed once collected, Returned on reclaim.
ponder.on("QuvaVault:PaymentEscrowTerms", async ({ event, context }) => {
  await context.db
    .update(payment, { id: event.args.paymentId })
    .set({ operator: event.args.operator, captureDeadline: BigInt(event.args.authorizationExpiry) });
});

ponder.on("QuvaVault:PaymentEscrowed", async ({ event, context }) => {
  await context.db.update(payment, { id: event.args.paymentId }).set({ status: "Escrowed" });
});

ponder.on("QuvaVault:PaymentReclaimed", async ({ event, context }) => {
  const p = await context.db
    .update(payment, { id: event.args.paymentId })
    .set({ status: "Returned", returned: event.args.returned });
  await context.db
    .update(task, { id: taskKey(event.log.address, p.taskId) })
    .set((row) => ({ spent: row.spent - event.args.returned }));
});

ponder.on("QuvaVault:CaptureOperatorSet", async ({ event, context }) => {
  const seller = event.args.seller.toLowerCase();
  await context.db.update(vault, { id: event.log.address }).set((row) => {
    const captureOperators = { ...row.captureOperators };
    if (BigInt(event.args.operator) === 0n) delete captureOperators[seller];
    else captureOperators[seller] = event.args.operator;
    return { captureOperators };
  });
});

ponder.on("QuvaVault:PaymentReleased", async ({ event, context }) => {
  const p = await context.db.update(payment, { id: event.args.paymentId }).set({ status: "Released" });
  await context.db
    .update(task, { id: taskKey(event.log.address, p.taskId) })
    .set((row) => ({ spent: row.spent - p.amount }));
});

// ---------------------------------------------------------- vault and rules

ponder.on("QuvaVault:Frozen", async ({ event, context }) => {
  await context.db.update(vault, { id: event.log.address }).set({ frozen: true });
});

ponder.on("QuvaVault:VaultAutoFrozen", async ({ event, context }) => {
  await context.db.update(vault, { id: event.log.address }).set({ frozen: true });
});

ponder.on("QuvaVault:Unfrozen", async ({ event, context }) => {
  await context.db.update(vault, { id: event.log.address }).set({ frozen: false });
});

function applyRule(key: number, value: bigint) {
  if (key === ChangeKey.DAILY_CAP) return { dailyCap: value };
  if (key === ChangeKey.DEFAULT_THRESHOLD) return { defaultApprovalThreshold: value };
  if (key === ChangeKey.DEFAULT_MAX_PER_MINUTE) return { defaultMaxPerMinute: value };
  return {};
}

ponder.on("QuvaVault:RuleTightened", async ({ event, context }) => {
  await context.db.update(vault, { id: event.log.address }).set(applyRule(event.args.key, event.args.value));
});

ponder.on("QuvaVault:SellerBlocked", async ({ event, context }) => {
  const seller = event.args.seller;
  await context.db
    .update(vault, { id: event.log.address })
    .set((row) => ({ blockedSellers: [...row.blockedSellers.filter((s) => s !== seller), seller] }));
});

ponder.on("QuvaVault:ChangeProposed", async ({ event, context }) => {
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

ponder.on("QuvaVault:ChangeCancelled", async ({ event, context }) => {
  await context.db.update(change, { id: `${event.log.address}:${event.args.changeId}` }).set({ status: "Cancelled" });
});

ponder.on("QuvaVault:ChangeExecuted", async ({ event, context }) => {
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

ponder.on("QuvaVault:AgentAdded", async ({ event, context }) => {
  const { agentId, key } = event.args;
  if (!(await context.db.find(vault, { id: event.log.address }))) return; // agent 1, handled at VaultCreated
  await context.db
    .update(vault, { id: event.log.address })
    .set((row) => ({ agents: { ...row.agents, [agentId.toString()]: key } }));
});

ponder.on("QuvaVault:AgentRotated", async ({ event, context }) => {
  const { agentId, newKey } = event.args;
  await context.db
    .update(vault, { id: event.log.address })
    .set((row) => ({ agents: { ...row.agents, [agentId.toString()]: newKey } }));
});

ponder.on("QuvaVault:Deposited", async ({ event, context }) => {
  await context.db
    .update(vault, { id: event.log.address })
    .set((row) => ({ deposited: row.deposited + event.args.amount }));
});

ponder.on("QuvaVault:Withdrawn", async ({ event, context }) => {
  await context.db
    .update(vault, { id: event.log.address })
    .set((row) => ({ withdrawn: row.withdrawn + event.args.amount }));
});

// --------------------------------------------------------------- disputes

ponder.on("QuvaVault:DisputeFlagged", async ({ event, context }) => {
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

ponder.on("QuvaVault:DisputeConfirmed", async ({ event, context }) => {
  await context.db
    .update(dispute, { id: event.args.paymentId })
    .set({ confirmed: true, seller: event.args.seller, confirmedAt: event.block.timestamp });
});
