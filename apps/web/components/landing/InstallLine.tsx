"use client";
import { useState } from "react";

/** The one-command install (SPEC 6), with a copy button. */
export function InstallLine({ className = "" }: { className?: string }) {
  const [copied, setCopied] = useState(false);
  const command = "npx -y quva-mcp";
  return (
    <button
      type="button"
      onClick={async () => {
        await navigator.clipboard.writeText(command);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className={`flex cursor-pointer items-center gap-3 rounded-xl border border-line-2 bg-white/80 px-4 py-2.5 font-mono text-[13px] text-ink backdrop-blur ${className}`}
      aria-label={`Copy ${command}`}
    >
      <span className="text-teal">$</span>
      <span>{command}</span>
      <span className="rounded-md bg-teal-wash px-2 py-0.5 text-[11px] font-semibold text-teal-dark">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}
