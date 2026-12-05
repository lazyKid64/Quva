// A job receipt: every paid and blocked call of one job, with its reason, amount, seller, time, transaction and
// the ERC-8021 attribution tag read back from chain. x402 settlements are sent by the facilitator, so they carry
// no tag of ours; transfers sent with client.execute carry `altana,<appCode>`.
import { formatUnits, type Hex } from "viem";
import { verifyTx } from "@celo/attribution-tags";
import { publicClientFor, USDC_DECIMALS, type AltanaEnv } from "./config.js";
import type { State } from "./policy.js";

export interface ReceiptLine {
  at: string;
  outcome: "paid" | "blocked";
  resource?: string;
  seller?: string;
  amountUsdc?: string;
  reason?: string;
  via?: string;
  tx?: string;
  explorer?: string;
  attribution?: string[] | null;
}

export interface Receipt {
  job: string;
  network: string;
  wallet: string;
  keystoreExplorer: string;
  generatedAt: string;
  paidUsdc: string;
  paidCount: number;
  blockedCount: number;
  lines: ReceiptLine[];
}

export async function buildReceipt(
  cfg: AltanaEnv,
  state: State,
  job: string,
  wallet: { address: string; explorer: string },
): Promise<Receipt> {
  const client = publicClientFor(cfg);
  const rows = state.ledger.filter((r) => r.job === job && (r.kind === "paid" || r.kind === "blocked"));
  const lines: ReceiptLine[] = [];
  let paid = 0n;
  for (const r of rows) {
    if (r.kind === "paid") paid += BigInt(r.amount ?? "0");
    const tx = r.tx as Hex | undefined;
    lines.push({
      at: new Date(r.at * 1000).toISOString(),
      outcome: r.kind as "paid" | "blocked",
      resource: r.resource,
      seller: r.seller,
      amountUsdc: r.amount ? formatUnits(BigInt(r.amount), USDC_DECIMALS) : undefined,
      reason: r.kind === "blocked" ? `${r.code}: ${r.reason}` : undefined,
      via: r.via,
      tx,
      explorer: tx ? `${cfg.network.config.explorer}/tx/${tx}` : undefined,
      attribution: tx ? ((await verifyTx({ client, hash: tx }))?.codes ?? null) : undefined,
    });
  }
  return {
    job,
    network: cfg.network.name,
    wallet: wallet.address,
    keystoreExplorer: wallet.explorer,
    generatedAt: new Date().toISOString(),
    paidUsdc: formatUnits(paid, USDC_DECIMALS),
    paidCount: rows.filter((r) => r.kind === "paid").length,
    blockedCount: rows.filter((r) => r.kind === "blocked").length,
    lines,
  };
}

export function receiptMarkdown(r: Receipt): string {
  const cell = (v: unknown) => (v === undefined || v === null ? "" : String(v).replaceAll("|", "\\|"));
  const tag = (l: ReceiptLine) => (l.attribution === undefined ? "" : l.attribution === null ? "untagged" : l.attribution.join(", "));
  const tx = (l: ReceiptLine) => (l.tx ? `[${l.tx.slice(0, 10)}…](${l.explorer})` : "");
  return [
    `# Job receipt: ${r.job}`,
    "",
    `Network ${r.network} · wallet \`${r.wallet}\` · [keys on the Altana Keystore Explorer](${r.keystoreExplorer})`,
    "",
    `Paid **${r.paidUsdc} USDC** in ${r.paidCount} payment(s). Blocked ${r.blockedCount}.`,
    "",
    "| Time (UTC) | Outcome | Resource | Seller | USDC | Reason | Via | Tx | Tag |",
    "|---|---|---|---|---|---|---|---|---|",
    ...r.lines.map(
      (l) =>
        `| ${cell(l.at)} | ${l.outcome} | ${cell(l.resource)} | ${cell(l.seller)} | ${cell(l.amountUsdc)} | ${cell(l.reason)} | ${cell(l.via)} | ${tx(l)} | ${tag(l)} |`,
    ),
    "",
    `Generated ${r.generatedAt}.`,
    "",
  ].join("\n");
}
