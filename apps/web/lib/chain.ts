import { aevum, aevumLocal, addressUrl, txUrl } from "shared";
import type { Address, Hex } from "viem";

/** Aevum testnet, or the local fork when NEXT_PUBLIC_QUVA_CHAIN=local. */
export const chain = process.env.NEXT_PUBLIC_QUVA_CHAIN === "local" ? aevumLocal : aevum;
export const network = `eip155:${chain.id}` as const;
export const factoryAddress = process.env.NEXT_PUBLIC_FACTORY_ADDRESS as Address;
export const tokenAddress = process.env.NEXT_PUBLIC_TUSD8_ADDRESS as Address;
export const indexerUrl = process.env.NEXT_PUBLIC_INDEXER_URL || "http://localhost:42069";

/** Explorer links exist on Aevum only; on the local fork these return undefined and the hash is shown as text. */
export const txLink = (hash: string) => txUrl(chain.id, hash as Hex);
export const addressLink = (address: string) => addressUrl(chain.id, address as Address);
export const short = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;
