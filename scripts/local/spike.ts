// One x402 exact payment from a Quva vault on the local Aevum fork, through services/facilitator (SPEC 9.1).
// Owner makes a vault and a task; the agent asks to pay a new seller, the owner approves, the agent asks again;
// the facilitator verifies and settles the vault's ERC-1271 TransferWithAuthorization; settle() books it.
//   pnpm local:chain, pnpm local:setup, then QUVA_CHAIN=local FACILITATOR_KEY=<anvil key 3> facilitator, then:
//   node scripts/local/spike.ts
import { readFileSync } from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  parseEventLogs,
  toBytes,
  type Address,
  type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { aevumLocal } from "../../packages/shared/src/chains.ts";
import { quvaVaultAbi } from "../../packages/shared/src/abis/QuvaVault.ts";
import { quvaVaultFactoryAbi } from "../../packages/shared/src/abis/QuvaVaultFactory.ts";
import { usdcAbi } from "../../packages/shared/src/abis/IUSDC.ts";

const facilitatorUrl = process.env.FACILITATOR_URL || "http://localhost:4022";
const d = JSON.parse(readFileSync("packages/shared/deployments/aevum-local.json", "utf8")) as {
  usdc: Address;
  factory: Address;
};
const transport = http(aevumLocal.rpcUrls.default.http[0]);
const pub = createPublicClient({ chain: aevumLocal, transport });
// anvil's public test mnemonic: local fork only.
const key = (i: number) => mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: i });
const owner = createWalletClient({ account: key(0), chain: aevumLocal, transport });
const agent = createWalletClient({ account: key(1), chain: aevumLocal, transport });
const seller = key(4).address;
const origin = "http://localhost:4021";
const url = `${origin}/api/clima/forecast`;
const amount = 50_000n; // 0.05 tUSD8

async function send(hash: Hex) {
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`tx ${hash} reverted`);
  return receipt;
}
const tusd8 = (a: Address) => pub.readContract({ address: d.usdc, abi: usdcAbi, functionName: "balanceOf", args: [a] });

// 1. Vault, deposit, task.
const created = await send(
  await owner.writeContract({
    address: d.factory,
    abi: quvaVaultFactoryAbi,
    functionName: "createVault",
    args: [agent.account.address, { dailyCap: 10_000_000n, defaultApprovalThreshold: 2_000_000n, defaultMaxPerMinute: 10n, breakerBlocks: 3n, breakerWindow: 300n }],
    type: "legacy",
  }),
);
const vault = parseEventLogs({ abi: quvaVaultFactoryAbi, logs: created.logs, eventName: "VaultCreated" })[0].args;
const v = { address: vault.vault, abi: quvaVaultAbi } as const;
console.log(`vault ${v.address}`);
await send(await owner.writeContract({ address: d.usdc, abi: usdcAbi, functionName: "approve", args: [v.address, 3_000_000n], type: "legacy" }));
await send(await owner.writeContract({ ...v, functionName: "deposit", args: [3_000_000n], type: "legacy" }));
const now = (await pub.getBlock()).timestamp;
await send(
  await owner.writeContract({
    ...v,
    functionName: "createTask",
    args: [
      {
        name: "Spike",
        agentId: 1n,
        budget: 1_000_000n,
        expiry: now + 86_400n,
        approvalThreshold: 500_000n,
        maxPerMinute: 10n,
        sellers: [seller],
        originHashes: [keccak256(toBytes(origin))],
        origins: [origin],
        maxPrices: [amount],
        tolBps: [0],
      },
    ],
    type: "legacy",
  }),
);

// 2. Agent asks; a new seller needs the owner's approval; the agent asks again.
const resourceHash = keccak256(toBytes(`GET ${url}`));
async function authorize() {
  const validBefore = (await pub.getBlock()).timestamp + 300n;
  const r = await send(
    await agent.writeContract({
      ...v,
      functionName: "authorize",
      args: [1n, seller, amount, keccak256(toBytes(origin)), resourceHash, validBefore],
      type: "legacy",
    }),
  );
  return { validBefore, events: parseEventLogs({ abi: quvaVaultAbi, logs: r.logs }) };
}
const first = await authorize();
const request = first.events.find((e) => e.eventName === "ApprovalRequested");
if (!request) throw new Error(`expected ApprovalRequested, got ${first.events.map((e) => e.eventName).join(",")}`);
await send(await owner.writeContract({ ...v, functionName: "approve", args: [(request.args as { requestId: Hex }).requestId], type: "legacy" }));
const second = await authorize();
const authorized = second.events.find((e) => e.eventName === "PaymentAuthorized");
if (!authorized) throw new Error(`expected PaymentAuthorized, got ${second.events.map((e) => e.eventName).join(",")}`);
const paymentId = (authorized.args as { paymentId: Hex }).paymentId;
console.log(`authorized ${paymentId}`);

// 3. What the seller's 402 asks for, and the vault's payment against it.
const requirements = {
  scheme: "exact",
  network: `eip155:${aevumLocal.id}`,
  asset: d.usdc,
  amount: amount.toString(),
  payTo: seller,
  maxTimeoutSeconds: 300,
  extra: { name: "tUSD8", version: "2" },
};
const paymentPayload = {
  x402Version: 2,
  resource: { url },
  accepted: requirements,
  payload: {
    authorization: {
      from: v.address,
      to: seller,
      value: amount.toString(),
      validAfter: "0",
      validBefore: second.validBefore.toString(),
      nonce: paymentId,
    },
    signature: "0x01", // ERC-1271: the vault checks the digest and ignores these bytes.
  },
};
const sellerBefore = await tusd8(seller);
for (const step of ["verify", "settle"]) {
  const res = await fetch(`${facilitatorUrl}/${step}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements: requirements }),
  });
  console.log(step, res.status, await res.text());
}

// 4. Book it.
await send(await agent.writeContract({ ...v, functionName: "settle", args: [paymentId], type: "legacy" }));
const [, , , , , status] = await pub.readContract({ ...v, functionName: "payments", args: [paymentId] });
console.log(`seller +${(await tusd8(seller)) - sellerBefore} (6 dp), payment status ${status} (2 = Settled)`);
