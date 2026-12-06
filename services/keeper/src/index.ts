// Keeper (SPEC 8): every 30 s, settles used payments, releases expired ones and executes due rule changes.
// Correctness never depends on it; anyone can make these calls.
import { createPublicClient, createWalletClient, http, isAddress, isHex, type Hex } from "viem";
import { nonceManager, privateKeyToAccount } from "viem/accounts";
import { aevum, aevumLocal, quvaVaultAbi, usdcAbi } from "shared";

try {
  process.loadEnvFile("../../.env");
} catch {
  // Use the process environment.
}

const INTERVAL_MS = 30_000;
const { QUVA_CHAIN, AEVUM_RPC, KEEPER_KEY: key, TUSD8_ADDRESS: token } = process.env;
const chain = QUVA_CHAIN === "local" ? aevumLocal : aevum;
const rpc = chain === aevumLocal ? aevumLocal.rpcUrls.default.http[0] : AEVUM_RPC;
const indexer = process.env.QUVA_INDEXER_URL || process.env.NEXT_PUBLIC_INDEXER_URL;
if (!rpc || !indexer || !key || !isHex(key) || key.length !== 66 || !token || !isAddress(token)) {
  console.error("keeper: set QUVA_CHAIN, AEVUM_RPC, QUVA_INDEXER_URL, TUSD8_ADDRESS and KEEPER_KEY (a 32-byte 0x key) in .env");
  process.exit(1);
}

const account = privateKeyToAccount(key, { nonceManager });
const publicClient = createPublicClient({ chain, transport: http(rpc) });
const walletClient = createWalletClient({ chain, transport: http(rpc), account });

interface OpenPayment {
  vault: Hex;
  paymentId: Hex;
  validBefore: string;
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
async function send(label: string, vault: Hex, functionName: "settle" | "release" | "executeChange", arg: Hex | bigint) {
  try {
    const { request } = await publicClient.simulateContract({
      address: vault,
      abi: quvaVaultAbi,
      functionName,
      args: [arg] as never,
      account,
    });
    // Aevum takes legacy (type 0) transactions.
    const hash = await walletClient.writeContract({ ...request, type: "legacy" } as never);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    log(`${label} ${receipt.status} tx=${hash}`);
  } catch (err) {
    const message = err instanceof Error ? err.message.split("\n")[0] : String(err);
    log(`${label} skipped: ${message}`);
  }
}

async function tick() {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const [payments, changes] = await Promise.all([
    get<OpenPayment[]>("/payments/open"),
    get<PendingChange[]>("/changes/pending?due=1"),
  ]);
  for (const p of payments) {
    const used = await publicClient.readContract({
      address: token as Hex,
      abi: usdcAbi,
      functionName: "authorizationState",
      args: [p.vault, p.paymentId],
    });
    if (used) await send(`settle vault=${p.vault} payment=${p.paymentId}`, p.vault, "settle", p.paymentId);
    else if (now >= BigInt(p.validBefore)) {
      await send(`release vault=${p.vault} payment=${p.paymentId}`, p.vault, "release", p.paymentId);
    }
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
