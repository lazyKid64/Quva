import type { LedgerRow, ApprovalRow } from "./indexer";

export type Status = "Paid" | "Pending" | "In escrow" | "Returned" | "Waiting" | "Approved" | "Expired" | "Rejected" | "Blocked";

export const STATUS_STYLE: Record<Status, { bg: string; fg: string; border: string }> = {
  Paid: { bg: "#D1FAE5", fg: "#065F46", border: "#E2ECE9" },
  Pending: { bg: "#E6F4F1", fg: "#115E59", border: "#E2ECE9" },
  "In escrow": { bg: "#CCFBF1", fg: "#0F766E", border: "#99F6E4" },
  Returned: { bg: "#DBEAFE", fg: "#1E40AF", border: "#E2ECE9" },
  Waiting: { bg: "#FEF3C7", fg: "#92400E", border: "#FCD34D" },
  Approved: { bg: "#D1FAE5", fg: "#065F46", border: "#E2ECE9" },
  Expired: { bg: "#EEF2F1", fg: "#3D4D48", border: "#E2ECE9" },
  Rejected: { bg: "#FEE2E2", fg: "#991B1B", border: "#E2ECE9" },
  Blocked: { bg: "#FEE2E2", fg: "#991B1B", border: "#FCA5A5" },
};

/** The one place that turns an indexer ledger row into the status and reason the owner sees. */
export function rowStatus(row: LedgerRow, approval: ApprovalRow | undefined, nowSec: number): { status: Status; reason: string } {
  if (row.outcome === "Blocked") return { status: "Blocked", reason: row.reason ?? "Blocked by your rules." };
  if (row.outcome === "Authorized") {
    const escrow = row.operator !== null;
    if (row.status === "Settled") {
      return { status: "Paid", reason: escrow ? "Paid on delivery" : "Approved seller, under limit" };
    }
    if (row.status === "Released") return { status: "Returned", reason: "Not settled in time; budget returned" };
    if (row.status === "Escrowed") return { status: "In escrow", reason: "Held until the seller delivers" };
    if (row.status === "Returned") {
      return { status: "Returned", reason: "Not captured by the deadline; returned to the wallet and budget" };
    }
    return { status: "Pending", reason: "Authorized; waiting for the seller to collect" };
  }
  const reasons = (row.escalation ?? []).join(" · ");
  if (!approval) return { status: "Waiting", reason: reasons };
  if (approval.status === "Rejected") return { status: "Rejected", reason: "You rejected it. Nothing was paid." };
  if (approval.status === "Granted" || approval.status === "Used") return { status: "Approved", reason: `Approved by you · ${reasons}` };
  if (Number(approval.expiresAt) <= nowSec) return { status: "Expired", reason: "Approval not given in time. Nothing was paid." };
  return { status: "Waiting", reason: reasons };
}
