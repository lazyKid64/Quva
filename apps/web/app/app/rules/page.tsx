"use client";
import { useEffect, useState } from "react";
import { isAddress, zeroAddress, type Address } from "viem";
import { ChangeKey, quvaVaultAbi } from "shared";
import { Card, ErrorText, NeedVault, PageHeader, Primary, Secondary } from "@/components/ui/bits";
import { short } from "@/lib/chain";
import { usePendingChanges, useTasks, useVaultRow, type ChangeRow } from "@/lib/indexer";
import { fmt, toUnits } from "@/lib/money";
import { sellerLabel } from "@/lib/rows";
import { useTx } from "@/lib/tx";
import { useTotalReserved, useVaultBalance, useVaultConfig } from "@/lib/vault";

export default function RulesPage() {
  return <NeedVault>{(vault) => <Rules vault={vault} />}</NeedVault>;
}

const input = "rounded-lg border border-line-2 bg-white px-2.5 py-1.5 text-sm";

function useNow() {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function Rules({ vault }: { vault: Address }) {
  const tx = useTx();
  const cfg = useVaultConfig(vault);
  const vaultRow = useVaultRow(vault);
  const changes = usePendingChanges(vault);
  const tasks = useTasks(vault);
  const balance = useVaultBalance(vault);
  const reserved = useTotalReserved(vault);
  const now = useNow();
  const [problem, setProblem] = useState<string | null>(null);
  const call = (functionName: string, args: readonly unknown[] = []) =>
    tx.send([{ address: vault, abi: quvaVaultAbi, functionName, args }]);

  const [dailyCap, defThreshold, defPerMinute, breakerBlocks, breakerWindow] = cfg.data ?? [];

  /** Lower is instant; higher becomes a 10-minute pending change. */
  async function setLimit(kind: "cap" | "threshold" | "perMinute", raw: string) {
    setProblem(null);
    try {
      const value = kind === "perMinute" ? BigInt(raw) : toUnits(raw);
      const current = kind === "cap" ? dailyCap : kind === "threshold" ? defThreshold : defPerMinute;
      if (current === undefined) return;
      if (value === current) return;
      if (value < current) {
        const fn = kind === "cap" ? "setDailyCapLower" : kind === "threshold" ? "setDefaultThresholdLower" : "setDefaultMaxPerMinuteLower";
        await call(fn, [value]);
      } else {
        const key = kind === "cap" ? ChangeKey.DAILY_CAP : kind === "threshold" ? ChangeKey.DEFAULT_THRESHOLD : ChangeKey.DEFAULT_MAX_PER_MINUTE;
        await call("proposeChange", [key, value]);
      }
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  }

  const active = (tasks.data ?? []).filter((t) => !t.closed);
  const autoEvents = active.flatMap((t) => [
    ...(t.autoPaused ? [`${t.name}: paused after 3 blocked attempts`] : []),
    ...t.sellers.filter((s) => s.autoBlocked && !s.allowed).map((s) => `${t.name}: ${sellerLabel(s)} blocked for this task`),
  ]);
  const free = balance.data !== undefined && reserved.data !== undefined ? balance.data - reserved.data : undefined;

  return (
    <>
      <PageHeader title="Rules" sub="Your hard limits. Only your wallet can change them, and loosening one waits 10 minutes." />
      <ErrorText error={problem ?? tx.error} />

      {(changes.data ?? []).map((c) => (
        <PendingChange key={c.id} change={c} now={now} busy={tx.pending}
          onCancel={() => call("cancelChange", [BigInt(c.changeId)])}
          onExecute={() => call("executeChange", [BigInt(c.changeId)])} />
      ))}

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(460px,100%),1fr))] items-start gap-5">
        <Card>
          <h2 className="m-0 text-[17px] font-bold">Hard limits</h2>
          <LimitRow name="Daily cap" note="Across all tasks, per day" value={dailyCap !== undefined ? fmt(dailyCap) : "…"} unit="$" onSave={(v) => setLimit("cap", v)} busy={tx.pending} />
          <LimitRow name="Default approval threshold" note="Tasks can set it lower, never higher" value={defThreshold !== undefined ? fmt(defThreshold) : "…"} unit="$" onSave={(v) => setLimit("threshold", v)} busy={tx.pending} />
          <LimitRow name="Speed limit" note="Payments per minute, per task; more asks you" value={defPerMinute !== undefined ? `${defPerMinute} / min` : "…"} unit="/min" onSave={(v) => setLimit("perMinute", v)} busy={tx.pending} />
          <span className="rounded-lg bg-[#D1FAE5] px-2.5 py-2 text-xs text-[#065F46]">Tightening applies instantly. Loosening waits 10 minutes.</span>
        </Card>

        <Blocklist blocked={vaultRow.data?.blockedSellers ?? []} busy={tx.pending}
          onBlock={(a) => call("blockSeller", [a])}
          onUnblock={(a) => call("proposeChange", [ChangeKey.UNBLOCK_SELLER, BigInt(a)])} />

        <DeliveryOperators operators={vaultRow.data?.captureOperators ?? {}} busy={tx.pending}
          onSet={(seller, operator) => call("setCaptureOperator", [seller, operator])} />

        <Card>
          <div className="flex items-center justify-between gap-2">
            <h2 className="m-0 text-[17px] font-bold">Price guard</h2>
            <span className="rounded-md bg-[#D1FAE5] px-2 py-1 text-[11px] font-semibold text-[#065F46]">On</span>
          </div>
          <span className="text-[13px] text-ink-2">A cap is not a price. Payments above a seller&apos;s expected price are blocked, even under your limits.</span>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[380px] border-collapse text-[13px]">
              <thead><tr className="text-left text-xs text-sub"><th className="py-2 font-semibold">Seller</th><th className="py-2 font-semibold">Task</th><th className="py-2 font-semibold">Expected</th><th className="py-2 font-semibold">Tolerance</th><th className="py-2 font-semibold">State</th></tr></thead>
              <tbody>
                {active.flatMap((t) => t.sellers.map((s) => (
                  <tr key={`${t.id}-${s.seller}`} className="border-t border-line-3">
                    <td className="py-2.5 font-semibold">{sellerLabel(s)}</td>
                    <td className="py-2.5">{t.name}</td>
                    <td className="py-2.5">{fmt(s.maxPrice)}</td>
                    <td className="py-2.5">+{s.tolBps / 100}%</td>
                    <td className="py-2.5">{s.allowed ? "allowed" : s.autoBlocked ? "auto-blocked" : "removed"}</td>
                  </tr>
                )))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card>
          <div className="flex items-center justify-between gap-2">
            <h2 className="m-0 text-[17px] font-bold">Auto-pause</h2>
            <span className="rounded-md bg-[#D1FAE5] px-2 py-1 text-[11px] font-semibold text-[#065F46]">Armed</span>
          </div>
          <span className="text-[15px] leading-loose">
            Pause a task after <b className="text-teal">{breakerBlocks?.toString() ?? "…"}</b> blocked attempts in{" "}
            <b className="text-teal">{breakerWindow !== undefined ? Number(breakerWindow) / 60 : "…"}</b> minutes.
          </span>
          <span className="text-xs text-sub">
            One seller causing all 3 blocks is blocked for that task instead. Blocks across 2+ tasks pause the whole vault.
          </span>
          <div className="flex flex-col gap-1 border-t border-line-3 pt-2.5 text-[13px]">
            <span className="text-sub">Recent auto-pauses</span>
            {autoEvents.length === 0 ? <span>None right now.</span> : autoEvents.map((e) => <span key={e}>{e}</span>)}
          </div>
        </Card>

        <Agents agents={vaultRow.data?.agents ?? {}} busy={tx.pending}
          onRotate={(id, key) => call("rotateAgent", [BigInt(id), key])}
          onAdd={(key) => call("proposeChange", [ChangeKey.ADD_AGENT, BigInt(key)])} />

        <Withdraw free={free} busy={tx.pending}
          onWithdraw={(amount) => call("withdraw", [amount])}
          onWithdrawAll={() => call("withdrawAll")} />
      </div>
    </>
  );
}

