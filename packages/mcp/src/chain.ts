import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  parseEventLogs,
  toBytes,
  toHex,
  zeroAddress,
  getAddress,
  type Address,
  type Hex,
} from "viem";
import { nonceManager, privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import {
  authCaptureEscrowAbi,
  deployments,
  quvaVaultAbi,
  Outcome,
  type AuthorizeResult,
  type EscrowTerms,
} from "shared";
import type { Config } from "./config.js";

export type Chain = ReturnType<typeof createChain>;

export function createChain(config: Config) {
  const account = privateKeyToAccount(config.agentKey, { nonceManager });
  const publicClient = createPublicClient({ chain: baseSepolia, transport: http(config.rpc) });
  const walletClient = createWalletClient({ chain: baseSepolia, transport: http(config.rpc), account });
  const vault = { address: config.vault, abi: quvaVaultAbi } as const;
  const deployment = deployments.baseSepolia;

  // One queue per task: authorize and flagDispute calls are sent one at a time, so nonces never collide.
  let queue: Promise<unknown> = Promise.resolve();
  function enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = queue.then(job, job);
    queue = run.catch(() => undefined);
    return run;
  }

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
   * The task's sellers as added at creation. From the indexer when one is configured (RPCs such as free Alchemy
   * cap eth_getLogs at a few blocks); otherwise from the vault's TaskSellerAdded logs.
   */
  async function candidateSellers(): Promise<{ origin: string; seller: Address }[]> {
    if (config.indexerUrl) {
      const res = await fetch(`${config.indexerUrl}/tasks?vault=${config.vault}`);
      if (res.ok) {
        const tasks = (await res.json()) as { taskId: string; sellers: { seller: Address; origin: string }[] }[];
        const task = tasks.find((t) => t.taskId === config.taskId.toString());
        if (task) return task.sellers.map((s) => ({ seller: s.seller, origin: s.origin }));
      }
    }
    const logs = await publicClient.getContractEvents({
      ...vault,
      eventName: "TaskSellerAdded",
      args: { taskId: config.taskId },
      fromBlock: BigInt(deployment.deployBlock),
      toBlock: "latest",
    });
    return logs.flatMap((log) =>
      log.args.seller && log.args.origin !== undefined ? [{ seller: log.args.seller, origin: log.args.origin }] : [],
    );
  }

  /**
   * Simulates authorize (or authorizeEscrow, when `terms` are given for auth-capture), then always sends it (so
   * blocked attempts are logged onchain) and reads the outcome.
   */
  function authorize(args: {
    seller: Address;
    amount: bigint;
    originHash: Hex;
    resourceHash: Hex;
    validBefore: bigint;
    terms?: EscrowTerms;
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
      // Reverts (not the task's agent, bad validBefore or escrow terms) surface here before anything is sent.
      let txHash: Hex;
      if (args.terms) {
        const { request } = await publicClient.simulateContract({
          ...vault,
          functionName: "authorizeEscrow",
          args: [...params, args.terms],
          account,
        });
        txHash = await walletClient.writeContract(request);
      } else {
        const { request } = await publicClient.simulateContract({ ...vault, functionName: "authorize", args: params, account });
        txHash = await walletClient.writeContract(request);
      }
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

  /**
   * For an auth-capture payment: the PaymentInfo salt the vault committed to and the ERC-3009 nonce it approved
   * (the escrow's hash of that PaymentInfo with the payer zeroed).
   */
  async function escrowNonce(paymentId: Hex): Promise<{ salt: Hex; nonce: Hex }> {
    const info = await publicClient.readContract({ ...vault, functionName: "paymentInfo", args: [paymentId] });
    const nonce = await publicClient.readContract({
      address: deployment.authCaptureEscrow,
      abi: authCaptureEscrowAbi,
      functionName: "getHash",
      args: [{ ...info, payer: zeroAddress }],
    });
    return { salt: toHex(info.salt, { size: 32 }), nonce };
  }

  function flagDispute(paymentId: Hex, reason: string): Promise<Hex> {
    return enqueue(async () => {
      const { request } = await publicClient.simulateContract({
        ...vault,
        functionName: "flagDispute",
        args: [paymentId, keccak256(toBytes(reason))],
        account,
      });
      const txHash = await walletClient.writeContract(request);
      await publicClient.waitForTransactionReceipt({ hash: txHash, confirmations: 1 });
      return txHash;
    });
  }

  return { publicClient, vault, deployment, account, allowedSellers, authorize, escrowNonce, flagDispute };
}
