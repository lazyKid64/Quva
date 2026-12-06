import { securityResults } from "@/lib/security";
import { deploymentRecord } from "@/lib/deployment";
import { addressLink, chain } from "@/lib/chain";
import { PageHeader } from "@/components/ui/bits";

const REPO = "https://github.com/lazyKid64/Quva";

type Results = ReturnType<typeof securityResults>;

/** The two jobs in .github/workflows/contracts.yml. */
const CI_JOBS: { name: string; steps: (r: Results) => [string, string][] }[] = [
  {
    name: "Foundry",
    steps: (r) => [
      ["forge build", "Compiles the vault, the factory, the ERC-8004 registry and every test, for Aevum's Shanghai EVM."],
      ["check-shanghai", "Fails the build if any bytecode uses an opcode Aevum doesn't have (MCOPY, TSTORE, blob opcodes)."],
      ["forge test", `Unit, attack and invariant suites, with each invariant fuzzed for ${r.runs} runs × ${r.depth} calls. The Aevum fork test against the real tUSD8 runs locally, not in CI.`],
    ],
  },
  {
    name: "Slither",
    steps: () => [["slither contracts", "Static analysis of the contract source. The job fails on any high finding."]],
  },
];

const INVARIANTS = [
  ["A task never spends more than its budget", "Spent + reserved ≤ task budget, always"],
  ["Daily spending never beats the hard cap", "Across all tasks, per day"],
  ["The money always adds up", "Vault tUSD8 ≥ everything reserved for payments"],
  ["Each payment is approved once", "One digest, single use, dead after its deadline"],
  ["No payment reaches a seller that is not allowed", "Allowlisted for the task and not on the blocklist"],
  ["Paused means nothing new gets paid", "No approval while the vault, task or seller is paused"],
  ["Only the owner can change the rules", "The agent key can never reach an owner function"],
  ["An approval runs once and never after expiry", "Bound to one seller and amount, 5-minute window"],
  ["No payment above the seller's expected price", "Amount ≤ expected price × tolerance, always"],
  ["Loosened limits never apply early", "A raised cap only takes effect after its 10-minute delay"],
  ["The vault only signs what it built", "Only tUSD8 transfers to allowed sellers, at the amount it approved"],
  ["Money leaves only two ways", "An approved payment, or a withdrawal to you"],
];

const OK = ["Covered", "#D1FAE5", "#065F46"];
const TESTING = ["Testing only", "#FEF3C7", "#92400E"];
const THREATS: [string, string, string[]][] = [
  ["Prompt injection", "Rules live in the contract; a redirected payment is blocked onchain as PAYEE_NOT_ALLOWED (shown in the injection demo)", OK],
  ["Leaked agent key", "Damage capped at the task budget, at your prices; rotate in one tap", OK],
  ["Overspending", "Task budget, daily cap and vault balance checked on every payment", OK],
  ["Vault tricked into signing", "The vault builds every digest itself; only tUSD8 transfers to allowed sellers", OK],
  ["Agent refunds itself", "Agents have no refund or withdraw function; unsettled payments return to your vault", OK],
  ["Replayed payment", "Single-use nonce, bound to one resource, short deadline", OK],
  ["Price inflation", "Price guard blocks anything above the expected price", OK],
  ["Agent raises its own limits", "Rule changes need your wallet; loosening waits 10 minutes", OK],
  ["Hijacked agent keeps trying", "Task pauses after 3 blocked attempts in 5 minutes", OK],
  ["Seller tries to pause you", "A seller causing repeated blocks is blocked for the task, not the whole vault", OK],
  ["Phished withdrawal", "Withdrawals only go to your own account", OK],
  ["Stolen owner key", "The owner is a MetaMask key on a testnet: keep it safe. A hardware or passkey wallet is the production answer", TESTING],
  ["Facilitator support for vault signatures", "Quva's own x402 facilitator on Aevum settles the vault's ERC-1271 payments (checked end to end on the fork)", OK],
];

