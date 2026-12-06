"use client";
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Address, Hex } from "viem";
import { indexerUrl } from "./chain";
import { demoApprovals, demoChanges, demoLedger, demoTasks, demoVaultRow, useDemo } from "./demo";

// Row shapes from services/indexer (bigints arrive as strings).
export interface VaultRow {
  id: Address;
  owner: Address;
  frozen: boolean;
  /** The breaker's VaultAutoFrozen transaction, while the vault stays frozen. */
  autoFrozenTx?: Hex | null;
  dailyCap: string;
  defaultApprovalThreshold: string;
  defaultMaxPerMinute: string;
  blockedSellers: Address[];
  agents: Record<string, Address>;
}
export interface TaskSellerRow {
  seller: Address;
  origin: string;
  maxPrice: string;
  tolBps: number;
  allowed: boolean;
  autoBlocked: boolean;
  autoBlockedTx?: Hex | null;
}
export interface TaskRow {
  id: string;
  taskId: string;
  name: string;
  agentId: string;
  budget: string;
  spent: string;
  expiry: string;
  approvalThreshold: string;
  maxPerMinute: string;
  paused: boolean;
  autoPaused: boolean;
  autoPausedTx?: Hex | null;
  closed: boolean;
  sellers: TaskSellerRow[];
}
export interface LedgerRow {
  id: string;
  taskId: string;
  outcome: "Authorized" | "NeedsApproval" | "Blocked";
  code: number;
  codeName: string | null;
  reason: string | null;
  escalation: string[] | null;
  paymentId: Hex | null;
  requestId: Hex | null;
  seller: Address;
  origin: string | null;
  amount: string;
  status: "Open" | "Settled" | "Released" | null;
  disputed: boolean;
  txHash: Hex;
  timestamp: string;
}
export interface ApprovalRow {
  id: Hex;
  vault: Address;
  taskId: string;
  seller: Address;
  origin: string | null;
  amount: string;
  reasons: string[];
  expiresAt: string;
  status: "Pending" | "Granted" | "Used" | "Rejected";
}
export interface ChangeRow {
  id: string;
  changeId: string;
  key: string;
  value: string;
  executeAfter: string;
  status: "Pending" | "Done" | "Cancelled";
}

export interface Counters {
  totalPaid: string;
  attacksBlocked: number;
  blockedAttempts: number;
  breakerTrips: number;
  txs: number;
  lastTx: Hex | null;
}
export interface RecentRow {
  id: string;
  outcome: "Authorized" | "Blocked";
  codeName: string | null;
  status: "Open" | "Settled" | "Released" | null;
  origin: string | null;
  amount: string;
  txHash: Hex;
  timestamp: string;
}
export interface IndexerStatus {
  block: number;
  timestamp: number;
}
export interface IdentityRow {
  id: string;
  owner: Address;
  vault: Address | null;
  taskId: string | null;
  txHash: Hex;
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(new URL(path, indexerUrl));
  if (res.status === 404) return null as T;
  if (!res.ok) throw new Error(`Indexer returned ${res.status} for ${path}`);
  return (await res.json()) as T;
}

const POLL_MS = 5_000;

/** An indexer query that, in demo mode, returns the sample data instead of calling the indexer. */
function useIndexer<T>(key: unknown[], path: string, enabled: boolean, sample: () => T) {
  const demo = useDemo();
  return useQuery({
    queryKey: [...key, demo ? "demo" : "live"],
    queryFn: demo ? async () => sample() : () => get<T>(path),
    enabled: demo || enabled,
    refetchInterval: demo ? false : POLL_MS,
    // Fail fast when the indexer is down (the poll tries again), so pages show the demo instead of loading.
    retry: false,
  });
}

export function useVaults(owner: Address | undefined) {
  return useIndexer(["vaults", owner], `/vaults?owner=${owner}`, !!owner, () => [demoVaultRow()]);
}

export function useVaultRow(vault: Address | undefined) {
  return useIndexer<VaultRow | null>(["vault", vault], `/vaults/${vault}`, !!vault, demoVaultRow);
}

