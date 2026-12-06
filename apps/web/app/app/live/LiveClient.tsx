"use client";
import Link from "next/link";
import type { Address } from "viem";
import { quvaVaultAbi } from "shared";
import { Card, ErrorText, NeedVault, PageHeader, TxHash } from "@/components/ui/bits";
import { Counters } from "@/components/Counters";
import { lightOf, StatusLight } from "@/components/StatusLight";
import { addressLink } from "@/lib/chain";
import { useIdentities, useLiveUpdates, usePendingApprovals, useTasks, useVaultRow, type TaskRow } from "@/lib/indexer";
import { fmt } from "@/lib/money";
import { sellerLabel, useViewRows, type ViewRow } from "@/lib/rows";
import { STATUS_STYLE, type Status } from "@/lib/status";
import { useDemo } from "@/lib/demo";
import { useTx } from "@/lib/tx";
import { useTaskOnchain } from "@/lib/vault";

export function LiveClient({ tests }: { tests: string }) {
  return <NeedVault>{(vault) => <Live vault={vault} tests={tests} />}</NeedVault>;
}

function Live({ vault, tests }: { vault: Address; tests: string }) {
  useLiveUpdates(vault);
  const vaultRow = useVaultRow(vault);
  const tasks = useTasks(vault);
  const approvals = usePendingApprovals(vault);
  const { rows, error } = useViewRows(vault);
  const identities = useIdentities(vault);
  const tx = useTx();
  const demo = useDemo();
  const call = (functionName: string, args: readonly unknown[] = []) =>
    tx.send([{ address: vault, abi: quvaVaultAbi, functionName, args }]);

  const active = (tasks.data ?? []).filter((t) => !t.closed);
  const waiting = (approvals.data ?? []).length > 0;
  const frozen = !!vaultRow.data?.frozen;
  const cutOff = active.some((t) => t.paused);
  const light = lightOf(frozen, waiting || cutOff);
  const lightLabel = frozen
    ? "Vault frozen: no payment can go out"
    : waiting
      ? "Waiting for your approval"
      : cutOff
        ? "Running, with a task paused"
        : "Active: payments within your rules go through";
  const agent = identities.data?.[0];
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const today = rows.filter((r) => Number(r.timestamp) * 1000 >= startOfDay.getTime());
  const totals = (["Paid", "Waiting", "Blocked", "Returned"] as Status[]).map((s) => {
    const list = today.filter((r) => r.view === s);
    return { s, count: list.length, amount: list.reduce((a, r) => a + BigInt(r.amount), 0n) };
  });

  return (
    <>
      <PageHeader title="Live view" sub="Every payment your agents try, decided by your vault as it happens.">
        <StatusLight light={light} label={lightLabel} big />
        <button
          type="button"
          onClick={() => call("freeze")}
          disabled={tx.pending || vaultRow.data?.frozen}
          className="cursor-pointer rounded-[10px] border-0 bg-red px-[18px] py-[11px] text-sm font-semibold text-white disabled:opacity-50"
        >
          {vaultRow.data?.frozen ? "Frozen" : "Freeze agent"}
        </button>
      </PageHeader>
      {agent && (
        <span className="text-[13px] text-sub">
          Agent identity: ERC-8004 agent #{agent.id}
          {addressLink(agent.owner) ? (
            <> · <a href={addressLink(agent.owner)} target="_blank" rel="noreferrer">{agent.owner}</a></>
          ) : (
            <> · <span className="font-mono">{agent.owner}</span></>
          )}
          {" · registered in "}<TxHash hash={agent.txHash} />
        </span>
      )}
      {!demo && <Counters tests={tests} />}
      <ErrorText error={tx.error ?? (error ? String(error) : null)} />

      {vaultRow.data?.frozen && (
        <Banner
          tone="red"
          title={vaultRow.data.autoFrozenTx ? "The breaker froze your vault" : "Your vault is frozen"}
          text={vaultRow.data.autoFrozenTx ? "Blocked attempts kept coming after a task was auto-paused, so the vault stopped every payment. No payment can be authorized until you unfreeze it." : "No payment can be authorized until you unfreeze it."}
          tx={vaultRow.data.autoFrozenTx}
        >
          <BannerButton onClick={() => call("unfreeze")} disabled={tx.pending}>Unfreeze</BannerButton>
        </Banner>
      )}
      {(approvals.data ?? []).map((a) => (
        <Banner key={a.id} tone="amber" title={`Waiting for you: ${fmt(a.amount)} to ${sellerLabel(a)}`} text={a.reasons.join(" · ")}>
          {demo ? (
            <button type="button" onClick={() => void tx.send([])} className="cursor-pointer rounded-[10px] border border-[#FCD34D] bg-white px-3.5 py-[9px] text-[13px] font-semibold text-amber">
              Open approval
            </button>
          ) : (
            <Link href={`/approve/${a.id}`} className="rounded-[10px] border border-[#FCD34D] bg-white px-3.5 py-[9px] text-[13px] font-semibold text-amber">
              Open approval
            </Link>
          )}
        </Banner>
      ))}
      {active.filter((t) => t.autoPaused).map((t) => (
        <Banner key={t.id} tone="red" title={`Breaker cut the agent off: ${t.name}`} text="3 blocked attempts in a row from different sellers, so the vault paused this task onchain with no human step. Check the ledger, then resume." tx={t.autoPausedTx}>
          <BannerButton onClick={() => call("unpauseTask", [BigInt(t.taskId)])} disabled={tx.pending}>Unpause task</BannerButton>
        </Banner>
      ))}
      {active.flatMap((t) =>
        t.sellers.filter((s) => s.autoBlocked && !s.allowed).map((s) => (
          <Banner key={`${t.id}-${s.seller}`} tone="red" title={`Breaker blocked ${sellerLabel(s)} for ${t.name}`} text="This seller caused 3 blocked attempts in a row. The task keeps running without it." tx={s.autoBlockedTx}>
            <BannerButton onClick={() => call("reallowTaskSeller", [BigInt(t.taskId), s.seller])} disabled={tx.pending}>Re-allow seller</BannerButton>
          </Banner>
        )),
      )}

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(180px,100%),1fr))] gap-3.5">
        {totals.map(({ s, count, amount }) => (
          <div key={s} className="flex flex-col gap-1.5 rounded-[14px] border border-line bg-white px-5 py-4">
            <span className="text-[11px] uppercase tracking-[0.18em] text-sub">{s} today</span>
            <span className="text-[28px] font-bold" style={{ color: STATUS_STYLE[s].fg }}>{count}</span>
            <span className="text-xs text-sub">{fmt(amount)}</span>
          </div>
        ))}
      </div>

      {/* On wide screens the decisions column ends level with the task budgets, and its list scrolls. */}
      <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,9fr)_minmax(0,10fr)]">
        <section className="flex min-w-0 flex-col gap-3">
          <h2 className="m-0 text-[17px] font-bold">Task budgets</h2>
          {active.length === 0 && (
            <Card>
              <span className="text-sm text-sub">No open tasks.</span>
              <Link href="/app/new-task" className="text-sm font-semibold">Create a task</Link>
            </Card>
          )}
          {active.map((t) => <TaskBudget key={t.id} vault={vault} task={t} />)}
        </section>
        <section className="relative min-w-0 lg:min-h-[240px]">
          <div className="flex flex-col gap-3 lg:absolute lg:inset-0">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="m-0 text-[17px] font-bold">Wallet decisions</h2>
              <Link href="/app/ledger" className="text-sm font-semibold">Open the full ledger</Link>
            </div>
            {rows.length === 0 && <span className="text-sm text-sub">No payment attempts yet.</span>}
            <div className="-mx-1 -mt-1 flex flex-col gap-3 px-1 pt-1 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
              {rows.slice(0, 8).map((r) => <Decision key={r.id} row={r} />)}
            </div>
          </div>
        </section>
      </div>
    </>
  );
}