export default function SecurityPage() {
  const r = securityResults();
  const d = deploymentRecord();
  const stats = [
    { label: "Invariants", value: r.invariantsPassed, note: "holding under fuzzing" },
    { label: "Tests", value: r.tests, note: `unit + fuzz + invariant + attacks, ${r.failed} failed` },
    { label: "Coverage", value: r.vaultLines, note: `QuvaVault lines · factory ${r.factoryLines}` },
    { label: "Slither", value: `${r.slitherHigh} high`, note: `${r.slitherMedium} medium, reviewed in SECURITY_RESULTS.md` },
  ];
  const contracts = d
    ? [
        { name: "QuvaVault (implementation)", addr: d.implementation },
        { name: "QuvaVaultFactory", addr: d.factory },
        ...(d.identityRegistry ? [{ name: "ERC-8004 Identity Registry", addr: d.identityRegistry }] : []),
      ]
    : [];
  const explorer = d ? addressLink(d.factory) : undefined;

  return (
    <>
      <PageHeader title="Security" sub="Proof, not promises. Every claim here is checked by tests or onchain.">
        <a href={REPO} target="_blank" rel="noreferrer" className="rounded-[10px] border border-line-2 bg-white px-4 py-2.5 text-sm font-semibold text-ink">Source on GitHub ↗</a>
        {explorer && <a href={explorer} target="_blank" rel="noreferrer" className="rounded-[10px] bg-teal px-4 py-2.5 text-sm font-semibold text-white hover:text-white">Contracts on the Aevum explorer ↗</a>}
      </PageHeader>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-3.5">
        {stats.map((s) => (
          <div key={s.label} className="flex flex-col gap-1.5 rounded-[14px] border border-line bg-white px-5 py-[18px]">
            <span className="text-[11px] uppercase tracking-[0.18em] text-sub">{s.label}</span>
            <span className="text-[28px] font-bold">{s.value}</span>
            <span className="text-xs text-sub">{s.note}</span>
          </div>
        ))}
      </div>

      <section className="min-w-0 overflow-hidden rounded-[14px] border border-line bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 heading-band border-b border-line-2 bg-teal-wash px-5 py-4">
          <h2 className="m-0 text-[17px] font-bold">Invariants</h2>
          <span className="text-xs text-sub">Fuzzed: {r.runs} runs × {r.depth} random calls each</span>
        </div>
        {INVARIANTS.map(([title, detail]) => (
          <div key={title} className="flex items-center gap-3.5 border-t border-line-3 px-5 py-3">
            <span className="flex size-[26px] flex-none items-center justify-center rounded-full bg-[#D1FAE5] text-[13px] font-bold text-[#065F46]">✓</span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-sm font-semibold">{title}</span>
              <span className="text-xs text-sub">{detail}</span>
            </div>
            <span className="flex-none text-[11px] font-semibold uppercase tracking-[0.12em] text-[#065F46]">
              {r.invariantsPassed === "pending" ? "Pending" : "Holding"}
            </span>
          </div>
        ))}
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <div className="app-card flex flex-col gap-3 rounded-[14px] border border-line bg-white p-5">
          <h2 className="m-0 text-[17px] font-bold">Deployed contracts</h2>
          {contracts.map((c) => (
            <div key={c.name} className="flex flex-col gap-1 border-t border-line-3 pt-2.5">
              <span className="text-sm font-semibold">{c.name}</span>
              {addressLink(c.addr) ? (
                <a href={addressLink(c.addr)} target="_blank" rel="noreferrer" className="break-all text-[13px]">{c.addr} ↗</a>
              ) : (
                <span className="break-all font-mono text-[13px] text-sub">{c.addr}</span>
              )}
            </div>
          ))}
          {d ? (
            <span className="text-xs text-sub">
              Network: {chain.name} ({chain.id}) · deployed at block {d.deployBlock}
              {d.commit && <> · commit <a href={`${REPO}/commit/${d.commit}`} target="_blank" rel="noreferrer">{d.commit.slice(0, 7)}</a></>}
            </span>
          ) : (
            <span className="text-sm text-sub">Not deployed on {chain.name} yet.</span>
          )}
        </div>
        <div className="flex flex-col gap-4 rounded-[14px] bg-ink px-5 py-[18px] text-teal-wash">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-teal-light">Every push runs</span>
            <span className="text-[11px] text-[rgba(232,239,251,0.6)]">GitHub Actions · pushes and pull requests</span>
          </div>
          {CI_JOBS.map((job) => (
            <div key={job.name} className="flex flex-col gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[rgba(232,239,251,0.6)]">{job.name}</span>
              {job.steps(r).map(([cmd, what]) => (
                <div key={cmd} className="flex flex-col gap-0.5 border-l-2 border-teal pl-3">
                  <span className="text-[13px]"><span className="text-teal-light">$ </span>{cmd}</span>
                  <span className="text-xs text-[rgba(232,239,251,0.6)]">{what}</span>
                </div>
              ))}
            </div>
          ))}
          <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-[rgba(232,239,251,0.16)] pt-3 text-xs">
            <span>
              Last full run: <b className="text-teal-light">{r.tests}</b> passed, <b className="text-teal-light">{r.failed}</b> failed
            </span>
            <a href={`${REPO}/blob/main/.github/workflows/contracts.yml`} target="_blank" rel="noreferrer" className="font-semibold text-teal-light hover:text-teal-wash">
              View the workflow ↗
            </a>
          </div>
        </div>
      </div>

      <section className="overflow-x-auto rounded-[14px] border border-line bg-white">
        <div className="heading-band border-b border-line-2 bg-teal-wash px-5 py-4"><h2 className="m-0 text-[17px] font-bold">Threat model</h2></div>
        <table className="w-full min-w-[760px] border-collapse text-[13px]">
          <thead><tr className="bg-bg text-left text-xs text-ink-2"><th className="px-5 py-2.5 font-semibold">Threat</th><th className="px-5 py-2.5 font-semibold">How Quva stops it</th><th className="px-5 py-2.5 font-semibold">Status</th></tr></thead>
          <tbody>
            {THREATS.map(([threat, fix, [status, bg, fg]]) => (
              <tr key={threat} className="border-t border-line-3">
                <td className="whitespace-nowrap px-5 py-3 font-semibold">{threat}</td>
                <td className="px-5 py-3 text-ink-2">{fix}</td>
                <td className="px-5 py-3"><span className="whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-semibold" style={{ background: bg, color: fg }}>{status}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
