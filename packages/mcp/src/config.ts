import { isAddress, isHex, type Address, type Hex } from "viem";

export interface Config {
  chain: "aevum" | "local";
  vault: Address;
  taskId: bigint;
  agentKey: Hex;
  rpc: string;
  indexerUrl?: string;
  /** The agent's ERC-8004 identity (SPEC 12), when it has one. */
  identity?: { registry: Address; agentId: bigint };
}

/** Reads the server's environment. Exits with a clear message if a required value is missing or malformed. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const missing = ["QUVA_VAULT", "QUVA_TASK", "QUVA_AGENT_KEY", "QUVA_RPC"].filter((k) => !env[k]);
  if (missing.length > 0) fail(`missing required environment variable(s): ${missing.join(", ")}`);

  const vault = env.QUVA_VAULT!;
  if (!isAddress(vault)) fail("QUVA_VAULT must be a 0x address");
  if (!/^\d+$/.test(env.QUVA_TASK!)) fail("QUVA_TASK must be a task id (a whole number)");
  const agentKey = env.QUVA_AGENT_KEY!;
  if (!isHex(agentKey) || agentKey.length !== 66) fail("QUVA_AGENT_KEY must be a 32-byte 0x private key");

  const chain = env.QUVA_CHAIN || "aevum";
  if (chain !== "aevum" && chain !== "local") fail("QUVA_CHAIN must be aevum or local");

  const { QUVA_IDENTITY_REGISTRY: registry, QUVA_AGENT_ID: agentId } = env;
  if (registry && !isAddress(registry)) fail("QUVA_IDENTITY_REGISTRY must be a 0x address");
  if (agentId && !/^\d+$/.test(agentId)) fail("QUVA_AGENT_ID must be a whole number");
  if (!registry !== !agentId) fail("set QUVA_IDENTITY_REGISTRY and QUVA_AGENT_ID together");

  return {
    chain,
    vault,
    taskId: BigInt(env.QUVA_TASK!),
    agentKey,
    rpc: env.QUVA_RPC!,
    indexerUrl: env.QUVA_INDEXER_URL || undefined,
    identity: registry && agentId ? { registry: registry as Address, agentId: BigInt(agentId) } : undefined,
  };
}

function fail(message: string): never {
  // stdout is the MCP channel, so errors go to stderr.
  console.error(`quva-mcp: ${message}`);
  process.exit(1);
}
