import { defineChain, type Chain } from "viem";

/**
 * X Layer testnet as published by OKX.
 * https://web3.okx.com/xlayer/docs/developer/build-on-xlayer/network-information
 *
 * Checked 2026-11-11: eth_chainId on both official RPC URLs returned 0x7a0 (1952).
 * Backup RPC: https://xlayertestrpc.okx.com/terigon
 *
 * viem's built-in `xLayerTestnet` now uses chain id 1952, but it is still named
 * "X1 Testnet" and points at an older RPC host and explorer. This definition
 * follows the current OKX page instead of that built-in object.
 *
 * Mainnet (chain id 196) is intentionally absent.
 */
export const xLayerTestnet = defineChain({
  id: 1952,
  name: "X Layer Testnet",
  nativeCurrency: {
    decimals: 18,
    name: "OKB",
    symbol: "OKB",
  },
  rpcUrls: {
    default: {
      http: ["https://testrpc.xlayer.tech/terigon"],
    },
  },
  blockExplorers: {
    default: {
      name: "OKX X Layer Testnet Explorer",
      url: "https://www.okx.com/web3/explorer/xlayer-test",
    },
  },
  testnet: true,
});

/**
 * Local Hardhat development network (Chain ID 31337).
 * Allows safe local integration testing with a running Hardhat node.
 * Active in the frontend only when NEXT_PUBLIC_ENABLE_LOCAL_NETWORK="true" or NEXT_PUBLIC_CHAIN_ID="31337".
 */
export const hardhatLocal = defineChain({
  id: 31337,
  name: "Hardhat Local",
  nativeCurrency: {
    decimals: 18,
    name: "OKB",
    symbol: "OKB",
  },
  rpcUrls: {
    default: {
      http: ["http://127.0.0.1:8545"],
    },
  },
  testnet: true,
});

export const isLocalNetworkEnabled: boolean =
  process.env.NEXT_PUBLIC_ENABLE_LOCAL_NETWORK === "true" ||
  process.env.NEXT_PUBLIC_CHAIN_ID === "31337";

/**
 * Public target network: ALWAYS X Layer Testnet (1952).
 * Ensures public-facing UI indicators, wallet connection metadata, and
 * external connectors strictly use HTTPS RPC endpoints.
 */
export const publicTargetChain: Chain = xLayerTestnet;
export const publicChains = [xLayerTestnet] as const;

/**
 * Primary target chain for backward compatibility.
 * Always resolves to X Layer Testnet (1952) rather than local dev network.
 */
export const targetChain: Chain = xLayerTestnet;

export const supportedChains = (
  isLocalNetworkEnabled ? [xLayerTestnet, hardhatLocal] : [xLayerTestnet]
) as readonly [Chain, ...Chain[]];

export function isSupportedChainId(chainId?: number): boolean {
  if (!chainId) return false;
  return supportedChains.some((c) => c.id === chainId);
}
