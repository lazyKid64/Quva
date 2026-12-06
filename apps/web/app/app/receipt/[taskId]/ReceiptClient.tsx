"use client";
import { useState } from "react";
import type { Address } from "viem";
import { PageHeader, Pill, TxHash } from "@/components/ui/bits";
import { addressLink, chain, short } from "@/lib/chain";
import { useApprovalRows, useReceipt } from "@/lib/indexer";
import { fmt } from "@/lib/money";
import { sellerLabel } from "@/lib/rows";
import { rowStatus } from "@/lib/status";

/** SPEC 14: every paid and blocked call for one task, oldest first, from public chain data. No wallet needed. */
export function ReceiptClient({ vault, taskId }: { vault: Address; taskId: string }) {
  const { data, isLoading, error } = useReceipt(vault, taskId);
  const [copied, setCopied] = useState(false);
  const task = data?.task;
  const now = Math.floor(Date.now() / 1000);
  const ids = [...new Set((data?.rows ?? []).map((r) => r.requestId).filter((id): id is `0x${string}` => !!id))];
  const approvals = useApprovalRows(ids);
  const rows = (data?.rows ?? []).map((r) => ({ ...r, ...rowStatus(r, r.requestId ? approvals.data?.get(r.requestId) : undefined, now) }));
  const sum = (pick: (r: (typeof rows)[number]) => boolean) => rows.filter(pick).reduce((a, r) => a + BigInt(r.amount), 0n);
  const spent = task ? BigInt(task.spent) : sum((r) => r.status === "Paid");
  const blocked = sum((r) => r.status === "Blocked");
  const blockedCount = rows.filter((r) => r.status === "Blocked").length;
  const left = task ? BigInt(task.budget) - spent : undefined;
  const vaultLink = addressLink(vault);

  return (
    <>
      <PageHeader
        title={task ? `Receipt · ${task.name}` : `Receipt · task ${taskId}`}
        sub={`Every call this agent paid for or was stopped from paying, read from ${chain.name}. Anyone with this link can check it.`}
      >
        <button
          type="button"
          onClick={() => { void navigator.clipboard.writeText(window.location.href); setCopied(true); }}
          className="cursor-pointer rounded-[10px] border-0 bg-teal px-4 py-2.5 text-sm font-semibold text-white"
        >
          {copied ? "Link copied ✓" : "Copy share link"}
        </button>
        {vaultLink && (
          <a href={vaultLink} target="_blank" rel="noreferrer" className="rounded-[10px] border border-line-2 bg-white px-4 py-2.5 text-sm font-semibold text-ink">
            Vault on the explorer ↗
          </a>
        )}
      </PageHeader>

      <section className="overflow-x-auto rounded-[14px] border border-line bg-white">
        <div className="heading-band flex flex-wrap items-center justify-between gap-3 border-b border-line-2 bg-teal-wash px-5 py-4">
          <h2 className="m-0 text-[17px] font-bold">Calls, oldest first</h2>
          <span className="text-xs text-sub">Vault {short(vault)} · task {taskId}</span>
        </div>
        {error ? (
          <p className="m-0 px-5 py-4 text-sm text-red">The indexer is unreachable, so the receipt can&apos;t load right now.</p>
        ) : isLoading ? (
          <p className="m-0 px-5 py-4 text-sm text-sub">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="m-0 px-5 py-4 text-sm text-sub">No calls for this task yet.</p>
        ) : (
          <table className="w-full min-w-[820px] border-collapse text-[13px]">
            <thead>
              <tr className="bg-bg text-left text-xs text-ink-2">
                {["Time", "Seller", "Amount", "Outcome", "Why", "Transaction"].map((h) => (
                  <th key={h} className="px-5 py-2.5 font-semibold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-line-3">
                  <td className="whitespace-nowrap px-5 py-3 text-ink-2">{new Date(Number(r.timestamp) * 1000).toLocaleString()}</td>
                  <td className="px-5 py-3 font-semibold">{sellerLabel(r)}</td>
                  <td className="whitespace-nowrap px-5 py-3 tabular-nums">{fmt(r.amount)}</td>
                  <td className="px-5 py-3"><Pill status={r.status} /></td>
                  <td className="px-5 py-3 text-ink-2">{r.reason}</td>
                  <td className="px-5 py-3"><TxHash hash={r.txHash} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
        {[
          ["Spent", fmt(spent), task ? `of a ${fmt(task.budget)} budget` : "settled and pending"],
          ["Blocked", fmt(blocked), `${blockedCount} call${blockedCount === 1 ? "" : "s"} stopped onchain`],
          ["Budget left", left !== undefined ? fmt(left > 0n ? left : 0n) : "–", task?.closed ? "task closed" : "still available to the agent"],
        ].map(([label, value, note]) => (
          <div key={label} className="flex flex-col gap-1.5 rounded-[14px] border border-line bg-white px-5 py-[18px]">
            <span className="text-[11px] uppercase tracking-[0.18em] text-sub">{label}</span>
            <span className="text-[26px] font-bold tabular-nums">{value}</span>
            <span className="text-xs text-sub">{note}</span>
          </div>
        ))}
      </div>
    </>
  );
}
