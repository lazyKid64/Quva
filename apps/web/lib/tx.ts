"use client";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Abi, Address } from "viem";
import { useConfig, useConnection } from "wagmi";
import { baseSepolia } from "wagmi/chains";
import { sendCalls, switchChain, waitForCallsStatus, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { paymasterUrl } from "./chain";
import { useDemo } from "./demo";

export interface Call {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
}

/**
 * Sends one or more contract calls. Base Account uses EIP-5792 wallet_sendCalls (one prompt, atomic), with the
 * paymaster capability when NEXT_PUBLIC_PAYMASTER_URL is set. Other wallets (MetaMask) send one transaction per
 * call, in order, each confirmed before the next.
 */
export function useTx() {
  const config = useConfig();
  const { connector, chainId } = useConnection();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const demo = useDemo();

  async function send(calls: Call[]): Promise<boolean> {
    if (demo) {
      setError("This is a demo, so nothing was sent. Connect your wallet and create a vault to do this for real.");
      return false;
    }
    setPending(true);
    setError(null);
    try {
      if (connector?.id === "baseAccount") {
        const { id } = await sendCalls(config, {
          calls: calls.map((c) => ({ to: c.address, abi: c.abi, functionName: c.functionName, args: c.args })) as never,
          capabilities: paymasterUrl ? { paymasterService: { url: paymasterUrl } } : undefined,
        });
        const result = await waitForCallsStatus(config, { id, timeout: 120_000 });
        if (result.status !== "success") throw new Error("The transaction failed onchain.");
      } else {
        if (chainId !== baseSepolia.id) await switchChain(config, { chainId: baseSepolia.id });
        for (const c of calls) {
          const hash = await writeContract(config, c as never);
          const receipt = await waitForTransactionReceipt(config, { hash, timeout: 120_000 });
          if (receipt.status !== "success") throw new Error("The transaction failed onchain.");
        }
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

  return { send, pending, error };
}
