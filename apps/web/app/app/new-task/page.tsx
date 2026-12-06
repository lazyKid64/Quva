"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getAddress, isAddress, keccak256, toBytes, type Address } from "viem";
import { quvaVaultAbi } from "shared";
import { ErrorText, NeedVault, PageHeader, Primary } from "@/components/ui/bits";
import { useVaultRow } from "@/lib/indexer";
import { fmt, fmtNum, toUnits } from "@/lib/money";
import { useTx } from "@/lib/tx";
import { useVaultConfig } from "@/lib/vault";

interface SellerDraft {
  origin: string;
  payTo: string;
  price: string;
  probing: boolean;
  note: string | null;
}

const TEMPLATE = { name: "Trip research", budget: "5.00", hours: "2", threshold: "2.00", perMinute: "10", tolerance: "10" };
const blank = { name: "", budget: "", hours: "", threshold: "", perMinute: "", tolerance: "10" };
const field = "w-full rounded-[10px] border border-line-2 bg-white px-3 py-2.5 text-sm";

export default function NewTaskPage() {
  return <NeedVault>{(vault) => <NewTask vault={vault} />}</NeedVault>;
}

function NewTask({ vault }: { vault: Address }) {
  const router = useRouter();
  const tx = useTx();
  const cfg = useVaultConfig(vault);
  const vaultRow = useVaultRow(vault);
  const [f, setF] = useState(blank);
  const [agentId, setAgentId] = useState("1");
  const [sellers, setSellers] = useState<SellerDraft[]>([]);
  const [url, setUrl] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const [dailyCap, defThreshold, defPerMinute] = cfg.data ?? [];
  const agents = Object.entries(vaultRow.data?.agents ?? {});
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  async function addSeller() {
    const draft: SellerDraft = { origin: "", payTo: "", price: "", probing: true, note: null };
    const index = sellers.length;
    setSellers([...sellers, draft]);
    setUrl("");
    const res = await fetch(`/api/probe?url=${encodeURIComponent(url)}`);
    const body = await res.json();
    setSellers((list) =>
      list.map((s, i) =>
        i !== index
          ? s
          : res.ok
            ? { origin: body.origin, payTo: getAddress(body.payTo), price: fmtNum(body.amount).replace(/,/g, ""), probing: false, note: body.description }
            : { ...s, origin: safeOrigin(url), probing: false, note: body.error ?? "Probe failed. Fill in the address and price." },
      ),
    );
  }

  function editSeller(i: number, patch: Partial<SellerDraft>) {
    setSellers((list) => list.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  }

  async function submit() {
    setProblem(null);
    try {
      if (!f.name.trim()) throw new Error("Give the task a name.");
      const budget = toUnits(f.budget);
      const threshold = toUnits(f.threshold);
      if (!/^\d+$/.test(f.perMinute) || Number(f.perMinute) < 1) throw new Error("Payments per minute must be a whole number.");
      const perMinute = BigInt(f.perMinute);
      if (!/^\d+(\.\d+)?$/.test(f.hours) || Number(f.hours) <= 0) throw new Error("Expiry must be a number of hours.");
      const tolBps = Math.round(Number(f.tolerance) * 100);
      if (!Number.isFinite(tolBps) || tolBps < 0 || tolBps > 10_000) throw new Error("Tolerance must be between 0 and 100%.");
      if (dailyCap !== undefined && budget > dailyCap) throw new Error(`Budget is above your daily cap (${fmt(dailyCap)}).`);
      if (defThreshold !== undefined && threshold > defThreshold)
        throw new Error(`Approval amount is above your default (${fmt(defThreshold)}). Tasks can only be stricter.`);
      if (defPerMinute !== undefined && perMinute > defPerMinute)
        throw new Error(`Payments per minute is above your default (${defPerMinute}).`);
      if (sellers.length === 0) throw new Error("Add at least one seller.");
      for (const s of sellers) {
        if (!isAddress(s.payTo)) throw new Error(`Seller ${s.origin || "?"} needs a 0x address.`);
        if (!s.origin) throw new Error("Every seller needs an origin.");
      }
      const expiry = BigInt(Math.floor(Date.now() / 1000 + Number(f.hours) * 3600));
      const params = {
        name: f.name.trim(),
        agentId: BigInt(agentId),
        budget,
        expiry,
        approvalThreshold: threshold,
        maxPerMinute: perMinute,
        sellers: sellers.map((s) => getAddress(s.payTo)),
        originHashes: sellers.map((s) => keccak256(toBytes(s.origin))),
        origins: sellers.map((s) => s.origin),
        maxPrices: sellers.map((s) => toUnits(s.price)),
        tolBps: sellers.map(() => tolBps),
      };
      if (await tx.send([{ address: vault, abi: quvaVaultAbi, functionName: "createTask", args: [params] }])) {
        router.push("/app/live");
      }
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  }

  const maxLoss = (() => {
    try {
      return fmt(toUnits(f.budget || "0"));
    } catch {
      return fmt(0n);
    }
  })();

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="New task" sub="Give your agent a budget for one job. When the job ends, the rest is locked again.">
        <button type="button" onClick={() => setF(TEMPLATE)} className="cursor-pointer rounded-full border border-line-2 bg-white px-3.5 py-2 text-[13px] font-semibold text-teal">
          Template: Trip research
        </button>
      </PageHeader>
      <section className="flex min-w-0 flex-col gap-6 rounded-2xl border border-line bg-white p-8">
        {/* The task in one sentence, filled in as the fields below change. */}
        <p className="m-0 rounded-xl bg-teal-wash px-4 py-3 text-[15px] leading-relaxed text-teal-dark">
          Let my agent spend up to <Fill value={f.budget && `${f.budget} tUSD8`} /> on <Fill value={f.name} />, ask me above{" "}
          <Fill value={f.threshold && `${f.threshold} tUSD8`} />, for <Fill value={f.hours && `${f.hours} hours`} />, at most{" "}
          <Fill value={f.perMinute && `${f.perMinute} payments a minute`} />.
        </p>

        <Step n={1} title="Job and agent">
          <div className="grid gap-3 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Field label="Task name">
              <input aria-label="Task name" className={field} value={f.name} onChange={set("name")} placeholder="Trip research" />
            </Field>
            <Field label="Agent">
              <select aria-label="Agent" value={agentId} onChange={(e) => setAgentId(e.target.value)} className={field}>
                {agents.map(([id, key]) => (
                  <option key={id} value={id}>Agent {id} · {key.slice(0, 6)}…{key.slice(-4)}</option>
                ))}
              </select>
            </Field>
          </div>
        </Step>

        <Step n={2} title="Limits">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Field label="Budget" suffix="tUSD8">
              <input aria-label="Budget" className={field} value={f.budget} onChange={set("budget")} placeholder="5.00" />
            </Field>
            <Field label="Ask me above" suffix="tUSD8">
              <input aria-label="Approval threshold" className={field} value={f.threshold} onChange={set("threshold")} placeholder="2.00" />
            </Field>
            <Field label="Runs for" suffix="hours">
              <input aria-label="Expires in hours" className={field} value={f.hours} onChange={set("hours")} placeholder="2" />
            </Field>
            <Field label="At most" suffix="a minute">
              <input aria-label="Payments per minute" className={field} value={f.perMinute} onChange={set("perMinute")} placeholder="10" />
            </Field>
          </div>
        </Step>

        <Step n={3} title="Sellers it may pay">
          <div className="flex flex-wrap gap-2">
            <input
              aria-label="Seller URL"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://seller.example/api/paid-route"
              className={`${field} min-w-0 flex-1`}
            />
            <button type="button" onClick={addSeller} disabled={!url} className="cursor-pointer rounded-full border border-line-2 bg-white px-3.5 py-2.5 text-sm font-medium text-ink-2 disabled:opacity-50">
              + Add seller
            </button>
          </div>
          {sellers.length > 0 && (
            <div className="flex flex-col gap-2.5">
              <span className="text-sm font-semibold">
                Expected price per call <span className="font-normal text-sub">(price guard, tolerance </span>
                <input aria-label="Tolerance percent" value={f.tolerance} onChange={set("tolerance")} className="w-12 rounded-md border border-line-2 px-1.5 text-center text-sm" />
                <span className="font-normal text-sub">%)</span>
              </span>
              {sellers.map((s, i) => (
                <div key={i} className="flex flex-wrap items-center gap-3 text-sm">
                  <span className="w-[200px] truncate font-semibold" title={s.origin}>{s.probing ? "Probing…" : s.origin || "?"}</span>
                  <input aria-label="Seller address" value={s.payTo} onChange={(e) => editSeller(i, { payTo: e.target.value.trim() })} placeholder="0x seller address" className="w-[200px] rounded-lg border border-line-2 px-2.5 py-2" />
                  <input aria-label="Expected price" value={s.price} onChange={(e) => editSeller(i, { price: e.target.value })} className="w-[90px] rounded-lg border border-line-2 px-2.5 py-2" />
                  <span>tUSD8</span>
                  <span className="text-xs text-sub">blocked above {priceCap(s.price, f.tolerance)}</span>
                  <button type="button" onClick={() => setSellers(sellers.filter((_, j) => j !== i))} className="cursor-pointer text-xs text-red">Remove</button>
                  {s.note && <span className="basis-full text-xs text-sub">{s.note}</span>}
                </div>
              ))}
            </div>
          )}
        </Step>

        <div className="flex flex-wrap gap-3 border-t border-line pt-6">
          <Primary onClick={submit} disabled={tx.pending} className="rounded-xl px-[22px] py-3.5 text-[15px]">
            {tx.pending ? "Confirming…" : "Confirm in MetaMask"}
          </Primary>
          <Link href="/app/live" className="rounded-xl border border-line-2 px-[18px] py-3.5 text-[15px] font-semibold text-ink">Cancel</Link>
        </div>
        <ErrorText error={problem ?? tx.error} />
      </section>

      <section className="grid min-w-0 gap-3.5 lg:grid-cols-2">
        <div className="flex flex-col gap-2 rounded-2xl bg-ink p-6 text-bg">
          <span className="text-[13px] text-[#B8C4D4]">Most you can lose if the agent is hacked</span>
          <span className="text-[40px] font-bold">{maxLoss}</span>
          <span className="text-[13px] leading-normal text-[#B8C4D4]">
            And only to the {sellers.length} seller{sellers.length === 1 ? "" : "s"} you picked.
            {f.threshold && ` Payments above ${f.threshold} tUSD8 still need your approval.`}
          </span>
        </div>
        <div className="flex flex-col gap-2.5 rounded-2xl border border-line bg-white p-5 text-sm">
          <span className="font-semibold">Your hard limits still apply</span>
          <div className="flex justify-between text-ink-2"><span>Daily maximum</span><span>{dailyCap !== undefined ? fmt(dailyCap) : "…"}</span></div>
          <div className="flex justify-between text-ink-2"><span>Default approval</span><span>{defThreshold !== undefined ? fmt(defThreshold) : "…"}</span></div>
          <div className="flex justify-between text-ink-2"><span>Blocked sellers</span><span>{vaultRow.data?.blockedSellers.length ?? "…"}</span></div>
          <Link href="/app/rules" className="font-semibold">Edit rules</Link>
        </div>
      </section>
    </div>
  );
}

/** One numbered step of the form, ruled off from the one above. */
function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 border-t border-line pt-5">
      <span className="flex items-center gap-2.5 text-[15px] font-semibold">
        <span className="flex size-6 items-center justify-center rounded-full bg-teal text-xs font-bold text-white">{n}</span>
        {title}
      </span>
      {children}
    </div>
  );
}

/** A labelled input, with an optional unit before or after the value. */
function Field({ label, prefix, suffix, children }: { label: string; prefix?: string; suffix?: string; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-xs text-sub">
      {label}
      <span className={`relative flex items-center text-ink ${prefix ? "[&>input]:pl-7" : ""} ${suffix ? "[&>input]:pr-20" : ""}`}>
        {prefix && <span className="pointer-events-none absolute left-3 z-10 text-sm text-sub">{prefix}</span>}
        {children}
        {suffix && <span className="pointer-events-none absolute right-3 z-10 text-sm text-sub">{suffix}</span>}
      </span>
    </label>
  );
}

/** A value in the summary sentence, or a blank while it is empty. */
function Fill({ value }: { value: string }) {
  return value ? <strong className="font-semibold">{value}</strong> : <span className="text-sub">___</span>;
}

function safeOrigin(raw: string) {
  try {
    return new URL(raw).origin;
  } catch {
    return "";
  }
}

function priceCap(price: string, tolerance: string) {
  try {
    const units = toUnits(price);
    return fmt((units * BigInt(10_000 + Math.round(Number(tolerance) * 100))) / 10_000n);
  } catch {
    return "?";
  }
}
