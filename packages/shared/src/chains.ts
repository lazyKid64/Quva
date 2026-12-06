// Aevum chain configs and explorer links. Values from QDay's aevum-starter-kit
// (https://github.com/qday-io/aevum-starter-kit, packages/aevum/src/chain.ts), MIT License,
// Copyright (c) 2026 PQA Labs.
import { defineChain, type Chain } from "viem";

const EXPLORER = "https://explorer-test.qday.info";

/**
 * QDay Aevum testnet. Shanghai EVM, eth_getLogs limited to 1,000 blocks (use getLogsChunked),
 * HTTPS RPC only (poll, no WebSocket), legacy transactions for scripts.
 */
export const aevum: Chain = defineChain({
  id: 44005,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc-test.qday.info"] } },
  blockExplorers: { default: { name: "Aevum Explorer", url: EXPLORER } },
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
  testnet: true,
});

/**
 * Local anvil fork of Aevum (`pnpm local:up`). Same state and tUSD8, its own chain id so signatures
 * made here are not valid on Aevum, and port 8555 so wallets keep it apart from other local chains.
 */
export const aevumLocal: Chain = defineChain({
  ...aevum,
  id: 440050,
  name: "Aevum fork (local)",
  rpcUrls: { default: { http: ["http://127.0.0.1:8555"] } },
  blockExplorers: undefined,
});

export type QuvaChainName = "aevum" | "local";

export const quvaChains: Record<QuvaChainName, Chain> = { aevum, local: aevumLocal };

/** Explorer link for a transaction, or undefined on the local fork. */
export function txUrl(chainId: number, hash: string): string | undefined {
  return chainId === aevum.id ? `${EXPLORER}/tx/${hash}` : undefined;
}

/** Explorer link for an address, or undefined on the local fork. */
export function addressUrl(chainId: number, address: string): string | undefined {
  return chainId === aevum.id ? `${EXPLORER}/address/${address}` : undefined;
}
