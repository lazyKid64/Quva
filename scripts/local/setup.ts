// Deploys Quva and the ERC-8004 Identity Registry to the local Aevum fork and gives the test wallets tUSD8 and tQDAY (SPEC 11).
// Runs only on chain 440050: minting works by impersonating tUSD8's master minter, which anvil allows
// on a local fork and nowhere else. Nothing here touches Aevum.
//   pnpm local:setup     (after `pnpm local:chain`; repeat it after restarting the fork)
// Writes packages/shared/deployments/aevum-local.json (git-ignored).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  getAddress,
  http,
  parseAbi,
  parseEther,
  parseUnits,
  type Address,
} from "viem";
import { generatePrivateKey, mnemonicToAccount, privateKeyToAddress } from "viem/accounts";
import { aevumLocal } from "../../packages/shared/src/chains.ts";

process.loadEnvFile(".env");
const token = process.env.TUSD8_ADDRESS as Address | undefined;
if (!token) {
  console.error("Set TUSD8_ADDRESS in .env first (see .env.example).");
  process.exit(1);
}

const transport = http(aevumLocal.rpcUrls.default.http[0]);
const pub = createPublicClient({ chain: aevumLocal, transport });
const test = createTestClient({ chain: aevumLocal, mode: "anvil", transport });
const wallet = createWalletClient({ chain: aevumLocal, transport });

if ((await pub.getChainId()) !== aevumLocal.id) {
  console.error(`The chain on ${aevumLocal.rpcUrls.default.http[0]} is not the local fork (440050). Run \`pnpm local:chain\`.`);
  process.exit(1);
}

// anvil's public test mnemonic: keys everyone knows, so they are only ever used on this local fork.
const MNEMONIC = "test test test test test test test test test test test junk";
const roles = ["owner", "agent", "keeper", "facilitator", "sellerClima", "sellerStay", "sellerSky", "attacker"] as const;
const wallets = Object.fromEntries(
  roles.map((role, i) => [role, mnemonicToAccount(MNEMONIC, { addressIndex: i }).address]),
) as Record<(typeof roles)[number], Address>;
// Your own browser wallet, if set, gets test money too.
const extra = (process.env.LOCAL_FUND_ADDRESSES ?? "").split(",").map((a) => a.trim()).filter(Boolean).map((a) => getAddress(a));

// Deploy from a throwaway address nobody has a key for, so these contract addresses mean nothing on Aevum.
const deployer = privateKeyToAddress(generatePrivateKey());
await test.setBalance({ address: deployer, value: parseEther("10") });
await test.impersonateAccount({ address: deployer });
execFileSync(
  "forge",
  ["script", "script/Deploy.s.sol", "--rpc-url", "aevum_local", "--unlocked", "--sender", deployer, "--broadcast", "--legacy", "--silent"],
  { cwd: "contracts", stdio: "inherit", env: { ...process.env, TUSD8_ADDRESS: token } },
);
// The ERC-8004 reference Identity Registry (SPEC 12).
execFileSync(
  "forge",
  ["script", "script/DeployIdentityRegistry.s.sol", "--rpc-url", "aevum_local", "--unlocked", "--sender", deployer, "--broadcast", "--legacy", "--silent"],
  { cwd: "contracts", stdio: "inherit" },
);
await test.stopImpersonatingAccount({ address: deployer });

type Broadcast = { transactions: { contractName: string; contractAddress: Address }[]; receipts: { blockNumber: string }[] };
const run = JSON.parse(readFileSync("contracts/broadcast/Deploy.s.sol/440050/run-latest.json", "utf8")) as Broadcast;
const addressOf = (name: string) => getAddress(run.transactions.find((t) => t.contractName === name)!.contractAddress);
const deployment = {
  chainId: aevumLocal.id,
  usdc: getAddress(token),
  factory: addressOf("QuvaVaultFactory"),
  implementation: addressOf("QuvaVault"),
  deployBlock: Number(BigInt(run.receipts[0].blockNumber)),
  identityRegistry: getAddress(
    (JSON.parse(readFileSync("contracts/broadcast/DeployIdentityRegistry.s.sol/440050/run-latest.json", "utf8")) as Broadcast)
      .transactions.find((t) => t.contractName === "ERC1967Proxy")!.contractAddress,
  ),
};

// tUSD8 is a FiatToken: its master minter can make any address a minter. On the fork we act as it.
const fiat = parseAbi([
  "function masterMinter() view returns (address)",
  "function configureMinter(address minter, uint256 allowance) returns (bool)",
  "function mint(address to, uint256 amount) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
]);
const masterMinter = await pub.readContract({ address: token, abi: fiat, functionName: "masterMinter" });
await test.setBalance({ address: masterMinter, value: parseEther("10") });
await test.impersonateAccount({ address: masterMinter });
const send = async (functionName: "configureMinter" | "mint", args: readonly [Address, bigint]) => {
  const hash = await wallet.writeContract({ account: masterMinter, address: token, abi: fiat, functionName, args, type: "legacy" });
  await pub.waitForTransactionReceipt({ hash });
};
const funded = [...Object.values(wallets), ...extra];
await send("configureMinter", [masterMinter, parseUnits(String(100 * funded.length), 6)]);
for (const address of funded) {
  await send("mint", [address, parseUnits("100", 6)]);
  await test.setBalance({ address, value: parseEther("10") });
}
await test.stopImpersonatingAccount({ address: masterMinter });

mkdirSync("packages/shared/deployments", { recursive: true });
writeFileSync("packages/shared/deployments/aevum-local.json", `${JSON.stringify({ ...deployment, wallets }, null, 2)}\n`);
console.log("\nQuva on the local Aevum fork (chain 440050, http://127.0.0.1:8555):");
console.log(`  factory         ${deployment.factory}`);
console.log(`  implementation  ${deployment.implementation}`);
console.log(`  deploy block    ${deployment.deployBlock}`);
console.log(`  ERC-8004        ${deployment.identityRegistry}`);
for (const address of funded) {
  const balance = await pub.readContract({ address: token, abi: fiat, functionName: "balanceOf", args: [address] });
  const role = roles.find((r) => wallets[r] === address) ?? "you";
  console.log(`  ${role.padEnd(15)} ${address}  ${Number(balance) / 1e6} tUSD8, 10 tQDAY`);
}
console.log("\nWrote packages/shared/deployments/aevum-local.json. These are anvil's public test keys: local fork only.");
