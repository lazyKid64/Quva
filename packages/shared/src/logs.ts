// Adapted from QDay's aevum-starter-kit (https://github.com/qday-io/aevum-starter-kit,
// packages/aevum/src/logs.ts), MIT License, Copyright (c) 2026 PQA Labs.
import type { AbiEvent, Address, GetLogsReturnType, PublicClient } from "viem";

/** Largest block range one eth_getLogs call may cover on Aevum. */
export const MAX_LOG_RANGE = 1000n;

/** eth_getLogs over any range, split into requests of at most 1,000 blocks, one after another. */
export async function getLogsChunked<E extends AbiEvent>(
  client: PublicClient,
  args: { address: Address | Address[]; event: E; fromBlock: bigint; toBlock?: bigint },
): Promise<GetLogsReturnType<E>> {
  const end = args.toBlock ?? (await client.getBlockNumber());
  const out: unknown[] = [];
  for (let start = args.fromBlock; start <= end; start += MAX_LOG_RANGE) {
    const stop = start + MAX_LOG_RANGE - 1n > end ? end : start + MAX_LOG_RANGE - 1n;
    out.push(...(await client.getLogs({ address: args.address, event: args.event, fromBlock: start, toBlock: stop })));
  }
  return out as GetLogsReturnType<E>;
}
