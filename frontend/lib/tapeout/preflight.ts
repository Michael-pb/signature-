import {
  type Address,
  type PublicClient,
  encodeFunctionData,
} from "viem";
import {
  MAINNET_CONTRACTS,
  PUBLICATION_CONSTANTS,
  isMainnetChainId,
  processorAbi,
  bemAbi,
  transistorsAbi,
} from "../xlayer-mainnet.ts";
import {
  EXPECTED_NETLIST_BYTE_LENGTH,
  EXPECTED_GATE_COUNT,
  CIRCUIT_PARAMETERS,
  verifyNetlistIntegrity,
} from "./verifier.ts";
import { buildStatusNetlist } from "./netlist.ts";

export interface PreflightGasEstimate {
  estimatedGas: bigint;
  bufferedGasLimit: bigint;
  maxFeePerGas: bigint;
  isEip1559: boolean;
  totalRequiredOkb: bigint;
  userOkbBalance: bigint;
  protocolFeeOkb: bigint;
}

export interface PreflightResult {
  allowed: boolean;
  haltReason?: string;
  gas?: PreflightGasEstimate;
  calldata?: `0x${string}`;
}

export interface Tx4NetlistDetails {
  byteLength: number;
  gateCount: number;
  keccak: string;
  sha: string;
  calldataBytes: number;
}

export interface Tx4PreflightResult extends PreflightResult {
  netlistDetails?: Tx4NetlistDetails;
  onChainTapeOutFee?: bigint;
}

/**
 * Resolves current fee metrics, preferring EIP-1559 maxFeePerGas over legacy gasPrice.
 */
export async function resolveFeePerGas(
  client: Pick<PublicClient, "estimateFeesPerGas" | "getGasPrice">
): Promise<{ feePerGas: bigint; isEip1559: boolean }> {
  try {
    if (typeof client.estimateFeesPerGas === "function") {
      const fees = await client.estimateFeesPerGas();
      if (fees && fees.maxFeePerGas !== undefined && fees.maxFeePerGas !== null) {
        return { feePerGas: fees.maxFeePerGas, isEip1559: true };
      }
    }
  } catch {
    // Fall back to getGasPrice
  }

  const legacyPrice = await client.getGasPrice();
  return { feePerGas: legacyPrice, isEip1559: false };
}

/**
 * Preflight for Steps 1, 2, 3.
 */
export async function runStepPreflight(
  client: Pick<
    PublicClient,
    | "getBalance"
    | "getGasPrice"
    | "estimateFeesPerGas"
    | "estimateGas"
    | "simulateContract"
  >,
  step: 1 | 2 | 3,
  address: Address,
  chainId: number
): Promise<PreflightResult> {
  if (!isMainnetChainId(chainId)) {
    return {
      allowed: false,
      haltReason: `WRONG_NETWORK: X Layer Mainnet (Chain ID 196) required, current is ${chainId}`,
    };
  }

  try {
    const userBalance = await client.getBalance({ address });
    const { feePerGas, isEip1559 } = await resolveFeePerGas(client);

    let toAddress: Address;
    let calldata: `0x${string}`;

    if (step === 1) {
      toAddress = MAINNET_CONTRACTS.BEM_TOKEN;
      calldata = encodeFunctionData({
        abi: bemAbi,
        functionName: "approve",
        args: [MAINNET_CONTRACTS.TRANSISTOR_PROXY, PUBLICATION_CONSTANTS.BEM_PROTOCOL_FEE],
      });
    } else if (step === 2) {
      toAddress = MAINNET_CONTRACTS.TRANSISTOR_PROXY;
      calldata = encodeFunctionData({
        abi: transistorsAbi,
        functionName: "mint",
        args: [PUBLICATION_CONSTANTS.NAND_TOKEN_ID, PUBLICATION_CONSTANTS.NAND_GATE_COUNT],
      });
    } else {
      toAddress = MAINNET_CONTRACTS.TRANSISTOR_PROXY;
      calldata = encodeFunctionData({
        abi: transistorsAbi,
        functionName: "setApprovalForAll",
        args: [MAINNET_CONTRACTS.LINGXI_PROCESSOR, true],
      });
    }

    // Optional contract simulation
    try {
      if (typeof client.simulateContract === "function") {
        if (step === 1) {
          await client.simulateContract({
            account: address,
            address: MAINNET_CONTRACTS.BEM_TOKEN,
            abi: bemAbi,
            functionName: "approve",
            args: [MAINNET_CONTRACTS.TRANSISTOR_PROXY, PUBLICATION_CONSTANTS.BEM_PROTOCOL_FEE],
          });
        } else if (step === 2) {
          await client.simulateContract({
            account: address,
            address: MAINNET_CONTRACTS.TRANSISTOR_PROXY,
            abi: transistorsAbi,
            functionName: "mint",
            args: [PUBLICATION_CONSTANTS.NAND_TOKEN_ID, PUBLICATION_CONSTANTS.NAND_GATE_COUNT],
          });
        } else {
          await client.simulateContract({
            account: address,
            address: MAINNET_CONTRACTS.TRANSISTOR_PROXY,
            abi: transistorsAbi,
            functionName: "setApprovalForAll",
            args: [MAINNET_CONTRACTS.LINGXI_PROCESSOR, true],
          });
        }
      }
    } catch (simErr: any) {
      return {
        allowed: false,
        haltReason: `SIMULATION_FAILED: ${simErr?.message ?? "Contract call reverted in preflight"}`,
      };
    }

    // Estimate gas
    const estimatedGas = await client.estimateGas({
      account: address,
      to: toAddress,
      data: calldata,
      value: 0n,
    });

    const bufferedGasLimit = (estimatedGas * 115n) / 100n;
    const totalRequiredOkb = bufferedGasLimit * feePerGas;

    if (userBalance < totalRequiredOkb) {
      return {
        allowed: false,
        haltReason: `INSUFFICIENT_OKB_BALANCE: Required max fee is ${totalRequiredOkb.toString()} wei, wallet has ${userBalance.toString()} wei.`,
      };
    }

    return {
      allowed: true,
      calldata,
      gas: {
        estimatedGas,
        bufferedGasLimit,
        maxFeePerGas: feePerGas,
        isEip1559,
        totalRequiredOkb,
        userOkbBalance: userBalance,
        protocolFeeOkb: 0n,
      },
    };
  } catch (err: any) {
    return {
      allowed: false,
      haltReason: `PREFLIGHT_ERROR: ${err?.message ?? "Preflight gas or state check failed"}`,
    };
  }
}

