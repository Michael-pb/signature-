import hardhatToolboxViemPlugin from "@nomicfoundation/hardhat-toolbox-viem";
import { defineConfig } from "hardhat/config";

// X Layer testnet, confirmed 2026-11-11 against OKX docs and a live eth_chainId.
// https://web3.okx.com/xlayer/docs/developer/build-on-xlayer/network-information
// Chain ID 1952 (0x7a0). Native token OKB. OP Stack.
// No accounts are configured. This network cannot send transactions from this repo.
const XLAYER_TESTNET_RPC_URL = "https://testrpc.xlayer.tech/terigon";
const XLAYER_TESTNET_CHAIN_ID = 1952;

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin],
  solidity: {
    profiles: {
      default: {
        version: "0.8.34",
      },
      production: {
        version: "0.8.34",
        settings: {
          optimizer: {
            enabled: true,
            runs: 200,
          },
        },
      },
    },
  },
  networks: {
    hardhatMainnet: {
      type: "edr-simulated",
      chainType: "l1",
    },
    hardhatOp: {
      type: "edr-simulated",
      chainType: "op",
    },
    xlayerTestnet: {
      type: "http",
      chainType: "op",
      url: XLAYER_TESTNET_RPC_URL,
      chainId: XLAYER_TESTNET_CHAIN_ID,
      accounts: [],
    },
  },
});
