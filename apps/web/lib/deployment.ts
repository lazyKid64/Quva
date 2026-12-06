import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Deployment } from "shared";

/**
 * The deployment record for this app's chain, read on the server: packages/shared/deployments/aevum.json, or
 * aevum-local.json on the local fork (written by `pnpm local:setup`). Null until Quva is deployed there.
 */
export function deploymentRecord(): (Deployment & { commit?: string }) | null {
  const file = process.env.NEXT_PUBLIC_QUVA_CHAIN === "local" ? "aevum-local.json" : "aevum.json";
  try {
    return JSON.parse(readFileSync(join(process.cwd(), "..", "..", "packages", "shared", "deployments", file), "utf8"));
  } catch {
    return null;
  }
}
