"use client";
import type { Address } from "viem";
import { short } from "./chain";
import { useApprovalRows, useLedger, type LedgerRow } from "./indexer";
import { rowStatus, type Status } from "./status";

export interface ViewRow extends LedgerRow {
  view: Status;
  why: string;
}

/** Seller as the owner knows it: the origin's host when the task lists it, else the short address. */
export function sellerLabel(row: { origin: string | null; seller: string }) {
  if (row.origin) {
    try {
      return new URL(row.origin).host;
    } catch {
      return row.origin;
    }
  }
  return short(row.seller);
}

/** Ledger rows (newest first) with their display status, resolving approval state for NeedsApproval rows. */
export function useViewRows(vault: Address | undefined) {
  const ledger = useLedger(vault);
  const ids = [...new Set((ledger.data ?? []).map((r) => r.requestId).filter((id): id is `0x${string}` => !!id))];
  const approvals = useApprovalRows(ids);
  const now = Math.floor(Date.now() / 1000);
  const rows: ViewRow[] = (ledger.data ?? []).map((r) => {
    const { status, reason } = rowStatus(r, r.requestId ? approvals.data?.get(r.requestId) : undefined, now);
    return { ...r, view: status, why: reason };
  });
  return { rows, isLoading: ledger.isLoading, error: ledger.error };
}
