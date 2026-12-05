"use client";
// The agent's Altana session on Celo, read live every few seconds: valid, revoked or expired, the onchain caps
// used this hour and today, and a one-transaction revoke. The panel turns red as soon as the key stops being valid.
import { useCallback, useEffect, useState } from "react";
import { Card, ErrorText, PageHeader } from "@/components/ui/bits";

interface Status {
  network: string;
  wallet: string;
  sessionKey: string;
  state: "active" | "revoked" | "expired";
  expiresAt: number;
  revokeTx?: string;
  explorer: string;
  txExplorer: string;
  caps: { period: string; limit: string; spent: string; remaining: string }[];
  recent: { at: number; kind: string; seller?: string; amount?: string; code?: string; tx?: string; resource?: string }[];
}

const STATE = {
  active: { label: "Valid", bg: "#D1FAE5", fg: "#065F46", border: "border-line" },
  revoked: { label: "Revoked", bg: "#FEE2E2", fg: "#991B1B", border: "border-[#FCA5A5]" },
  expired: { label: "Expired", bg: "#FEE2E2", fg: "#991B1B", border: "border-[#FCA5A5]" },
} as const;

const usdc = (raw?: string) => (raw ? (Number(raw) / 1e6).toFixed(2) : "");

export default function AltanaPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch("/api/altana", { cache: "no-store" });
    const body = await res.json();
    if (!res.ok) setError(body.error);
    else {
      setStatus(body);
      setError(null);
    }
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, [load]);

  async function revoke() {
    if (!confirm("Revoke the agent's session? Every payment stops at once. A new session needs a new grant.")) return;
    setRevoking(true);
    const res = await fetch("/api/altana/revoke", { method: "POST" });
    const body = await res.json();
    setRevoking(false);
    if (!res.ok) setError(body.error);
    await load();
  }

  const s = status ? STATE[status.state] : undefined;
  return (
    <>
      <PageHeader title="Altana session" sub="The agent's key on Celo, checked live onchain. Caps here are enforced by the wallet itself.">
        {status && (
          <a href={status.explorer} target="_blank" rel="noreferrer" className="rounded-[10px] border border-line-2 bg-white px-4 py-2.5 text-sm font-semibold text-ink">
            Keys on the Altana Keystore Explorer ↗
          </a>
        )}
      </PageHeader>
      <ErrorText error={error} />
      {status && s && (
        <>
          <section className={`app-card flex flex-col gap-4 rounded-[14px] border-2 bg-white p-5 ${s.border}`} style={status.state === "active" ? undefined : { background: "#FEF2F2" }}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="rounded-md px-2.5 py-1 text-sm font-bold" style={{ background: s.bg, color: s.fg }}>{s.label}</span>
                <span className="text-sm text-sub">{status.network}</span>
              </div>
              {status.state === "active" ? (
                <button onClick={revoke} disabled={revoking} className="cursor-pointer rounded-[10px] bg-[#B91C1C] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
                  {revoking ? "Revoking…" : "Revoke session"}
                </button>
              ) : (
                <span className="text-sm font-semibold" style={{ color: s.fg }}>
                  The agent cannot pay. Every attempt is blocked.
                </span>
              )}
            </div>
            <div className="grid gap-2 text-[13px] sm:grid-cols-2">
              <span>Wallet <b className="break-all">{status.wallet}</b></span>
              <span>Session key <b className="break-all">{status.sessionKey}</b></span>
              <span>Expires <b>{new Date(status.expiresAt * 1000).toLocaleString()}</b></span>
              {status.revokeTx && (
                <span>
                  Revoked in{" "}
                  <a href={`${status.txExplorer}${status.revokeTx}`} target="_blank" rel="noreferrer" className="break-all">{status.revokeTx.slice(0, 12)}… ↗</a>
                </span>
              )}
            </div>
          </section>

          <div className="grid gap-3.5 sm:grid-cols-2">
            {status.caps.map((c) => {
              const used = Math.min(100, (Number(c.spent) / Number(c.limit)) * 100);
              return (
                <Card key={c.period}>
                  <span className="text-[11px] uppercase tracking-[0.18em] text-sub">Onchain cap per {c.period}</span>
                  <span className="text-[28px] font-bold">{c.spent} <span className="text-base font-semibold text-sub">/ {c.limit} USDC</span></span>
                  <div className="h-2 overflow-hidden rounded-full bg-bg">
                    <div className="h-full rounded-full" style={{ width: `${used}%`, background: used >= 90 ? "#B91C1C" : "#0F766E" }} />
                  </div>
                  <span className="text-xs text-sub">{c.remaining} USDC left · relay fees count against it</span>
                </Card>
              );
            })}
          </div>

          <Card>
            <h2 className="m-0 text-[17px] font-bold">Latest</h2>
            {status.recent.length === 0 && <span className="text-sm text-sub">Nothing yet.</span>}
            {status.recent.map((r, i) => (
              <div key={i} className="flex flex-wrap items-center gap-3 border-t border-line-3 pt-2.5 text-[13px]">
                <span className="w-[150px] text-sub">{new Date(r.at * 1000).toLocaleTimeString()}</span>
                <span className="font-semibold">{r.kind.replaceAll("_", " ")}</span>
                {r.code && <span className="rounded-md bg-[#FEE2E2] px-2 py-0.5 text-[11px] font-semibold text-[#991B1B]">{r.code}</span>}
                {r.amount && <span>{usdc(r.amount)} USDC</span>}
                <span className="min-w-0 flex-1 truncate text-sub">{r.resource}</span>
                {r.tx && <a href={`${status.txExplorer}${r.tx}`} target="_blank" rel="noreferrer">tx ↗</a>}
              </div>
            ))}
          </Card>
        </>
      )}
    </>
  );
}
