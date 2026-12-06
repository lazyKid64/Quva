import {
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  keccak256,
  parseEventLogs,
  toBytes,
  type Address,
  type Hex,
} from "viem";
import { nonceManager, privateKeyToAccount } from "viem/accounts";
import { aevum, aevumLocal, MAX_LOG_RANGE, Outcome, quvaVaultAbi, type AuthorizeResult } from "../../shared/src/index.js";
import type { Config } from "./config.js";

export type Chain = ReturnType<typeof createChain>;

/** How far back (in 1,000-block chunks) to look for the task's sellers when no indexer is configured. */
const MAX_LOOKBACK_CHUNKS = 500n;

export function createChain(config: Config) {
  const chain = config.chain === "local" ? aevumLocal : aevum;
  const account = privateKeyToAccount(config.agentKey, { nonceManager });
  const publicClient = createPublicClient({ chain, transport: http(config.rpc) });
  const walletClient = createWalletClient({ chain, transport: http(config.rpc), account });
  const vault = { address: config.vault, abi: quvaVaultAbi } as const;
  const network = `eip155:${chain.id}` as const;

  // One queue per task: authorize and flagDispute calls are sent one at a time, so nonces never collide.
  let queue: Promise<unknown> = Promise.resolve();
  function enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = queue.then(job, job);
    queue = run.catch(() => undefined);
    return run;
  }

  /** The payment token (tUSD8), read from the vault. */
  let token: Promise<Address> | undefined;
  const tokenAddress = () => (token ??= publicClient.readContract({ ...vault, functionName: "usdc" }));

  /** Sellers on this task that are still allowed, with their origin. Several sellers may share one origin. */
  async function allowedSellers(): Promise<{ origin: string; seller: Address }[]> {
    const result: { origin: string; seller: Address }[] = [];
    for (const { seller, origin } of await candidateSellers()) {
      // The vault is the source of truth: a candidate counts only if it is allowed onchain for this origin.
      const ts = await publicClient.readContract({
        ...vault,
        functionName: "taskSeller",
        args: [config.taskId, seller],
      });
      if (ts.allowed && ts.originHash === keccak256(toBytes(origin))) result.push({ origin, seller: getAddress(seller) });
    }
    return result;
  }

  /**
   * The task's sellers as added at creation. From the indexer when one is configured; otherwise from the vault's
   * TaskSellerAdded logs, searched backwards from the latest block in 1,000-block chunks (Aevum's eth_getLogs
   * limit). All of a task's sellers are added in its createTask transaction, so the first hit is the full list.
   */
  let fromLogs: { origin: string; seller: Address }[] | undefined;
  async function candidateSellers(): Promise<{ origin: string; seller: Address }[]> {
    if (config.indexerUrl) {
      const res = await fetch(`${config.indexerUrl}/tasks?vault=${config.vault}`).catch(() => undefined);
      if (res?.ok) {
        const tasks = (await res.json()) as { taskId: string; sellers: { seller: Address; origin: string }[] }[];
        const task = tasks.find((t) => t.taskId === config.taskId.toString());
        if (task) return task.sellers.map((s) => ({ seller: s.seller, origin: s.origin }));
      }
    }
    if (fromLogs) return fromLogs;
    let to = await publicClient.getBlockNumber();
    for (let i = 0n; i < MAX_LOOKBACK_CHUNKS; i++) {
      const from = to >= MAX_LOG_RANGE ? to - MAX_LOG_RANGE + 1n : 0n;
      const logs = await publicClient.getContractEvents({
        ...vault,
        eventName: "TaskSellerAdded",
        args: { taskId: config.taskId },
        fromBlock: from,
        toBlock: to,
      });
      if (logs.length > 0) {
        fromLogs = logs.flatMap((log) =>
          log.args.seller && log.args.origin !== undefined ? [{ seller: log.args.seller, origin: log.args.origin }] : [],
        );
        return fromLogs;
      }
      if (from === 0n) break;
      to = from - 1n;
    }
    return [];
  }

  /** Simulates authorize, then always sends it (so blocked attempts are logged onchain) and reads the outcome. */
  function authorize(args: {
    seller: Address;
    amount: bigint;
    originHash: Hex;
    resourceHash: Hex;
    validBefore: bigint;
  }): Promise<AuthorizeResult & { txHash: Hex; expiresAt?: bigint }> {
    return enqueue(async () => {
      const params = [
        config.taskId,
        args.seller,
        args.amount,
        args.originHash,
        args.resourceHash,
        args.validBefore,
      ] as const;
      // Reverts (not the task's agent, bad validBefore) surface here before anything is sent.
      const { request } = await publicClient.simulateContract({ ...vault, functionName: "authorize", args: params, account });
      // Aevum takes legacy (type 0) transactions.
      const txHash = await walletClient.writeContract({ ...request, type: "legacy" } as never);
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, confirmations: 1 });
      if (receipt.status !== "success") throw new Error(`authorize transaction ${txHash} reverted`);
      return { ...decodeOutcome(receipt.logs), txHash };
    });
  }

  function decodeOutcome(logs: Parameters<typeof parseEventLogs>[0]["logs"]): AuthorizeResult & { expiresAt?: bigint } {
    const events = parseEventLogs({ abi: quvaVaultAbi, logs });
    const zero = `0x${"0".repeat(64)}` as Hex;
    for (const e of events) {
      if (e.address.toLowerCase() !== config.vault.toLowerCase()) continue;
      if (e.eventName === "PaymentAuthorized") {
        return { outcome: Outcome.Authorized, code: 0, paymentId: e.args.paymentId, requestId: zero };
      }
      if (e.eventName === "PaymentBlocked") {
        return { outcome: Outcome.Blocked, code: e.args.code, paymentId: zero, requestId: zero };
      }
      if (e.eventName === "ApprovalRequested") {
        return {
          outcome: Outcome.NeedsApproval,
          code: e.args.reasonMask,
          paymentId: zero,
          requestId: e.args.requestId,
          expiresAt: e.args.expiresAt,
        };
      }
    }
    throw new Error("authorize receipt had no outcome event");
  }

  function flagDispute(paymentId: Hex, reason: string): Promise<Hex> {
    return enqueue(async () => {
      const { request } = await publicClient.simulateContract({
        ...vault,
        functionName: "flagDispute",
        args: [paymentId, keccak256(toBytes(reason))],
        account,
      });
      const txHash = await walletClient.writeContract({ ...request, type: "legacy" } as never);
      await publicClient.waitForTransactionReceipt({ hash: txHash, confirmations: 1 });
      return txHash;
    });
  }

  return { publicClient, vault, network, account, tokenAddress, allowedSellers, authorize, flagDispute };
}
