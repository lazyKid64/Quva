import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Numbers parsed from docs/SECURITY_RESULTS.md at build time. A number that isn't there stays "pending". */
export function securityResults() {
  let md = "";
  try {
    md = readFileSync(join(process.cwd(), "..", "..", "docs", "SECURITY_RESULTS.md"), "utf8");
  } catch {
    // Missing file: every number shows "pending".
  }
  const pick = (re: RegExp) => md.match(re)?.[1] ?? "pending";
  return {
    tests: pick(/\*\*(\d+) tests passed/),
    failed: pick(/tests passed, (\d+) failed/),
    runs: pick(/Runs: (\d+)\./),
    depth: pick(/Depth: (\d+)\./),
    invariantsPassed: md.includes("All 12 invariants") ? "12 / 12" : "pending",
    vaultLines: pick(/`src\/QuvaVault\.sol` \| ([\d.]+%)/),
    factoryLines: pick(/`src\/QuvaVaultFactory\.sol` \| ([\d.]+%)/),
    slitherHigh: pick(/\| High \| (\d+) \|/),
    slitherMedium: pick(/\| Medium \| (\d+) \|/),
  };
}
