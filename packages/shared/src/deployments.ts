import type { Address } from "viem";

export interface Deployment {
  chainId: number;
  /** The payment token (tUSD8). Named `usdc` to match the contracts' getter. */
  usdc: Address;
  factory: Address;
  implementation: Address;
  deployBlock: number;
  /** The ERC-8004 Identity Registry (SPEC 12), once deployed. */
  identityRegistry?: Address;
}
