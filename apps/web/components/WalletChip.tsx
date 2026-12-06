"use client";
import { useEffect, useRef, useState } from "react";
import { formatEther, type Address } from "viem";
import { useBalance, useConnect, useConnection, useConnectors, useDisconnect } from "wagmi";
import { addressLink, short } from "@/lib/chain";
import { fmt } from "@/lib/money";
import { useMyVault, useTotalReserved, useVaultBalance } from "@/lib/vault";

/**
 * The wallet, at the right of the navbar. Connected, it is a light chip: hovering (or focusing) it shows a card with
 * the wallet's details, and clicking it opens a menu. Not connected, it is a button that offers the connectors.
 */
export function WalletChip() {
  const { address, connector, chain } = useConnection();
  const { disconnect } = useDisconnect();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), root);

  if (!address) return <ConnectWallet />;

  const copy = async () => {
    await navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const network = chain?.name ?? "Unsupported network";

  return (
    <div ref={root} className="group relative shrink-0">
      {open && (
        <div role="menu" className="absolute right-0 top-full z-50 mt-2 flex w-52 flex-col rounded-xl border border-[rgba(232,239,251,0.16)] bg-ink p-1.5 text-xs text-[#B8C4D4] shadow-lg">
          <MenuItem onClick={copy}>{copied ? "Copied" : "Copy address"}</MenuItem>
          {addressLink(address) && (
            <a role="menuitem" href={addressLink(address)} target="_blank" rel="noreferrer" className="rounded-lg px-2.5 py-2 text-[#B8C4D4] hover:bg-white/10 hover:text-teal-wash">
              View on the Aevum explorer
            </a>
          )}
          <div className="my-1 h-px bg-[rgba(232,239,251,0.16)]" />
          <MenuItem onClick={() => disconnect()} className="text-[#FCA5A5]">Disconnect</MenuItem>
        </div>
      )}

      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex cursor-pointer items-center gap-2 rounded-full bg-teal-wash py-1 pl-1 pr-3 text-left text-teal-dark ring-teal-light transition-shadow hover:ring-2 focus-visible:ring-2 focus-visible:outline-none"
      >
        <Avatar address={address} />
        <span className="flex flex-col leading-tight">
          <span className="text-[13px] font-semibold">{short(address)}</span>
          <span className={`text-[10.5px] ${chain ? "text-teal" : "text-amber"}`}>● {network}</span>
        </span>
        <span aria-hidden="true" className={`text-xs transition-transform ${open ? "rotate-180" : ""}`}>▾</span>
      </button>

      {!open && <Details address={address} via={connector?.name} network={network} />}
    </div>
  );
}

/** Closes a menu on a click outside it or on Escape. */
function useDismiss(open: boolean, close: () => void, root: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close, root]);
}

function MenuItem({ onClick, className = "", children }: { onClick: () => void; className?: string; children: React.ReactNode }) {
  return (
    <button type="button" role="menuitem" onClick={onClick} className={`cursor-pointer rounded-lg px-2.5 py-2 text-left hover:bg-white/10 hover:text-teal-wash ${className}`}>
      {children}
    </button>
  );
}

/** A button that opens the list of connectors (MetaMask). */
function ConnectWallet() {
  const connectors = useConnectors();
  const { connect, isPending, error } = useConnect();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), root);
  return (
    <div ref={root} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        disabled={isPending}
        className="cursor-pointer rounded-full bg-teal-mid px-4 py-2 text-[13px] font-semibold text-ink hover:bg-teal-light disabled:opacity-60"
      >
        {isPending ? "Connecting…" : "Connect wallet"}
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-50 mt-2 flex w-56 flex-col rounded-xl border border-[rgba(232,239,251,0.16)] bg-ink p-1.5 text-xs text-[#B8C4D4] shadow-lg">
          {connectors.map((c) => (
            <MenuItem
              key={c.uid}
              onClick={() => {
                setOpen(false);
                connect({ connector: c });
              }}
            >
              {c.name}
            </MenuItem>
          ))}
          {error && <span className="px-2.5 py-2 text-[#FCA5A5]">{error.message}</span>}
        </div>
      )}
    </div>
  );
}

/** The hover card, below the chip, pointing back up at it. */
function Details({ address, via, network }: { address: Address; via?: string; network: string }) {
  const gas = useBalance({ address });
  const { vault } = useMyVault();
  const balance = useVaultBalance(vault);
  const reserved = useTotalReserved(vault);

  return (
    <div
      role="tooltip"
      className="pointer-events-none invisible absolute right-0 top-full z-50 mt-3 w-[300px] -translate-y-1 rounded-xl border border-line-2 bg-white px-4 pb-1.5 pt-3.5 text-ink opacity-0 shadow-[0_10px_30px_rgba(29,78,216,0.14)] transition-all duration-150 group-focus-within:visible group-focus-within:translate-y-0 group-focus-within:opacity-100 group-hover:visible group-hover:translate-y-0 group-hover:opacity-100"
    >
      <span className="absolute -top-[6px] right-8 size-2.5 rotate-45 border-l border-t border-line-2 bg-white" />
      <div className="flex items-center gap-2.5 pb-3">
        <Avatar address={address} size={32} />
        <div className="flex flex-col">
          <span className="text-[13px] font-semibold">Your wallet</span>
          <span className="text-[11px] text-teal">● Connected{via ? ` with ${via}` : ""}</span>
        </div>
      </div>
      <Row label="Address">
        <span className="break-all">{address}</span>
      </Row>
      <div className="grid grid-cols-2 gap-4 border-t border-line py-2.5">
        <Item label="Network">{network}</Item>
        <Item label="Gas (tQDAY)">{gas.data ? `${Number(formatEther(gas.data.value)).toFixed(4)} tQDAY` : "…"}</Item>
      </div>
      {vault && (
        <>
          <Row label="Your vault">{short(vault)}</Row>
          <div className="grid grid-cols-2 gap-4 border-t border-line py-2.5">
            <Item label="Vault balance">{balance.data !== undefined ? fmt(balance.data) : "…"}</Item>
            <Item label="Reserved">{reserved.data !== undefined ? fmt(reserved.data) : "…"}</Item>
          </div>
        </>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="border-t border-line py-2.5">
      <Item label={label}>{children}</Item>
    </div>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[11px] text-sub">{label}</span>
      <span className="text-[12.5px]">{children}</span>
    </div>
  );
}

/** A small teal disc, turned by the address so each wallet looks a little different. */
function Avatar({ address, size = 26 }: { address: Address; size?: number }) {
  const turn = parseInt(address.slice(2, 6), 16) % 360;
  return (
    <span
      aria-hidden="true"
      className="shrink-0 rounded-full"
      style={{ width: size, height: size, background: `conic-gradient(from ${turn}deg, #93C5FD, #1D4ED8, #DBEAFE, #3B82F6, #93C5FD)` }}
    />
  );
}
