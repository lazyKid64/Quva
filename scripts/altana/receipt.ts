// Writes the receipt for one job (the QUVA_JOB the agent ran under) as JSON and Markdown under .quva/receipts/.
// Usage: node scripts/altana/receipt.ts <job>
import { mkdirSync, writeFileSync } from "node:fs";
import { buildReceipt, explorerUrl, keyFromEnv, loadSession, readState, receiptMarkdown } from "altana";
import { setup } from "./common.ts";

const job = process.argv[2];
if (!job) throw new Error("Usage: node scripts/altana/receipt.ts <job>");
const { cfg } = setup();
const { session } = loadSession(cfg.sessionFile, keyFromEnv("ALTANA_SESSION_KEY"));
const receipt = await buildReceipt(cfg, readState(cfg.stateFile), job, {
  address: session.walletAddress,
  explorer: explorerUrl(cfg, session),
});

const base = `.quva/receipts/${job.replace(/[^\w.-]+/g, "_")}`;
mkdirSync(".quva/receipts", { recursive: true });
writeFileSync(`${base}.json`, `${JSON.stringify(receipt, null, 2)}\n`);
writeFileSync(`${base}.md`, receiptMarkdown(receipt));
console.log(receiptMarkdown(receipt));
console.log(`Wrote ${base}.json and ${base}.md`);
