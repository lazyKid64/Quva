import type { Address } from "viem";
import baseSepolia from "../deployments/base-sepolia.json" with { type: "json" };

export interface Deployment {
  chainId: number;
  usdc: Address;
  factory: Address;
  implementation: Address;
  deployBlock: number;
  /** commerce-payments v1.1 AuthCaptureEscrow and its ERC-3009 collector (docs/AUTH_CAPTURE.md). */
  authCaptureEscrow: Address;
  erc3009Collector: Address;
}

export const deployments = {
  baseSepolia: baseSepolia as Deployment,
} as const;
