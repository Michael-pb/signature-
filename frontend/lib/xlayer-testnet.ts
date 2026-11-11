import { defineChain } from "viem";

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