function TaskBudget({ vault, task }: { vault: Address; task: TaskRow }) {
  const onchain = useTaskOnchain(vault, BigInt(task.taskId));
  const [, budget = 0n, spent = 0n, reserved = 0n, expiry = 0n] = onchain.data ?? [];
  const remaining = budget - spent - reserved;
  const pct = (v: bigint) => (budget > 0n ? Number((v * 10_000n) / budget) / 100 : 0);
  const left = Number(expiry) - Math.floor(Date.now() / 1000);
  const timeLeft = left <= 0 ? "ended" : `${Math.floor(left / 3600)}h ${Math.floor((left % 3600) / 60)}m left`;
  const approvals = usePendingApprovals(vault);
  const waiting = (approvals.data ?? []).some((a) => a.taskId === task.taskId);
  const light = lightOf(task.paused || task.closed || left <= 0, waiting);
  return (
    <Card className="gap-2">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="flex items-center gap-2 font-semibold">
          {task.name}
          <StatusLight light={light} label={task.autoPaused ? "cut off" : task.paused ? "paused" : left <= 0 ? "ended" : waiting ? "waiting" : "active"} />
        </span>
        <span className="flex items-center gap-3 text-sub">
          {task.paused ? "paused" : timeLeft}
          <Link href={`/app/receipt/${task.taskId}?vault=${vault}`} className="text-[13px] font-semibold">Receipt</Link>
        </span>
      </div>
      <div className="flex justify-between text-sm">
        <span>{fmt(spent + reserved)} of {fmt(budget)} used</span>
        <span className="text-sub">{fmt(remaining > 0n ? remaining : 0n)} left</span>
      </div>
      <div className="flex h-2.5 overflow-hidden rounded-full bg-teal-wash" aria-label="Budget used">
        <div className="h-full bg-teal" style={{ width: `${pct(spent)}%` }} title={`Spent ${fmt(spent)}`} />
        <div className="h-full bg-teal-light" style={{ width: `${pct(reserved)}%` }} title={`Reserved ${fmt(reserved)}`} />
      </div>
      <div className="flex gap-4 text-xs text-sub">
        <span><b className="text-teal">■</b> spent {fmt(spent)}</span>
        <span><b className="text-teal-light">■</b> reserved {fmt(reserved)}</span>
        <span>approval above {fmt(task.approvalThreshold)}</span>
      </div>
    </Card>
  );
}