export function useTasks(vault: Address | undefined) {
  return useIndexer(["tasks", vault], `/tasks?vault=${vault}`, !!vault, demoTasks);
}

export function useLedger(vault: Address | undefined, limit = 200) {
  return useIndexer(["ledger", vault, limit], `/ledger?vault=${vault}&limit=${limit}`, !!vault, demoLedger);
}

/** Pending approvals for the vault. */
export function usePendingApprovals(vault: Address | undefined) {
  return useIndexer(["approvals", vault], `/approvals/pending?vault=${vault}`, !!vault, demoApprovals);
}

export function useApprovalRow(requestId: string | undefined) {
  return useIndexer<ApprovalRow | null>(["approval", requestId], `/approvals/${requestId}`, !!requestId, () =>
    demoApprovals().find((a) => a.id === requestId) ?? null,
  );
}

export function useApprovalRows(ids: string[]) {
  const demo = useDemo();
  return useQuery({
    queryKey: ["approvalRows", ids, demo ? "demo" : "live"],
    queryFn: async () => {
      const rows = demo ? demoApprovals() : await Promise.all(ids.map((id) => get<ApprovalRow | null>(`/approvals/${id}`)));
      return new Map(rows.filter((r): r is ApprovalRow => !!r).map((r) => [r.id, r]));
    },
    enabled: ids.length > 0,
    refetchInterval: demo ? false : POLL_MS,
  });
}

export function usePendingChanges(vault: Address | undefined) {
  return useIndexer(["changes", vault], `/changes/pending?vault=${vault}`, !!vault, demoChanges);
}

/** Live updates: the indexer's SSE stream pushes new ledger rows; each one refreshes every indexer query. */
export function useLiveUpdates(vault: Address | undefined) {
  const queryClient = useQueryClient();
  const demo = useDemo();
  useEffect(() => {
    if (!vault || demo) return;
    const source = new EventSource(new URL(`/ledger/stream?vault=${vault}`, indexerUrl));
    source.addEventListener("ledger", () => void queryClient.invalidateQueries());
    return () => source.close();
  }, [vault, demo, queryClient]);
}

/** Live counters (SPEC 13). No demo data: when the indexer is down the caller shows nothing rather than numbers. */
export function useCounters() {
  return useQuery({
    queryKey: ["counters"],
    queryFn: () => get<Counters>("/counters"),
    refetchInterval: POLL_MS,
    retry: false,
  });
}

/** The latest paid and blocked calls across all vaults, for the landing page feed. */
export function useRecent() {
  return useQuery({ queryKey: ["recent"], queryFn: () => get<RecentRow[]>("/recent"), refetchInterval: POLL_MS, retry: false });
}

/** The last block the indexer has processed, from Ponder's built-in /status route. */
export function useIndexerStatus() {
  return useQuery({
    queryKey: ["indexerStatus"],
    queryFn: async () => {
      const all = await get<Record<string, { block: { number: number; timestamp: number } }>>("/status");
      const first = Object.values(all ?? {})[0];
      return first ? ({ block: first.block.number, timestamp: first.block.timestamp } satisfies IndexerStatus) : null;
    },
    refetchInterval: POLL_MS,
    retry: false,
  });
}

/** The vault's ERC-8004 agent identities (SPEC 12). */
export function useIdentities(vault: Address | undefined) {
  return useIndexer<IdentityRow[]>(["identity", vault], `/identity?vault=${vault}`, !!vault, () => []);
}

/** One task's ledger for the public receipt (SPEC 14): no wallet and no demo data, oldest first. */
export function useReceipt(vault: Address | undefined, taskId: string) {
  return useQuery({
    queryKey: ["receipt", vault, taskId],
    queryFn: async () => {
      const [rows, tasks] = await Promise.all([
        get<LedgerRow[]>(`/ledger?vault=${vault}&task=${taskId}&limit=500`),
        get<TaskRow[]>(`/tasks?vault=${vault}`),
      ]);
      return { rows: [...(rows ?? [])].reverse(), task: (tasks ?? []).find((t) => t.taskId === taskId) ?? null };
    },
    enabled: !!vault,
    refetchInterval: POLL_MS,
    retry: false,
  });
}