function LimitRow({ name, note, value, unit, onSave, busy }: { name: string; note: string; value: string; unit: string; onSave: (v: string) => void; busy: boolean }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  return (
    <div className="flex items-center justify-between gap-3 border-t border-line-3 pt-3">
      <div className="flex flex-col gap-0.5"><span className="text-sm font-semibold">{name}</span><span className="text-xs text-sub">{note}</span></div>
      {editing ? (
        <div className="flex items-center gap-2">
          <input aria-label={name} className={`${input} w-24`} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={unit} />
          <button type="button" disabled={busy} className="cursor-pointer text-xs font-semibold text-teal" onClick={() => { onSave(draft); setEditing(false); }}>Save</button>
          <button type="button" className="cursor-pointer text-xs text-sub" onClick={() => setEditing(false)}>Cancel</button>
        </div>
      ) : (
        <div className="flex items-center gap-2.5">
          <span className="text-[15px] font-bold">{value}</span>
          <button type="button" onClick={() => setEditing(true)} className="cursor-pointer rounded-lg border border-line-2 bg-white px-2.5 py-1.5 text-xs font-semibold text-teal">Edit</button>
        </div>
      )}
    </div>
  );
}

function PendingChange({ change, now, busy, onCancel, onExecute }: { change: ChangeRow; now: number; busy: boolean; onCancel: () => void; onExecute: () => void }) {
  const left = Number(change.executeAfter) - now;
  const due = left <= 0;
  const value =
    change.key === "DAILY_CAP" || change.key === "DEFAULT_THRESHOLD" ? fmt(change.value)
      : change.key === "UNBLOCK_SELLER" || change.key === "ADD_AGENT" ? short(`0x${BigInt(change.value).toString(16).padStart(40, "0")}`)
        : change.value;
  const label: Record<string, string> = {
    DAILY_CAP: "daily cap", DEFAULT_THRESHOLD: "default approval threshold", DEFAULT_MAX_PER_MINUTE: "speed limit",
    UNBLOCK_SELLER: "unblock seller", ADD_AGENT: "add agent",
  };
  const at = new Date(Number(change.executeAfter) * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <div className="flex flex-wrap items-center gap-3.5 rounded-[14px] border border-[#FCD34D] bg-amber-bg px-[18px] py-3.5">
      <div className="flex flex-[1_1_360px] flex-col gap-0.5">
        <span className="text-sm font-semibold text-[#633806]">Pending change: {label[change.key] ?? change.key} → {value}</span>
        <span className="text-[13px] text-amber">
          Loosening waits 10 minutes. {due ? "Due now." : `Applies at ${at} · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left.`}
        </span>
      </div>
      {due && <Primary onClick={onExecute} disabled={busy}>Execute</Primary>}
      <button type="button" onClick={onCancel} disabled={busy} className="cursor-pointer rounded-[10px] border border-[#FCD34D] bg-white px-3.5 py-[9px] text-[13px] font-semibold text-amber">Cancel change</button>
    </div>
  );
}

