"use client";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Abi, Address, Hex } from "viem";
import { useConfig, useConnection } from "wagmi";
import { switchChain, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { chain } from "./chain";
import { useDemo } from "./demo";

export interface Call {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
}

/**
 * Sends one or more contract calls from MetaMask: one legacy transaction per call (Aevum takes type 0), in order,
 * each confirmed before the next. `hashes` holds the hashes sent so far, so pages can link them.
 */
export function useTx() {
  const config = useConfig();
  const { chainId } = useConnection();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hashes, setHashes] = useState<Hex[]>([]);
  const demo = useDemo();

  async function send(calls: Call[]): Promise<boolean> {
    if (demo) {
      setError("This is a demo, so nothing was sent. Connect your wallet and create a vault to do this for real.");
      return false;
    }
    setPending(true);
    setError(null);
    setHashes([]);
    try {
      if (chainId !== chain.id) await switchChain(config, { chainId: chain.id });
      for (const c of calls) {
        const hash = await writeContract(config, { ...c, type: "legacy" } as never);
        setHashes((h) => [...h, hash]);
        const receipt = await waitForTransactionReceipt(config, { hash, timeout: 120_000 });
        if (receipt.status !== "success") throw new Error("The transaction failed onchain.");
      }
      await queryClient.invalidateQueries();
      return true;
    } catch (err) {
      setError(err instanceof Error ? (err as { shortMessage?: string }).shortMessage ?? err.message : String(err));
      return false;
    } finally {
      setPending(false);
    }
  }

  return { send, pending, error, hashes };
}
