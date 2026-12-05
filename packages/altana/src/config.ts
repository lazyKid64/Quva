// Altana settings from the environment, and the pinned Celo token addresses (6-decimal tokens only, never the
// 18-decimal fee-currency adapters).
import { createPublicClient, http, isHex, type Address, type Hex, type PublicClient } from "viem";
import { createClient, CELO, CELO_SEPOLIA, type NetworkConfig } from "@altananetwork/sdk";

export interface AltanaNetwork {
  name: "celo-sepolia" | "celo";
  config: NetworkConfig;
  /** CAIP-2 id used in x402 requirements. */
  caip2: string;
  usdc: Address;
  /** x402 facilitator run by Celo. */
  facilitatorUrl: string;
}

export const ALTANA_NETWORKS: Record<AltanaNetwork["name"], AltanaNetwork> = {
  "celo-sepolia": {
    name: "celo-sepolia",
    config: CELO_SEPOLIA,
    caip2: "eip155:11142220",
    usdc: "0x01C5C0122039549AD1493B8220cABEdD739BC44E",
    facilitatorUrl: "https://api.x402.sepolia.celo.org",
  },
  celo: {
    name: "celo",
    config: CELO,
    caip2: "eip155:42220",
    usdc: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
    facilitatorUrl: "https://api.x402.celo.org",
  },
};

export const USDC_DECIMALS = 6;

export interface AltanaEnv {
  network: AltanaNetwork;
  appCode?: string;
  sessionFile: string;
  policyFile: string;
  stateFile: string;
}

/** Settings every Altana process shares. Throws with a clear message on a bad value. */
export function loadAltanaEnv(env: NodeJS.ProcessEnv = process.env): AltanaEnv {
  const name = env.ALTANA_NETWORK || "celo-sepolia";
  if (name !== "celo-sepolia" && name !== "celo") throw new Error("ALTANA_NETWORK must be celo-sepolia or celo");
  return {
    network: ALTANA_NETWORKS[name],
    appCode: env.ALTANA_APP_CODE || undefined,
    sessionFile: env.ALTANA_SESSION_FILE || ".quva/altana-session.json",
    policyFile: env.ALTANA_POLICY_FILE || ".quva/altana-policy.json",
    stateFile: env.ALTANA_STATE_FILE || ".quva/altana-state.json",
  };
}

/** A 32-byte private key from the environment. */
export function keyFromEnv(name: string, env: NodeJS.ProcessEnv = process.env): Hex {
  const value = env[name];
  if (!value) throw new Error(`Set ${name} in .env`);
  if (!isHex(value) || value.length !== 66) throw new Error(`${name} must be a 32-byte 0x private key`);
  return value;
}

/** The Altana client for the configured network. Every execute carries the ERC-8021 tag `altana,<appCode>`. */
export function altanaClient(cfg: AltanaEnv) {
  return createClient({
    chains: [cfg.network.config],
    appCode: cfg.appCode,
    agentIdentity: { name: "Quva agent", description: "Pays x402 sellers within the owner's Quva rules." },
  });
}

export function publicClientFor(cfg: AltanaEnv): PublicClient {
  return createPublicClient({ chain: cfg.network.config.chain, transport: http(cfg.network.config.publicRpcUrl) });
}
