// Gives the agent an ERC-8004 identity (SPEC 12): the agent key registers itself in the Identity Registry, with
// a registration file naming Quva, the vault and the task, stored onchain as a data: URI. One transaction.
//   node scripts/erc8004/register.ts
// Reads QUVA_CHAIN (aevum or local), QUVA_RPC, QUVA_AGENT_KEY, QUVA_VAULT, QUVA_TASK and ERC8004_REGISTRY from
// .env (on the local fork the registry comes from packages/shared/deployments/aevum-local.json).
// Prints the agent id: put it in the MCP config as QUVA_AGENT_ID, with QUVA_IDENTITY_REGISTRY.
import { existsSync, readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, encodePacked, http, isAddress, isHex, parseEventLogs, toHex, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevum, aevumLocal, addressUrl } from "../../packages/shared/src/chains.ts";
import { identityRegistryAbi } from "../../packages/shared/src/abis/IdentityRegistry.ts";

process.loadEnvFile(".env");
const env = process.env;
const chain = env.QUVA_CHAIN === "local" ? aevumLocal : aevum;
const rpc = env.QUVA_RPC || (chain === aevumLocal ? aevumLocal.rpcUrls.default.http[0] : env.AEVUM_RPC);
const localFile = "packages/shared/deployments/aevum-local.json";
const registry =
  env.ERC8004_REGISTRY ||
  (chain === aevumLocal && existsSync(localFile) ? (JSON.parse(readFileSync(localFile, "utf8")).identityRegistry as string) : "");
const { QUVA_AGENT_KEY: key, QUVA_VAULT: vault, QUVA_TASK: task } = env;
if (!rpc || !key || !isHex(key) || key.length !== 66 || !vault || !isAddress(vault) || !task || !/^\d+$/.test(task) || !isAddress(registry)) {
  console.error("Set QUVA_CHAIN, QUVA_RPC (or AEVUM_RPC), QUVA_AGENT_KEY, QUVA_VAULT, QUVA_TASK and ERC8004_REGISTRY in .env.");
  process.exit(1);
}

const account = privateKeyToAccount(key);
const pub = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ account, chain, transport: http(rpc) });
const reg = { address: registry as Address, abi: identityRegistryAbi } as const;

// The file names its own agent id, so ask the registry which id this call will get, then send the same call.
const metadata = [
  { metadataKey: "quvaVault", metadataValue: encodePacked(["address"], [vault]) },
  { metadataKey: "quvaTask", metadataValue: toHex(BigInt(task), { size: 32 }) },
];
const file = (agentId: bigint) => ({
  type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
  name: `Quva agent for task ${task}`,
  description:
    "An AI agent that pays x402 sellers only through a Quva vault on QDay Aevum. Every payment is checked " +
    "onchain against the task's budget, seller list and prices before any tUSD8 moves.",
  image: "",
  services: [{ name: "web", endpoint: "https://github.com/lazyKid64/Quva" }],
  x402Support: true,
  active: true,
  registrations: [{ agentId: Number(agentId), agentRegistry: `eip155:${chain.id}:${registry}` }],
  supportedTrust: [],
  quva: { vault, taskId: task, chainId: chain.id },
});
const uri = (agentId: bigint) => `data:application/json;base64,${Buffer.from(JSON.stringify(file(agentId))).toString("base64")}`;

const { result: nextId } = await pub.simulateContract({ ...reg, functionName: "register", args: [uri(0n), metadata], account });
const hash = await wallet.writeContract({ ...reg, functionName: "register", args: [uri(nextId), metadata], type: "legacy" });
const receipt = await pub.waitForTransactionReceipt({ hash });
if (receipt.status !== "success") throw new Error(`register ${hash} reverted`);
const [registered] = parseEventLogs({ abi: identityRegistryAbi, logs: receipt.logs, eventName: "Registered" });
const agentId = registered.args.agentId;
if (agentId !== nextId) {
  // Someone registered in between: point the file at the id actually given.
  await pub.waitForTransactionReceipt({
    hash: await wallet.writeContract({ ...reg, functionName: "setAgentURI", args: [agentId, uri(agentId)], type: "legacy" }),
  });
}

console.log(`ERC-8004 agent ${agentId} in ${registry} on chain ${chain.id}`);
console.log(`  agent wallet  ${await pub.readContract({ ...reg, functionName: "getAgentWallet", args: [agentId] })}`);
console.log(`  tx            ${hash}`);
const link = addressUrl(chain.id, registry as Address);
if (link) console.log(`  registry      ${link}`);
console.log(`\nAdd to the MCP config: QUVA_IDENTITY_REGISTRY=${registry} QUVA_AGENT_ID=${agentId}`);
