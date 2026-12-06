import type { LedgerRow, ApprovalRow } from "./indexer";

export type Status = "Paid" | "Pending" | "Returned" | "Waiting" | "Approved" | "Expired" | "Rejected" | "Blocked";

export const STATUS_STYLE: Record<Status, { bg: string; fg: string; border: string }> = {
  Paid: { bg: "#D1FAE5", fg: "#065F46", border: "#E2E8F0" },
  Pending: { bg: "#E8EFFB", fg: "#1E40AF", border: "#E2E8F0" },
  Returned: { bg: "#EDE9FE", fg: "#5B21B6", border: "#E2E8F0" },
  Waiting: { bg: "#FEF3C7", fg: "#92400E", border: "#FCD34D" },
  Approved: { bg: "#D1FAE5", fg: "#065F46", border: "#E2E8F0" },
  Expired: { bg: "#EEF1F6", fg: "#3D4A5C", border: "#E2E8F0" },
  Rejected: { bg: "#FEE2E2", fg: "#991B1B", border: "#E2E8F0" },
  Blocked: { bg: "#FEE2E2", fg: "#991B1B", border: "#FCA5A5" },
};

/** The one place that turns an indexer ledger row into the status and reason the owner sees. */
export function rowStatus(row: LedgerRow, approval: ApprovalRow | undefined, nowSec: number): { status: Status; reason: string } {
  if (row.outcome === "Blocked") return { status: "Blocked", reason: row.reason ?? "Blocked by your rules." };
  if (row.outcome === "Authorized") {
    if (row.status === "Settled") return { status: "Paid", reason: "Approved seller, under limit" };
    if (row.status === "Released") return { status: "Returned", reason: "Not settled in time; budget returned" };
    return { status: "Pending", reason: "Authorized; waiting for the seller to collect" };
  }
  const reasons = (row.escalation ?? []).join(" · ");
  if (!approval) return { status: "Waiting", reason: reasons };
  if (approval.status === "Rejected") return { status: "Rejected", reason: "You rejected it. Nothing was paid." };
  if (approval.status === "Granted" || approval.status === "Used") return { status: "Approved", reason: `Approved by you · ${reasons}` };
  if (Number(approval.expiresAt) <= nowSec) return { status: "Expired", reason: "Approval not given in time. Nothing was paid." };
  return { status: "Waiting", reason: reasons };
}
