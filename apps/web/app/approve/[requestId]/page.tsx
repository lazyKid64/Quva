"use client";
import { use, useEffect, useState } from "react";
import { isHex, type Hex } from "viem";
import { useConnection, useReadContract } from "wagmi";
import { ApprovalStatus, quvaVaultAbi } from "shared";
import { RibbonBackground } from "@/components/RibbonBackground";
import { ConnectButton, ErrorText } from "@/components/ui/bits";
import { useApprovalRow, useTasks } from "@/lib/indexer";
import { fmt } from "@/lib/money";
import { sellerLabel } from "@/lib/rows";
import { useTx } from "@/lib/tx";

const LOOK = {
  pending: ["Waiting for you", "#FEF3C7", "#92400E", "#FCD34D"],
  approved: ["Approved by you", "#D1FAE5", "#065F46", "#6EE7B7"],
  rejected: ["Rejected", "#FEE2E2", "#991B1B", "#FCA5A5"],
  expired: ["Expired", "#EEF2F1", "#3D4D48", "#E2ECE9"],
} as const;

export default function ApprovePage({ params }: { params: Promise<{ requestId: string }> }) {
  const { requestId } = use(params);
  const valid = isHex(requestId) && requestId.length === 66;
  return (
    <div className="relative isolate mx-auto box-border flex min-h-screen max-w-[430px] flex-col gap-4 px-5 pb-7 pt-12 text-ink">
      <RibbonBackground />
      <div className="flex items-center gap-2.5">
        <span className="text-lg font-bold">Quva</span>
        <span className="ml-auto text-[13px] text-sub">Approval request</span>
      </div>
      {valid ? <Request requestId={requestId as Hex} /> : <span className="text-sm">This link is not a valid approval request.</span>}
    </div>
  );
}

function Request({ requestId }: { requestId: Hex }) {
  const { isConnected } = useConnection();
  const row = useApprovalRow(requestId);
  const vault = row.data?.vault;
  const tasks = useTasks(vault);
  const tx = useTx();
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  // The decision is read from chain; the indexer only supplies the seller origin and task name.
  const onchain = useReadContract({
    address: vault,
    abi: quvaVaultAbi,
    functionName: "approvals",
    args: [requestId],
    query: { enabled: !!vault, refetchInterval: 4_000 },
  });

  if (row.isLoading || (vault && onchain.isLoading)) return <span className="text-sm text-sub">Loading…</span>;
  if (!row.data || !onchain.data) return <span className="text-sm">Approval request not found.</span>;

  const [taskId, , maxAmount, , expiresAt, status] = onchain.data;
  const expired = status === ApprovalStatus.Pending && now >= Number(expiresAt);
  const state =
    status === ApprovalStatus.Rejected ? "rejected"
      : status === ApprovalStatus.Granted || status === ApprovalStatus.Used ? "approved"
        : expired ? "expired" : "pending";
  const [badge, badgeBg, badgeFg, border] = LOOK[state];
  const left = Math.max(0, Number(expiresAt) - now);
  const until = new Date(Number(expiresAt) * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const task = tasks.data?.find((t) => t.taskId === taskId.toString());
  const call = (fn: "approve" | "reject") =>
    tx.send([{ address: vault!, abi: quvaVaultAbi, functionName: fn, args: [requestId] }]);

  return (
    <>
      <div className="flex flex-col gap-[18px] rounded-[20px] border bg-white p-6" style={{ borderColor: border }}>
        <div className="flex items-center justify-between">
          <span className="rounded-md px-2.5 py-[5px] text-xs font-semibold" style={{ background: badgeBg, color: badgeFg }}>{badge}</span>
          <span className="text-[13px] tabular-nums text-sub">
            {state === "pending" ? `Expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : state === "approved" ? "Approved" : "No money moved"}
          </span>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm text-sub">Your agent wants to pay</span>
          <span className="text-[52px] font-bold leading-none">{fmt(maxAmount)}</span>
          <span className="text-[17px] font-semibold">to {sellerLabel(row.data)}</span>
        </div>
        <div className="flex flex-col gap-2.5 border-t border-line pt-4 text-sm">
          <div className="flex justify-between gap-3"><span className="text-sub">Task</span><span className="text-right">{task?.name ?? `Task ${taskId}`}</span></div>
          {task && <div className="flex justify-between gap-3"><span className="text-sub">Budget</span><span>{fmt(task.budget)}</span></div>}
          <div className="flex justify-between gap-3"><span className="text-sub">You sign</span><span className="text-right">Max {fmt(maxAmount)}, once, until {until}</span></div>
        </div>
        <div className="rounded-xl bg-bg p-3.5 text-sm leading-normal text-ink-2">
          <span className="font-semibold text-ink">Why it needs you: </span>
          {row.data.reasons.join(" · ")}
        </div>
      </div>

      {state === "pending" && (
        <div className="mt-auto flex flex-col gap-2.5">
          {!isConnected ? (
            <ConnectButton />
          ) : (
            <>
              <button type="button" disabled={tx.pending} onClick={() => call("approve")} className="flex h-14 cursor-pointer items-center justify-center gap-2.5 rounded-[14px] border-0 bg-teal text-[17px] font-semibold text-white disabled:opacity-60">
                {tx.pending ? "Confirming…" : "Approve with passkey"}
              </button>
              <button type="button" disabled={tx.pending} onClick={() => call("reject")} className="h-14 cursor-pointer rounded-[14px] border border-[#FCA5A5] bg-white text-[17px] font-semibold text-red disabled:opacity-60">
                Reject
              </button>
            </>
          )}
          <ErrorText error={tx.error} />
          <span className="text-center text-[13px] text-sub">If you do nothing, it expires and no money moves.</span>
        </div>
      )}
      {state !== "pending" && (
        <div className="mt-auto flex flex-col items-center gap-2.5 text-center">
          <span className="text-[22px] font-semibold">
            {state === "approved" ? "Payment approved" : state === "rejected" ? "Payment rejected" : "Expired, nothing was paid"}
          </span>
          <span className="text-sm text-sub">
            {state === "approved"
              ? "Your agent can now make this one payment. It shows in your ledger."
              : state === "rejected"
                ? "The agent was told no and will continue without it."
                : "The request ran out of time. No money moved."}
          </span>
        </div>
      )}
    </>
  );
}
