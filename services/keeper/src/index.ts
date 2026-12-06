// Keeper: every 30 s, settles used payments, releases expired ones, reclaims escrow past its capture deadline
// and executes due rule changes.
// Correctness never depends on it; anyone can make these calls.
import { createPublicClient, createWalletClient, http, isHex, type Hex } from "viem";
import { nonceManager, privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { authCaptureEscrowAbi, deployments, quvaVaultAbi, usdcAbi } from "shared";

try {
  process.loadEnvFile("../../.env");
} catch {
  // Use the process environment.
}

const INTERVAL_MS = 30_000;
const { BASE_SEPOLIA_RPC: rpc, KEEPER_KEY: key } = process.env;
const indexer = process.env.QUVA_INDEXER_URL || process.env.NEXT_PUBLIC_INDEXER_URL;
if (!rpc || !indexer || !key || !isHex(key) || key.length !== 66) {
  console.error("keeper: set BASE_SEPOLIA_RPC, QUVA_INDEXER_URL and KEEPER_KEY (a 32-byte 0x key) in .env");
  process.exit(1);
}

const account = privateKeyToAccount(key, { nonceManager });
const publicClient = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
const walletClient = createWalletClient({ chain: baseSepolia, transport: http(rpc), account });
const usdc = deployments.baseSepolia.usdc;

interface OpenPayment {
  vault: Hex;
  paymentId: Hex;
  validBefore: string;
  /** Set for auth-capture payments. */
  operator: Hex | null;
}
interface PendingChange {
  vault: Hex;
  changeId: string;
}

const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

async function get<T>(path: string): Promise<T> {
  const res = await fetch(new URL(path, indexer));
  if (!res.ok) throw new Error(`indexer ${path} returned ${res.status}`);
  return (await res.json()) as T;
}

/** Simulates then sends one vault call, waiting for it, so transactions go out one at a time. */
async function send(label: string, vault: Hex, functionName: "settle" | "release" | "reclaim" | "executeChange", arg: Hex | bigint) {
  try {
    const { request } = await publicClient.simulateContract({
      address: vault,
      abi: quvaVaultAbi,
      functionName,
      args: [arg] as never,
      account,
    });
    const hash = await walletClient.writeContract(request);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    log(`${label} ${receipt.status} tx=${hash}`);
  } catch (err) {
    const message = err instanceof Error ? err.message.split("\n")[0] : String(err);
    log(`${label} skipped: ${message}`);
  }
}

/** Whether the escrow collected an auth-capture payment (the vault's settle condition for that scheme). */
async function collected(p: OpenPayment): Promise<boolean> {
  const info = await publicClient.readContract({
    address: p.vault,
    abi: quvaVaultAbi,
    functionName: "paymentInfo",
    args: [p.paymentId],
  });
  const escrow = deployments.baseSepolia.authCaptureEscrow;
  const hash = await publicClient.readContract({ address: escrow, abi: authCaptureEscrowAbi, functionName: "getHash", args: [info] });
  const [hasCollected] = await publicClient.readContract({
    address: escrow,
    abi: authCaptureEscrowAbi,
    functionName: "paymentState",
    args: [hash],
  });
  return hasCollected;
}

async function tick() {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const [payments, escrowed, changes] = await Promise.all([
    get<OpenPayment[]>("/payments/open"),
    get<OpenPayment[]>("/payments/escrowed"),
    get<PendingChange[]>("/changes/pending?due=1"),
  ]);
  for (const p of payments) {
    const used = p.operator ? await collected(p) : await publicClient.readContract({
      address: usdc,
      abi: usdcAbi,
      functionName: "authorizationState",
      args: [p.vault, p.paymentId],
    });
    if (used) await send(`settle vault=${p.vault} payment=${p.paymentId}`, p.vault, "settle", p.paymentId);
    else if (now >= BigInt(p.validBefore)) {
      await send(`release vault=${p.vault} payment=${p.paymentId}`, p.vault, "release", p.paymentId);
    }
  }
  for (const p of escrowed) {
    await send(`reclaim vault=${p.vault} payment=${p.paymentId}`, p.vault, "reclaim", p.paymentId);
  }
  for (const c of changes) {
    await send(`executeChange vault=${c.vault} change=${c.changeId}`, c.vault, "executeChange", BigInt(c.changeId));
  }
}

log(`keeper started as ${account.address}, indexer ${indexer}`);
for (;;) {
  await tick().catch((err) => log(`tick failed: ${err instanceof Error ? err.message : String(err)}`));
  await new Promise((r) => setTimeout(r, INTERVAL_MS));
}
