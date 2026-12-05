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
  dailyCap: string;
  defaultApprovalThreshold: string;
  defaultMaxPerMinute: string;
  blockedSellers: Address[];
  /** Pay-on-delivery operator per seller (lowercase seller address to operator). */
  captureOperators: Record<string, Address>;
  agents: Record<string, Address>;
}
export interface TaskSellerRow {
  seller: Address;
  origin: string;
  maxPrice: string;
  tolBps: number;
  allowed: boolean;
  autoBlocked: boolean;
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
  status: "Open" | "Settled" | "Released" | "Escrowed" | "Returned" | null;
  /** Auth-capture (pay on delivery) only. */
  operator: Address | null;
  captureDeadline: string | null;
  returned: string | null;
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
