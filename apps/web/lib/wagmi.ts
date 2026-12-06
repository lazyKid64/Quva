import { createConfig, http } from "wagmi";
import { baseSepolia } from "wagmi/chains";
import { baseAccount } from "wagmi/connectors/baseAccount";
import { injected } from "wagmi/connectors/injected";

export const config = createConfig({
  chains: [baseSepolia],
  // Base Account is the owner wallet (SPEC). MetaMask is a second option for testing: a plain key, no passkey.
  connectors: [baseAccount({ appName: "Quva", appLogoUrl: null }), injected({ target: "metaMask" })],
  transports: { [baseSepolia.id]: http() },
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof config;
  }
}