function Blocklist({ blocked, busy, onBlock, onUnblock }: { blocked: Address[]; busy: boolean; onBlock: (a: Address) => void; onUnblock: (a: Address) => void }) {
  const [addr, setAddr] = useState("");
  return (
    <Card>
      <h2 className="m-0 text-[17px] font-bold">Blocklist</h2>
      <span className="text-[13px] text-ink-2">Never pay these sellers, in any task. Blocking is instant; unblocking waits 10 minutes.</span>
      {blocked.length === 0 && <span className="text-[13px] text-sub">No blocked sellers.</span>}
      {blocked.map((a) => (
        <div key={a} className="flex items-center justify-between gap-2 border-t border-line-3 pt-2 text-[13px]">
          <span>{short(a)}</span>
          <button type="button" disabled={busy} onClick={() => onUnblock(a)} className="cursor-pointer text-xs font-semibold text-teal">Unblock</button>
        </div>
      ))}
      <div className="flex gap-2">
        <input aria-label="Seller address to block" className={`${input} flex-1`} value={addr} onChange={(e) => setAddr(e.target.value.trim())} placeholder="0x seller address" />
        <Secondary disabled={busy || !isAddress(addr)} onClick={() => onBlock(addr as Address)}>Block</Secondary>
      </div>
    </Card>
  );
}

