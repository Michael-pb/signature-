/**
 * Strongly-typed ABI for SignatureVaultFactory.
 *
 * Extracted from the compiled artifact at:
 *   artifacts/contracts/SignatureVaultFactory.sol/SignatureVaultFactory.json
 *
 * The factory indexes vaults by owner only (via getVaults(owner)).
 * There is no getVaultsByBeneficiary function.
 */
export const signatureVaultFactoryAbi = [
  // ── Constructor ──────────────────────────────────────────────────────
  {
    inputs: [],
    stateMutability: "nonpayable",
    type: "constructor",
  },

  // ── Errors ───────────────────────────────────────────────────────────
  { inputs: [], name: "FailedDeployment", type: "error" },
  {
    inputs: [
      { internalType: "uint256", name: "balance", type: "uint256" },
      { internalType: "uint256", name: "needed", type: "uint256" },
    ],
    name: "InsufficientBalance",
    type: "error",
  },
  {
    inputs: [
      { internalType: "uint256", name: "expected", type: "uint256" },
      { internalType: "uint256", name: "actual", type: "uint256" },
    ],
    name: "UnexpectedFactoryBalance",
    type: "error",
  },

  // ── Events ───────────────────────────────────────────────────────────
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: "address", name: "owner", type: "address" },
      { indexed: true, internalType: "address", name: "vault", type: "address" },
      { indexed: false, internalType: "address", name: "beneficiary", type: "address" },
      { indexed: false, internalType: "uint256", name: "inactivityPeriod", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "gracePeriod", type: "uint256" },
      { indexed: false, internalType: "uint256", name: "initialDeposit", type: "uint256" },
    ],
    name: "VaultCreated",
    type: "event",
  },

  // ── Functions ────────────────────────────────────────────────────────
  {
    inputs: [
      { internalType: "address", name: "beneficiary", type: "address" },
      { internalType: "uint256", name: "inactivityPeriod", type: "uint256" },
      { internalType: "uint256", name: "gracePeriod", type: "uint256" },
    ],
    name: "createVault",
    outputs: [{ internalType: "address", name: "vault", type: "address" }],
    stateMutability: "payable",
    type: "function",
  },
  {
    inputs: [{ internalType: "address", name: "owner", type: "address" }],
    name: "getVaults",
    outputs: [{ internalType: "address[]", name: "", type: "address[]" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [],
    name: "implementation",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
] as const;
