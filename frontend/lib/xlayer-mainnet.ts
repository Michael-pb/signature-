import { defineChain, createPublicClient, http, parseAbi, type Address } from "viem";

/**
 * X Layer Mainnet as published by OKX.
 * https://web3.okx.com/xlayer/docs/developer/build-on-xlayer/network-information
 * Chain ID: 196 (0xc4)
 * Native Token: OKB (18 decimals)
 */
export const xLayerMainnet = defineChain({
  id: 196,
  name: "X Layer Mainnet",
  nativeCurrency: {
    decimals: 18,
    name: "OKB",
    symbol: "OKB",
  },
  rpcUrls: {
    default: {
      http: ["https://rpc.xlayer.tech"],
    },
    public: {
      http: ["https://rpc.xlayer.tech"],
    },
  },
  blockExplorers: {
    default: {
      name: "OKX X Layer Explorer",
      url: "https://www.okx.com/web3/explorer/xlayer",
    },
  },
  testnet: false,
});

/** Target contract addresses on X Layer Mainnet. */
export const MAINNET_CONTRACTS = {
  LINGXI_PROCESSOR: "0xf70d324da8c1c4cb0de3ff147e53e7e9db543c4e" as Address,
  TRANSISTOR_PROXY: "0x92dfda52386386be40efd7becb545139372c7139" as Address,
  BEM_TOKEN: "0x60e62efa9405d6873c5deabd4e6cc91c25363952" as Address,
} as const;

/** Canonical publication protocol parameters. */
export const PUBLICATION_CONSTANTS = {
  CHAIN_ID: 196,
  BEM_PROTOCOL_FEE: 1_000_000n, // 0.01 BEM @ 8 decimals
  NAND_TOKEN_ID: 0n,
  NAND_GATE_COUNT: 2257n,
  TAPEOUT_FEE_WEI: 1_300_000_000_000_000n, // 0.0013 OKB
  PLAUSIBILITY_GAS_FLOOR: 3_100_000n,
  CONFIGURED_GAS_CEILING: 8_500_000n,
  PROVISIONAL_GAS_LIMIT: 4_000_000n,
  BUFFER_PERCENT: 15n, // +15%
  EXPECTED_CALLDATA_BYTES: 15_940,
  EXPECTED_CALLDATA_HEX_LENGTH: 31_882, // including 0x
} as const;

/** Checks whether a chain ID is X Layer Mainnet (196). */
export function isMainnetChainId(chainId?: number): boolean {
  return chainId === 196;
}

/** Dedicated public client for X Layer Mainnet reads. */
export const mainnetPublicClient = createPublicClient({
  chain: xLayerMainnet,
  transport: http(xLayerMainnet.rpcUrls.default.http[0]),
});

/** Minimal ABI for BEM ERC-20 token interactions. */
export const bemAbi = parseAbi([
  "function approve(address spender, uint256 amount) external returns (bool)",
  "function allowance(address owner, address spender) external view returns (uint256)",
  "function balanceOf(address account) external view returns (uint256)",
  "function decimals() external view returns (uint8)",
  "function symbol() external view returns (string)",
]);

/** Minimal ABI for Transistor ERC-1155 proxy interactions. */
export const transistorsAbi = parseAbi([
  "function mint(uint256 id, uint256 amount) external",
  "function balanceOf(address account, uint256 id) external view returns (uint256)",
  "function setApprovalForAll(address operator, bool approved) external",
  "function isApprovedForAll(address account, address operator) external view returns (bool)",
  "event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)",
]);

/** Minimal ABI for Lingxi Processor #419 (ERC-721 + NetlistVM) interactions. */
export const processorAbi = parseAbi([
  "function tapeout(bytes calldata netlist, uint32 nIn, uint32 nOut) external payable returns (uint256 id)",
  "function eval(uint256 id, bytes calldata inputs) external view returns (bytes memory)",
  "function circuitInfo(uint256 id) external view returns (uint32 nIn, uint32 nOut, uint32 nState, uint32 gateCount)",
  "function netlist(uint256 id) external view returns (bytes memory)",
  "function ownerOf(uint256 id) external view returns (address)",
  "function balanceOf(address owner) external view returns (uint256)",
  "function nextId() external view returns (uint256)",
  "function TAPEOUT_FEE() external view returns (uint256)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
]);