function DeliveryOperators({ operators, busy, onSet }: { operators: Record<string, Address>; busy: boolean; onSet: (seller: Address, operator: Address) => void }) {
  const [seller, setSeller] = useState("");
  const [operator, setOperator] = useState("");
  return (
    <Card>
      <h2 className="m-0 text-[17px] font-bold">Pay on delivery</h2>
      <span className="text-[13px] text-ink-2">
        The operator holds a payment in escrow until the seller delivers. Set the one you trust for each seller; any other
        is blocked. It can only pay that seller or return the money to you.
      </span>
      {Object.keys(operators).length === 0 && <span className="text-[13px] text-sub">No operators set.</span>}
      {Object.entries(operators).map(([s, op]) => (
        <div key={s} className="flex items-center justify-between gap-2 border-t border-line-3 pt-2 text-[13px]">
          <span>{short(s as Address)} → {short(op)}</span>
          <button type="button" disabled={busy} onClick={() => onSet(s as Address, zeroAddress)} className="cursor-pointer text-xs font-semibold text-teal">Remove</button>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <input aria-label="Seller address" className={`${input} flex-1`} value={seller} onChange={(e) => setSeller(e.target.value.trim())} placeholder="0x seller address" />
        <input aria-label="Operator address" className={`${input} flex-1`} value={operator} onChange={(e) => setOperator(e.target.value.trim())} placeholder="0x operator address" />
        <Secondary disabled={busy || !isAddress(seller) || !isAddress(operator)} onClick={() => onSet(seller as Address, operator as Address)}>Set</Secondary>
      </div>
    </Card>
  );
}

function Agents({ agents, busy, onRotate, onAdd }: { agents: Record<string, Address>; busy: boolean; onRotate: (id: string, key: Address) => void; onAdd: (key: Address) => void }) {
  const [rotating, setRotating] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [newAgent, setNewAgent] = useState("");
  return (
    <Card>
      <h2 className="m-0 text-[17px] font-bold">Agents</h2>
      <span className="text-[13px] text-ink-2">Public addresses only. Rotating keeps the agent&apos;s tasks and limits. Adding an agent waits 10 minutes.</span>
      {Object.entries(agents).map(([id, addr]) => (
        <div key={id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line-3 pt-2 text-[13px]">
          <span>Agent {id} · {short(addr)}</span>
          {rotating === id ? (
            <span className="flex gap-2">
              <input aria-label="New agent address" className={`${input} w-44`} value={key} onChange={(e) => setKey(e.target.value.trim())} placeholder="0x new address" />
              <button type="button" disabled={busy || !isAddress(key)} onClick={() => { onRotate(id, key as Address); setRotating(null); }} className="cursor-pointer text-xs font-semibold text-teal">Save</button>
            </span>
          ) : (
            <button type="button" onClick={() => { setRotating(id); setKey(""); }} className="cursor-pointer rounded-lg border border-line-2 bg-white px-2.5 py-1.5 text-xs font-semibold text-teal">Rotate</button>
          )}
        </div>
      ))}
      <div className="flex gap-2">
        <input aria-label="New agent address" className={`${input} flex-1`} value={newAgent} onChange={(e) => setNewAgent(e.target.value.trim())} placeholder="0x agent address" />
        <Secondary disabled={busy || !isAddress(newAgent)} onClick={() => onAdd(newAgent as Address)}>Add agent</Secondary>
      </div>
    </Card>
  );
}

function Withdraw({ free, busy, onWithdraw, onWithdrawAll }: { free: bigint | undefined; busy: boolean; onWithdraw: (a: bigint) => void; onWithdrawAll: () => void }) {
  const [amount, setAmount] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <section className="flex flex-col gap-3 rounded-[14px] bg-ink p-5 text-teal-wash">
      <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-teal-light">Withdraw</span>
      <span className="text-[15px] font-semibold">Money only goes back to your own wallet.</span>
      <span className="text-[13px] text-[#B8C4D4]">Available (not reserved for open payments): {free !== undefined ? fmt(free) : "…"}</span>
      <div className="flex gap-2">
        <input aria-label="Amount to withdraw" className={`${input} flex-1 text-ink`} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="$ amount" />
        <button type="button" disabled={busy} className="cursor-pointer rounded-[10px] bg-teal px-3.5 py-2 text-[13px] font-semibold text-white"
          onClick={() => { try { setProblem(null); onWithdraw(toUnits(amount)); } catch (e) { setProblem(e instanceof Error ? e.message : String(e)); } }}>
          Withdraw
        </button>
      </div>
      <button type="button" disabled={busy} onClick={onWithdrawAll} className="cursor-pointer self-start rounded-[10px] border border-[#FCA5A5] bg-transparent px-3.5 py-2 text-[13px] font-semibold text-[#FCA5A5]">
        Withdraw all and freeze
      </button>
      <ErrorText error={problem} />
    </section>
  );
}