function Decision({ row }: { row: ViewRow }) {
  const s = STATUS_STYLE[row.view];
  return (
    <div className="flex items-center gap-3.5 rounded-xl border bg-white px-4 py-3.5" style={{ borderColor: s.border }}>
      <span className="min-w-[82px] flex-none rounded-md px-2 py-[5px] text-center text-xs font-semibold" style={{ background: s.bg, color: s.fg }}>
        {row.view}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-semibold">{sellerLabel(row)}</span>
        <span className="text-[13px] text-sub">{row.why}</span>
      </div>
      <span className="text-base font-semibold tabular-nums">{fmt(row.amount)}</span>
    </div>
  );
}

function Banner({ tone, title, text, tx, children }: { tone: "amber" | "red"; title: string; text: string; tx?: string | null; children: React.ReactNode }) {
  const c = tone === "amber" ? { bg: "#FEF3C7", border: "#FCD34D", fg: "#92400E" } : { bg: "#FEE2E2", border: "#FCA5A5", fg: "#991B1B" };
  return (
    <div className="flex flex-wrap items-center gap-3.5 rounded-[14px] border px-[18px] py-3.5" style={{ background: c.bg, borderColor: c.border }}>
      <div className="flex flex-[1_1_360px] flex-col gap-0.5">
        <span className="text-sm font-semibold" style={{ color: c.fg }}>{title}</span>
        <span className="text-[13px]" style={{ color: c.fg }}>{text}</span>
        {tx && <span className="text-[13px]" style={{ color: c.fg }}>Trigger transaction: <TxHash hash={tx} /></span>}
      </div>
      {children}
    </div>
  );
}

function BannerButton(props: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...props} className="cursor-pointer rounded-[10px] border border-current bg-white px-3.5 py-[9px] text-[13px] font-semibold text-red disabled:opacity-50" />;
}

