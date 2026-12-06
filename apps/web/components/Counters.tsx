"use client";
import { useEffect, useRef, useState } from "react";
import { TxHash } from "@/components/ui/bits";
import { chain } from "@/lib/chain";
import { useCounters, useIndexerStatus, useRecent, type RecentRow } from "@/lib/indexer";
import { fmt, fmtNum } from "@/lib/money";
import { sellerLabel } from "@/lib/rows";

/**
 * Live counters (SPEC 13): total paid, attacks blocked and onchain transactions from the indexer, tests passed from
 * the recorded results. Nothing is typed in: while the indexer is unreachable the chain numbers show a dash.
 * With `feed`, it also shows the indexer's latest block and the most recent paid and blocked calls.
 */
export function Counters({ tests, dark = false, feed = false }: { tests: string; dark?: boolean; feed?: boolean }) {
  const { data } = useCounters();
  const sub = dark ? "text-[#B8C4D4]" : "text-sub";
  const items: { label: string; value: number | null; show: (n: number) => string; note: React.ReactNode; tone?: "red" }[] = [
    { label: "Total paid", value: data ? Number(data.totalPaid) : null, show: (n) => fmtNum(Math.round(n)), note: "tUSD8 settled" },
    { label: "Attacks blocked", value: data ? data.attacksBlocked : null, show: (n) => String(Math.round(n)), note: "onchain, by the vault", tone: "red" },
    {
      label: "Onchain transactions",
      value: data ? data.txs : null,
      show: (n) => String(Math.round(n)),
      note: data?.lastTx ? <>latest <TxHash hash={data.lastTx} className={`text-xs ${dark ? "text-teal-light" : ""}`} /></> : `on ${chain.name}`,
    },
  ];
  return (
    <div className="flex flex-col gap-3">
      {feed && <SyncLine dark={dark} />}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {items.map((it) => (
          <Tile key={it.label} label={it.label} dark={dark} note={it.note} sub={sub}>
            {it.value === null ? "–" : <Ticker value={it.value} show={it.show} dark={dark} tone={it.tone} />}
          </Tile>
        ))}
        <Tile label="Tests passed" dark={dark} note="unit, fuzz, invariant, attack" sub={sub}>{tests}</Tile>
      </div>
      {feed && <Feed dark={dark} />}
    </div>
  );
}

function Tile({ label, dark, note, sub, children }: { label: string; dark: boolean; note: React.ReactNode; sub: string; children: React.ReactNode }) {
  return (
    <div className={`flex flex-col gap-1 rounded-[14px] border px-4 py-3.5 ${dark ? "border-white/15 bg-white/5" : "border-line bg-white"}`}>
      <span className={`text-[11px] uppercase tracking-[0.16em] ${sub}`}>{label}</span>
      <span className={`text-[26px] font-bold tabular-nums ${dark ? "text-teal-wash" : "text-ink"}`}>{children}</span>
      <span className={`text-xs ${sub}`}>{note}</span>
    </div>
  );
}

/** Counts from the old value to the new one and flashes when an indexed event changes it. */
function Ticker({ value, show, dark, tone }: { value: number; show: (n: number) => string; dark: boolean; tone?: "red" }) {
  const [shown, setShown] = useState(value);
  const [flash, setFlash] = useState(0);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    from.current = value;
    if (start === value) return;
    setFlash((f) => f + 1);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return setShown(value);
    let raf = 0;
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 700);
      setShown(start + (value - start) * (1 - Math.pow(1 - k, 3)));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  const color = tone === "red" ? "#F87171" : dark ? "#7DD3FC" : "#2563EB";
  return (
    <span key={flash} className={flash ? "counter-flash" : undefined} style={{ "--flash": color } as React.CSSProperties}>
      {show(shown)}
    </span>
  );
}

const ago = (sec: number) => {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - sec);
  return s < 5 ? "just now" : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`;
};

/** Re-renders once a second so "x s ago" keeps moving between polls. */
function useClock() {
  const [, set] = useState(0);
  useEffect(() => {
    const id = setInterval(() => set((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);
}

function SyncLine({ dark }: { dark: boolean }) {
  useClock();
  const { data, error } = useIndexerStatus();
  const ok = !!data && !error;
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-xs ${dark ? "text-[#B8C4D4]" : "text-sub"}`}>
      <span className="inline-flex items-center gap-2 font-semibold uppercase tracking-[0.16em]" style={{ color: ok ? "#34D399" : "#F87171" }}>
        <span className="relative inline-flex size-2">
          {ok && <span className="absolute inline-flex size-full animate-ping rounded-full bg-[#34D399] opacity-60" />}
          <span className="relative inline-flex size-2 rounded-full" style={{ background: ok ? "#34D399" : "#F87171" }} />
        </span>
        {ok ? "Live" : "Indexer offline"}
      </span>
      {data && (
        <span className="tabular-nums">
          Indexed to block #{data.block.toLocaleString("en-US")} · {ago(data.timestamp)} · polling every 5 s
        </span>
      )}
    </div>
  );
}

function Feed({ dark }: { dark: boolean }) {
  useClock();
  const { data } = useRecent();
  const seen = useRef<Set<string> | null>(null);
  const rows = data ?? [];
  // Rows that arrived after the first load slide in; the first load does not animate.
  const fresh = new Set(seen.current ? rows.filter((r) => !seen.current!.has(r.id)).map((r) => r.id) : []);
  useEffect(() => {
    if (data) seen.current = new Set(data.map((r) => r.id));
  }, [data]);
  if (rows.length === 0) return null;
  const line = dark ? "border-white/10" : "border-line-3";
  return (
    <div className={`overflow-hidden rounded-[14px] border ${dark ? "border-white/15 bg-white/[0.03]" : "border-line bg-white"}`}>
      <div className={`border-b px-4 py-2.5 text-[11px] uppercase tracking-[0.16em] ${line} ${dark ? "text-[#B8C4D4]" : "text-sub"}`}>
        Latest calls through Quva vaults
      </div>
      <ul className="m-0 list-none p-0">
        {rows.map((r) => (
          <FeedRow key={r.id} row={r} fresh={fresh.has(r.id)} dark={dark} line={line} />
        ))}
      </ul>
    </div>
  );
}

function FeedRow({ row, fresh, dark, line }: { row: RecentRow; fresh: boolean; dark: boolean; line: string }) {
  const blocked = row.outcome === "Blocked";
  const what = blocked
    ? `Blocked ${fmt(row.amount)}${row.codeName ? ` · ${row.codeName}` : ""}`
    : `${row.status === "Settled" ? "Paid" : "Authorized"} ${fmt(row.amount)} to ${row.origin ? sellerLabel({ origin: row.origin, seller: "" }) : "a seller"}`;
  return (
    <li className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-4 py-2.5 text-[13px] first:border-t-0 ${line} ${fresh ? "feed-in" : ""}`}>
      <span className="size-2 flex-none rounded-full" style={{ background: blocked ? "#F87171" : "#34D399" }} />
      <span className={`min-w-0 flex-1 truncate ${dark ? "text-teal-wash" : "text-ink"}`}>{what}</span>
      <span className={`tabular-nums text-xs ${dark ? "text-[#B8C4D4]" : "text-sub"}`}>{ago(Number(row.timestamp))}</span>
      <TxHash hash={row.txHash} className={`text-xs ${dark ? "text-teal-light" : ""}`} />
    </li>
  );
}
