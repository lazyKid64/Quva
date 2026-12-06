"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { isAddress, type Address } from "viem";
import { useConnection } from "wagmi";
import { quvaVaultAbi, quvaVaultFactoryAbi, usdcAbi } from "shared";
import { Logo } from "@/components/Logo";
import { Card, ConnectButton, ErrorText, PageHeader, Primary, TxHash } from "@/components/ui/bits";
import { factoryAddress, tokenAddress } from "@/lib/chain";
import { fmt, toUnits } from "@/lib/money";
import { useTx } from "@/lib/tx";
import { useMyVault, useVaultBalance } from "@/lib/vault";

const field = "rounded-[10px] border border-line-2 bg-white px-3 py-[11px] text-sm";

export default function Onboarding() {
  const router = useRouter();
  const { isConnected } = useConnection();
  const { vault, loading } = useMyVault();
  const balance = useVaultBalance(vault);

  useEffect(() => {
    if (vault && balance.data !== undefined && balance.data > 0n) router.replace("/app/live");
  }, [vault, balance.data, router]);

  return (
    <>
      <PageHeader title="Welcome to Quva" sub="Give your AI agent a budget, not your wallet." />
      {!isConnected && (
        <Card className="mx-auto mt-6 w-full max-w-[420px] items-center gap-4 px-8 py-9 text-center">
          <span className="grid size-14 place-items-center rounded-2xl bg-teal-wash">
            <Logo size={32} />
          </span>
          <div className="flex flex-col gap-1.5">
            <h2 className="m-0 text-xl font-bold">Connect your wallet</h2>
            <span className="text-sm leading-relaxed text-sub">
              Your MetaMask wallet owns the vault and signs every rule change.
            </span>
          </div>
          <ConnectButton />
        </Card>
      )}
      {isConnected && loading && <span className="text-sm text-sub">Looking for your vault…</span>}
      {isConnected && !loading && !vault && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
          <CreateVault />
          <WhatIsAVault />
        </div>
      )}
      {vault && balance.data === 0n && <Deposit vault={vault} />}
      {vault && balance.data !== undefined && balance.data > 0n && (
        <span className="text-sm text-sub">Vault funded with {fmt(balance.data)}. Opening the live view…</span>
      )}
    </>
  );
}

function CreateVault() {
  const tx = useTx();
  const [agent, setAgent] = useState("");
  const [cap, setCap] = useState("10.00");
  const [threshold, setThreshold] = useState("2.00");
  const [perMinute, setPerMinute] = useState("10");
  const [problem, setProblem] = useState<string | null>(null);

  async function submit() {
    setProblem(null);
    try {
      if (!isAddress(agent)) throw new Error("The agent address must be a 0x address.");
      if (!/^\d+$/.test(perMinute) || Number(perMinute) < 1) throw new Error("Max payments per minute must be a whole number.");
      const cfg = {
        dailyCap: toUnits(cap),
        defaultApprovalThreshold: toUnits(threshold),
        defaultMaxPerMinute: BigInt(perMinute),
        breakerBlocks: 3n,
        breakerWindow: 300n,
      };
      if (cfg.defaultApprovalThreshold > cfg.dailyCap) throw new Error("The approval amount can't be above the daily cap.");
      await tx.send([
        { address: factoryAddress, abi: quvaVaultFactoryAbi, functionName: "createVault", args: [agent as Address, cfg] },
      ]);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Card>
      <h2 className="m-0 text-[17px] font-bold">Create your vault</h2>
      <span className="text-[13px] text-sub">
        These are your hard limits. Tightening them later is instant; loosening waits 10 minutes.
      </span>
      <label className="flex flex-col gap-1 text-sm">
        Agent address (public address only, never a private key)
        <input className={field} value={agent} onChange={(e) => setAgent(e.target.value.trim())} placeholder="0x…" />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Daily cap (tUSD8)
        <input className={field} value={cap} onChange={(e) => setCap(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Default approval threshold (tUSD8)
        <input className={field} value={threshold} onChange={(e) => setThreshold(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Default max payments per minute
        <input className={field} value={perMinute} onChange={(e) => setPerMinute(e.target.value)} />
      </label>
      <Primary onClick={submit} disabled={tx.pending} className="self-start">
        {tx.pending ? "Creating…" : "Create vault"}
      </Primary>
      <ErrorText error={problem ?? tx.error} />
    </Card>
  );
}

const VAULT_USES = [
  ["Give your agent a budget", "Each task gets its own budget, expiry and list of sellers it may pay."],
  ["Cap every day", "No more than your daily cap can leave in one day, across all tasks."],
  ["Ask you first", "Payments above your approval amount, to a new seller, or too fast wait for your OK."],
  ["Stop it any time", "Freeze the vault, pause a task or rotate a leaked agent key."],
  ["Pay only you back", "Withdrawals go only to your wallet. Your agent can never take the money out."],
];

/** Explains the vault beside the create form. */
function WhatIsAVault() {
  return (
    <Card>
      <h2 className="m-0 text-[17px] font-bold">What is a vault?</h2>
      <span className="text-sm leading-relaxed text-ink-2">
        Your vault is a smart contract that holds your test tUSD8 on QDay Aevum. Your agent never holds the money: it can only ask the vault to pay, and the vault checks your rules every time.
      </span>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {VAULT_USES.map(([title, detail]) => (
          <li key={title} className="flex gap-3">
            <span className="mt-1.5 size-2 flex-none rotate-45 bg-teal-mid" aria-hidden="true" />
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-semibold text-ink">{title}</span>
              <span className="text-[13px] text-sub">{detail}</span>
            </span>
          </li>
        ))}
      </ul>
      <Link href="/docs/concepts/vaults-and-ownership" className="text-sm font-semibold text-teal">
        Read how vaults work →
      </Link>
    </Card>
  );
}

function Deposit({ vault }: { vault: Address }) {
  const tx = useTx();
  const [amount, setAmount] = useState("3.00");
  const [problem, setProblem] = useState<string | null>(null);

  async function submit() {
    setProblem(null);
    try {
      const units = toUnits(amount);
      if (units === 0n) throw new Error("Enter an amount above 0.");
      // Two transactions: MetaMask confirms the approve, then the deposit.
      await tx.send([
        { address: tokenAddress, abi: usdcAbi, functionName: "approve", args: [vault, units] },
        { address: vault, abi: quvaVaultAbi, functionName: "deposit", args: [units] },
      ]);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Card className="max-w-[560px]">
      <h2 className="m-0 text-[17px] font-bold">Fund your vault</h2>
      <span className="text-[13px] text-sub">Deposit test tUSD8. Your agent can only spend it through tasks you create.</span>
      <label className="flex flex-col gap-1 text-sm">
        Amount (tUSD8)
        <input className={field} value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <Primary onClick={submit} disabled={tx.pending} className="self-start">
        {!tx.pending ? "Approve and deposit" : tx.hashes.length === 0 ? "Approve in MetaMask (1 of 2)…" : "Deposit in MetaMask (2 of 2)…"}
      </Primary>
      {tx.hashes.length > 0 && (
        <span className="flex flex-wrap gap-3 text-[13px] text-sub">
          {tx.hashes.map((h, i) => (
            <span key={h}>{i === 0 ? "Approve" : "Deposit"}: <TxHash hash={h} /></span>
          ))}
        </span>
      )}
      <ErrorText error={problem ?? tx.error} />
    </Card>
  );
}
