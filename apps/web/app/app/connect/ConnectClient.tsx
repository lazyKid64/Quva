"use client";
import { useState } from "react";
import type { Address } from "viem";
import { Card, NeedVault, PageHeader } from "@/components/ui/bits";
import { aevum } from "shared";
import { chain, indexerUrl, short } from "@/lib/chain";
import { useIdentities, useTasks, useVaultRow } from "@/lib/indexer";
import { fmt } from "@/lib/money";

const AGENTS = [
  { id: "claude", label: "Claude Desktop", file: "claude_desktop_config.json" },
  { id: "cursor", label: "Cursor", file: ".cursor/mcp.json" },
  { id: "node", label: "Custom (Node)", file: "your agent (Node)" },
] as const;
type AgentId = (typeof AGENTS)[number]["id"];

const TOOLS = [
  ["quva_fetch", "Call a paid API; on 402 the vault checks your rules, then pays over x402"],
  ["quva_budget", "Budget, spent, reserved and remaining; daily cap and today's usage"],
  ["quva_status", "Task state, and whether a pending approval was approved, rejected or expired"],
  ["quva_flag_dispute", "Flag a bad response for your review; never moves money"],
  ["quva_history", "Recent payments, so the agent can explain its spending"],
];
const LOCKED = ["Create or edit tasks", "Change limits or seller lists", "Approve its own payments", "Unfreeze the vault", "Withdraw or refund"];

const AGENT_KEY = "<your agent key>";

function config(agent: AgentId, vault: string, task: string, registry: string | undefined, agentId: string | undefined) {
  const env: Record<string, string> = { QUVA_VAULT: vault, QUVA_TASK: task, QUVA_AGENT_KEY: AGENT_KEY, QUVA_RPC: chain.rpcUrls.default.http[0] };
  if (chain.id !== aevum.id) env.QUVA_CHAIN = "local";
  if (registry && agentId !== undefined) {
    env.QUVA_IDENTITY_REGISTRY = registry;
    env.QUVA_AGENT_ID = agentId;
  }
  env.QUVA_INDEXER_URL = indexerUrl;
  if (agent === "node") {
    return `import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "my-agent", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({
    command: "npx",
    args: ["-y", "quva-mcp"],
    env: ${JSON.stringify(env, null, 2).replace(/\n/g, "\n    ")},
  }),
);

const result = await client.callTool({
  name: "quva_fetch",
  arguments: { url: "https://seller.example/api/paid-route" },
});`;
  }
  return JSON.stringify({ mcpServers: { quva: { command: "npx", args: ["-y", "quva-mcp"], env } } }, null, 2);
}

export function ConnectClient({ registry }: { registry?: Address }) {
  return <NeedVault>{(vault) => <Connect vault={vault} registry={registry} />}</NeedVault>;
}

function Connect({ vault, registry }: { vault: Address; registry?: Address }) {
  const tasks = useTasks(vault);
  const vaultRow = useVaultRow(vault);
  const identities = useIdentities(vault);
  const [agent, setAgent] = useState<AgentId>("claude");
  const [taskId, setTaskId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const open = (tasks.data ?? []).filter((t) => !t.closed);
  const task = open.find((t) => t.taskId === taskId) ?? open[0];
  const identity = (identities.data ?? []).find((i) => i.taskId === task?.taskId) ?? identities.data?.[0];
  const text = config(agent, vault, task?.taskId ?? "<task id>", registry, identity?.id);
  const agentKey = task ? vaultRow.data?.agents[task.agentId] : undefined;
  const file = AGENTS.find((a) => a.id === agent)!.file;

  return (
    <>
      <PageHeader title="Connect your agent" sub="Give any MCP agent a Quva wallet. It can pay, but it can never loosen its own limits." />
      <div className="flex flex-wrap items-start gap-5">
        <section className="flex min-w-0 flex-[3_1_560px] flex-col gap-4">
          <Card>
            <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-teal">1 · Choose your agent</span>
            <div className="flex flex-wrap gap-2">
              {AGENTS.map((a) => (
                <button key={a.id} type="button" onClick={() => { setAgent(a.id); setCopied(false); }}
                  className={`cursor-pointer rounded-full border px-4 py-2.5 text-sm font-semibold ${a.id === agent ? "border-teal bg-teal text-white" : "border-line-2 bg-white text-ink-2"}`}>
                  {a.label}
                </button>
              ))}
            </div>
          </Card>
          <Card>
            <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-teal">2 · Pick the task it works on</span>
            <select aria-label="Task" value={task?.taskId ?? ""} onChange={(e) => { setTaskId(e.target.value); setCopied(false); }}
              className="max-w-[520px] rounded-[10px] border border-line-2 bg-white px-3 py-[11px] text-sm">
              {open.length === 0 && <option value="">No open tasks yet</option>}
              {open.map((t) => (
                <option key={t.id} value={t.taskId}>{t.name} · {fmt(t.budget)} budget</option>
              ))}
            </select>
          </Card>
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-teal">3 · Paste this into {file}</span>
              <button type="button" onClick={() => { void navigator.clipboard.writeText(text); setCopied(true); }}
                className="cursor-pointer rounded-[10px] border-0 bg-teal px-3.5 py-[9px] text-[13px] font-semibold text-white">
                {copied ? "Copied ✓" : "Copy"}
              </button>
            </div>
            <pre className="m-0 overflow-x-auto whitespace-pre rounded-xl bg-ink p-[18px] text-[13px] leading-relaxed text-teal-wash">{text}</pre>
            <span className="text-xs text-sub">
              Replace {AGENT_KEY} with the agent&apos;s private key on the machine that runs the agent. Quva never sees or stores it. The agent key needs a little tQDAY for gas; it never holds tUSD8.
            </span>
            <div className="flex items-start gap-2.5 rounded-[10px] bg-teal-wash px-3.5 py-3">
              <span className="text-[13px] leading-normal text-teal-dark">
                This key can only ask the vault to approve a payment. If it leaks, the most anyone can spend is this task&apos;s budget, at your prices, and only to the sellers you approved.
              </span>
            </div>
          </Card>
        </section>

        <section className="flex min-w-0 flex-[2_1_320px] flex-col gap-3.5">
          <Card>
            <h2 className="m-0 text-base font-bold">Agent</h2>
            <div className="flex justify-between gap-2 text-[13px]"><span className="text-sub">Agent key (public)</span><span>{agentKey ? short(agentKey) : "…"}</span></div>
            <div className="flex justify-between gap-2 text-[13px]"><span className="text-sub">ERC-8004 identity</span><span>{identity ? `Agent #${identity.id}` : "Not registered"}</span></div>
            {!identity && <span className="text-xs text-sub">Register it with <code>scripts/erc8004/register.ts</code> so other services can check who is paying.</span>}
            <a href="/app/rules" className="text-[13px] font-semibold">Rotate key in Rules</a>
          </Card>
          <Card>
            <h2 className="m-0 text-base font-bold">Tools your agent gets</h2>
            {TOOLS.map(([name, desc]) => (
              <div key={name} className="flex flex-col gap-0.5">
                <span className="text-[13px] font-bold text-teal">{name}</span>
                <span className="text-xs text-sub">{desc}</span>
              </div>
            ))}
          </Card>
          <section className="flex flex-col gap-2.5 rounded-[14px] bg-ink px-5 py-[18px] text-teal-wash">
            <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-teal-light">Not included, by design</span>
            {LOCKED.map((l) => (
              <span key={l} className="flex items-center gap-2 text-[13px]"><span className="text-[#FCA5A5]">✕</span>{l}</span>
            ))}
          </section>
        </section>
      </div>
    </>
  );
}
