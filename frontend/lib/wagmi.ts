import { injected } from "@wagmi/connectors";
import { createConfig, http } from "wagmi";

import {
  xLayerTestnet,
  hardhatLocal,
  supportedChains,
} from "./xlayer-testnet";
import { xLayerMainnet } from "./xlayer-mainnet";

export const allConfiguredChains = [
  ...supportedChains,
  xLayerMainnet,
] as const;

export const wagmiConfig = createConfig({
  chains: allConfiguredChains,
  connectors: [injected()],
  transports: {
    [xLayerTestnet.id]: http(xLayerTestnet.rpcUrls.default.http[0]),
    [hardhatLocal.id]: http(hardhatLocal.rpcUrls.default.http[0]),
    [xLayerMainnet.id]: http(xLayerMainnet.rpcUrls.default.http[0]),
  },
  ssr: true,
  multiInjectedProviderDiscovery: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
