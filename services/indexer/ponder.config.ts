import { readFileSync } from "node:fs";
import { createConfig, factory } from "ponder";
import { getAbiItem } from "viem";
import { aevum, aevumLocal, identityRegistryAbi, quvaVaultAbi, quvaVaultFactoryAbi, type Deployment } from "shared";

// Secrets and URLs live in the repo-root .env.
try {
  process.loadEnvFile("../../.env");
} catch {
  // Fall back to the process environment (for example on a host).
}

// QUVA_CHAIN picks Aevum or the local fork, and with it the deployment record `pnpm local:setup` (or the Aevum
// deploy) wrote.
const local = process.env.QUVA_CHAIN === "local";
const chain = local ? aevumLocal : aevum;
const file = new URL(`../../packages/shared/deployments/${local ? "aevum-local" : "aevum"}.json`, import.meta.url);
const { factory: factoryAddress, deployBlock, identityRegistry } = JSON.parse(readFileSync(file, "utf8")) as Deployment;
if (!identityRegistry) throw new Error(`${file.pathname} has no identityRegistry (SPEC 12)`);
const rpc = local ? aevumLocal.rpcUrls.default.http[0] : process.env.INDEXER_RPC || process.env.AEVUM_RPC;

export default createConfig({
  chains: {
    // Aevum serves HTTPS only (no WebSocket) and caps eth_getLogs at 1,000 blocks (SPEC 1).
    aevum: { id: chain.id, rpc, ethGetLogsBlockRange: 1000, pollingInterval: 2_000 },
  },
  contracts: {
    QuvaVaultFactory: {
      chain: "aevum",
      abi: quvaVaultFactoryAbi,
      address: factoryAddress,
      startBlock: deployBlock,
    },
    QuvaVault: {
      chain: "aevum",
      abi: quvaVaultAbi,
      address: factory({
        address: factoryAddress,
        event: getAbiItem({ abi: quvaVaultFactoryAbi, name: "VaultCreated" }),
        parameter: "vault",
      }),
      startBlock: deployBlock,
    },
    IdentityRegistry: {
      chain: "aevum",
      abi: identityRegistryAbi,
      address: identityRegistry,
      startBlock: deployBlock,
    },
  },
});