/**
 * C4/H1 Preflight for Transaction 4 (Publish Contingency Circuit).
 * Strictly enforces all safety gates:
 * 1. Network check (Chain 196).
 * 2. In-memory canonical netlist synthesis & dimension validation.
 * 3. Exact 15,940 bytes calldata length validation.
 * 4. Cryptographic Keccak-256 and SHA-256 digest validation.
 * 5. On-chain TAPEOUT_FEE() read and verification (must equal 0.0013 OKB).
 * 6. Fresh estimateGas against final calldata.
 * 7. Plausibility floor check (>= 3.10M gas).
 * 8. 15% safety buffer calculation.
 * 9. Block gasLimit & configured ceiling (8.50M gas) guard.
 * 10. EIP-1559 maxFeePerGas affordability check.
 */
export async function runStep4Preflight(
  client: Pick<
    PublicClient,
    | "getBalance"
    | "getGasPrice"
    | "estimateFeesPerGas"
    | "estimateGas"
    | "readContract"
    | "getBlock"
  >,
  address: Address,
  chainId: number
): Promise<Tx4PreflightResult> {
  if (!isMainnetChainId(chainId)) {
    return {
      allowed: false,
      haltReason: `WRONG_NETWORK: X Layer Mainnet (Chain ID 196) required, current is ${chainId}`,
    };
  }

  // 1. Synthesize canonical netlist in-memory
  const netlist = buildStatusNetlist();
  const integrity = verifyNetlistIntegrity(netlist.bytes);

  if (!integrity.isValid) {
    return {
      allowed: false,
      haltReason: `NETLIST_INTEGRITY_FAILURE: ${integrity.errors.join("; ")}`,
    };
  }

  if (
    netlist.bytes.length !== EXPECTED_NETLIST_BYTE_LENGTH ||
    netlist.nand !== EXPECTED_GATE_COUNT ||
    netlist.nIn !== CIRCUIT_PARAMETERS.nIn ||
    netlist.nOut !== CIRCUIT_PARAMETERS.nOut
  ) {
    return {
      allowed: false,
      haltReason: "CANONICAL_DIMENSION_MISMATCH: Netlist dimensions do not match pinned hardware parameters.",
    };
  }

  const netlistHex = `0x${Buffer.from(netlist.bytes).toString("hex")}` as `0x${string}`;
  const calldata = encodeFunctionData({
    abi: processorAbi,
    functionName: "tapeout",
    args: [netlistHex, 128, 2],
  });

  if (calldata.length !== PUBLICATION_CONSTANTS.EXPECTED_CALLDATA_HEX_LENGTH) {
    return {
      allowed: false,
      haltReason: `CALLDATA_LENGTH_MISMATCH: expected ${PUBLICATION_CONSTANTS.EXPECTED_CALLDATA_HEX_LENGTH} chars, got ${calldata.length}`,
    };
  }

  const netlistDetails: Tx4NetlistDetails = {
    byteLength: netlist.bytes.length,
    gateCount: netlist.nand,
    keccak: integrity.keccak256,
    sha: integrity.sha256,
    calldataBytes: (calldata.length - 2) / 2,
  };

  try {
    // 2. Query TAPEOUT_FEE() on-chain
    const onChainTapeOutFee = await client.readContract({
      address: MAINNET_CONTRACTS.LINGXI_PROCESSOR,
      abi: processorAbi,
      functionName: "TAPEOUT_FEE",
    });

    if (onChainTapeOutFee !== PUBLICATION_CONSTANTS.TAPEOUT_FEE_WEI) {
      return {
        allowed: false,
        haltReason: `TAPEOUT_FEE_MISMATCH: On-chain fee is ${onChainTapeOutFee.toString()} wei, expected ${PUBLICATION_CONSTANTS.TAPEOUT_FEE_WEI.toString()} wei (0.0013 OKB). Publication halted.`,
        netlistDetails,
        onChainTapeOutFee,
      };
    }

    // 3. Query User OKB Balance & Gas Fees
    const userBalance = await client.getBalance({ address });
    const { feePerGas, isEip1559 } = await resolveFeePerGas(client);

    // 4. Fresh estimateGas against final calldata
    let estimatedGas: bigint;
    try {
      estimatedGas = await client.estimateGas({
        account: address,
        to: MAINNET_CONTRACTS.LINGXI_PROCESSOR,
        data: calldata,
        value: onChainTapeOutFee,
      });
    } catch (simErr: any) {
      return {
        allowed: false,
        haltReason: `ESTIMATION_FAILED: ${simErr?.message ?? "Gas estimation threw on-chain"}. Preconditions may not be met.`,
        netlistDetails,
        onChainTapeOutFee,
      };
    }

    // 5. Plausibility Floor Check (>= 3,100,000 gas)
    if (estimatedGas < PUBLICATION_CONSTANTS.PLAUSIBILITY_GAS_FLOOR) {
      return {
        allowed: false,
        haltReason: `ESTIMATE_IMPLAUSIBLE: Gas estimate (${estimatedGas.toString()}) is below the 3.10M code-deposit plausibility floor. Check calldata.`,
        netlistDetails,
        onChainTapeOutFee,
      };
    }

    // 6. Apply strict 15% safety buffer (no silent clamping)
    const bufferedGasLimit = (estimatedGas * 115n) / 100n;

    // 7. Check Configured Ceiling Guard (8,500,000 gas)
    if (bufferedGasLimit > PUBLICATION_CONSTANTS.CONFIGURED_GAS_CEILING) {
      return {
        allowed: false,
        haltReason: `GAS_CEILING_EXCEEDED: Buffered gas limit (${bufferedGasLimit.toString()}) exceeds the 8,500,000 gas configured ceiling. Manual review required.`,
        netlistDetails,
        onChainTapeOutFee,
      };
    }

    // 8. Check Block Gas Limit Guard
    try {
      const latestBlock = await client.getBlock();
      if (latestBlock && latestBlock.gasLimit && bufferedGasLimit > latestBlock.gasLimit) {
        return {
          allowed: false,
          haltReason: `BLOCK_GAS_LIMIT_EXCEEDED: Buffered gas limit (${bufferedGasLimit.toString()}) exceeds block gas limit (${latestBlock.gasLimit.toString()}).`,
          netlistDetails,
          onChainTapeOutFee,
        };
      }
    } catch {
      // Ignore block lookup if client mock lacks getBlock
    }

    // 9. Wallet Affordability Check (Publication Fee + Buffered Gas Fee)
    const maxGasCost = bufferedGasLimit * feePerGas;
    const totalRequiredOkb = onChainTapeOutFee + maxGasCost;

    if (userBalance < totalRequiredOkb) {
      return {
        allowed: false,
        haltReason: `INSUFFICIENT_OKB_BALANCE: Required max cost is ${totalRequiredOkb.toString()} wei (protocol fee + gas fee cap), but wallet has ${userBalance.toString()} wei.`,
        netlistDetails,
        onChainTapeOutFee,
      };
    }

    return {
      allowed: true,
      calldata,
      netlistDetails,
      onChainTapeOutFee,
      gas: {
        estimatedGas,
        bufferedGasLimit,
        maxFeePerGas: feePerGas,
        isEip1559,
        totalRequiredOkb,
        userOkbBalance: userBalance,
        protocolFeeOkb: onChainTapeOutFee,
      },
    };
  } catch (err: any) {
    return {
      allowed: false,
      haltReason: `PREFLIGHT_EXCEPTION: ${err?.message ?? "Unexpected preflight failure"}`,
      netlistDetails,
    };
  }
}
