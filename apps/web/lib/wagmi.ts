import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors/injected";
import { chain } from "./chain";

export const config = createConfig({
  chains: [chain],
  // MetaMask is the owner wallet (SPEC 10).
  connectors: [injected({ target: "metaMask" })],
  // Only this one. Auto-discovery would add the browser's MetaMask a second time.
  multiInjectedProviderDiscovery: false,
  transports: { [chain.id]: http(chain.rpcUrls.default.http[0]) },
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof config;
  }
}
