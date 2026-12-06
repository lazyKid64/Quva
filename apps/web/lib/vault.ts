"use client";
import { useConnection, useReadContract } from "wagmi";
import { quvaVaultAbi, usdcAbi } from "shared";
import type { Address } from "viem";
import { tokenAddress } from "./chain";
import { DEMO_BALANCE, DEMO_CONFIG, DEMO_RESERVED, demoTaskOnchain, useDemo } from "./demo";
import { useVaults } from "./indexer";

/** The connected owner's vault (their first one), from the indexer. */
export function useMyVault() {
  const { address, isConnected } = useConnection();
  const vaults = useVaults(address);
  const vault = vaults.data?.[0]?.id as Address | undefined;
  return { owner: address, isConnected, vault, loading: vaults.isLoading, error: vaults.error };
}

export function useVaultBalance(vault: Address | undefined) {
  const demo = useDemo();
  const read = useReadContract({
    address: tokenAddress,
    abi: usdcAbi,
    functionName: "balanceOf",
    args: vault ? [vault] : undefined,
    query: { enabled: !!vault && !demo, refetchInterval: 5_000 },
  });
  return demo ? { ...read, data: DEMO_BALANCE } : read;
}

export function useVaultConfig(vault: Address | undefined) {
  const demo = useDemo();
  const read = useReadContract({
    address: vault,
    abi: quvaVaultAbi,
    functionName: "config",
    query: { enabled: !!vault && !demo, refetchInterval: 10_000 },
  });
  return demo ? { ...read, data: DEMO_CONFIG } : read;
}

export function useTotalReserved(vault: Address | undefined) {
  const demo = useDemo();
  const read = useReadContract({
    address: vault,
    abi: quvaVaultAbi,
    functionName: "totalReserved",
    query: { enabled: !!vault && !demo, refetchInterval: 5_000 },
  });
  return demo ? { ...read, data: DEMO_RESERVED } : read;
}

/** A task as the vault stores it: (agentId, budget, spent, reserved, expiry, ...). */
export function useTaskOnchain(vault: Address, taskId: bigint) {
  const demo = useDemo();
  const read = useReadContract({
    address: vault,
    abi: quvaVaultAbi,
    functionName: "tasks",
    args: [taskId],
    query: { enabled: !demo, refetchInterval: 5_000 },
  });
  return demo ? { ...read, data: demoTaskOnchain(taskId) } : read;
}
