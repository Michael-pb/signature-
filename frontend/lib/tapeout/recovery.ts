import {
  type Address,
  type PublicClient,
  type Log,
  parseAbi,
} from "viem";
import {
  MAINNET_CONTRACTS,
  PUBLICATION_CONSTANTS,
  processorAbi,
  bemAbi,
  transistorsAbi,
} from "../xlayer-mainnet.ts";
import {
  EXPECTED_NETLIST_BYTE_LENGTH,
  EXPECTED_GATE_COUNT,
  EXPECTED_NETLIST_KECCAK256,
  EXPECTED_NETLIST_SHA256,
  CIRCUIT_PARAMETERS,
  verifyNetlistIntegrity,
} from "./verifier.ts";
import type { ActiveTxTracker } from "./tx-controller.ts";

/** Verified deployment block of Lingxi Processor on X Layer Mainnet */
export const PROCESSOR_DEPLOYMENT_BLOCK = 75968095n;

/** Maximum block range supported by X Layer Mainnet RPC for eth_getLogs */
export const MAX_LOG_CHUNK_BLOCKS = 100n;

export interface ChunkedLogScanOptions {
  address: Address;
  targetContract: Address;
  eventAbi: string;
  fromBlock: bigint;
  toBlock: bigint;
  chunkSize?: bigint;
}

export interface ChunkedLogScanResult {
  success: boolean;
  logs: Log[];
  scannedRange: { from: bigint; to: bigint };
  error?: string;
  incomplete?: boolean;
}

/**
 * Historical Transfer Log Scanner.
 * Strictly chunks requests into <= 100 blocks to comply with X Layer Mainnet RPC limits.
 * Handles rate limits, network interruptions, and incomplete scans safely.
 */
export async function scanHistoricalTransferLogs(
  client: Pick<PublicClient, "getLogs">,
  options: ChunkedLogScanOptions
): Promise<ChunkedLogScanResult> {
  const chunkSize = options.chunkSize && options.chunkSize <= MAX_LOG_CHUNK_BLOCKS
    ? options.chunkSize
    : MAX_LOG_CHUNK_BLOCKS;

  const parsedEvent = parseAbi([options.eventAbi])[0];
  const allLogs: Log[] = [];

  let currentFrom = options.fromBlock;
  const targetTo = options.toBlock;

  if (currentFrom > targetTo) {
    return {
      success: true,
      logs: [],
      scannedRange: { from: currentFrom, to: targetTo },
    };
  }

  while (currentFrom <= targetTo) {
    const currentTo = currentFrom + chunkSize - 1n < targetTo
      ? currentFrom + chunkSize - 1n
      : targetTo;

    try {
      const chunkLogs = await client.getLogs({
        address: options.targetContract,
        event: parsedEvent,
        fromBlock: currentFrom,
        toBlock: currentTo,
      });

      allLogs.push(...chunkLogs);
      currentFrom = currentTo + 1n;
    } catch (err: any) {
      return {
        success: false,
        incomplete: true,
        logs: allLogs,
        scannedRange: { from: options.fromBlock, to: currentTo },
        error: `SCAN_FAILED_AT_BLOCK_${currentFrom}: ${err?.message ?? "Chunk query rejected by RPC"}`,
      };
    }
  }

  return {
    success: true,
    logs: allLogs,
    scannedRange: { from: options.fromBlock, to: targetTo },
  };
}

export interface AuthoritativeCircuitVerificationResult {
  verified: boolean;
  circuitId?: bigint;
  owner?: Address;
  dimensions?: { nIn: number; nOut: number; nState: number; gateCount: number };
  netlistLength?: number;
  keccak256?: string;
  sha256?: string;
  reason?: string;
}

/**
 * Authoritatively verifies a candidate circuit against all 4 architectural invariants:
 * 1. ownerOf(circuitId) confirms publisher ownership.
 * 2. circuitInfo(circuitId) returns exact dimensions (128, 2, 0, 2257).
 * 3. netlist(circuitId) bytecode length is exactly 15,799 bytes.
 * 4. Netlist hashes match canonical Keccak-256 and SHA-256 digests.
 */
export async function verifyCandidateCircuit(
  client: Pick<PublicClient, "readContract">,
  circuitId: bigint,
  expectedPublisher: Address
): Promise<AuthoritativeCircuitVerificationResult> {
  try {
    // 1. Check ownerOf
    const owner = await client.readContract({
      address: MAINNET_CONTRACTS.LINGXI_PROCESSOR,
      abi: processorAbi,
      functionName: "ownerOf",
      args: [circuitId],
    });

    if (owner.toLowerCase() !== expectedPublisher.toLowerCase()) {
      return {
        verified: false,
        circuitId,
        owner,
        reason: `OWNER_MISMATCH: Circuit owned by ${owner}, not publisher ${expectedPublisher}`,
      };
    }

    // 2. Check circuitInfo
    const info = await client.readContract({
      address: MAINNET_CONTRACTS.LINGXI_PROCESSOR,
      abi: processorAbi,
      functionName: "circuitInfo",
      args: [circuitId],
    });

    const [nIn, nOut, nState, gateCount] = info;
    if (
      nIn !== CIRCUIT_PARAMETERS.nIn ||
      nOut !== CIRCUIT_PARAMETERS.nOut ||
      nState !== 0 ||
      gateCount !== EXPECTED_GATE_COUNT
    ) {
      return {
        verified: false,
        circuitId,
        owner,
        dimensions: { nIn, nOut, nState, gateCount },
        reason: `DIMENSION_MISMATCH: Expected (${CIRCUIT_PARAMETERS.nIn}, ${CIRCUIT_PARAMETERS.nOut}, 0, ${EXPECTED_GATE_COUNT}), got (${nIn}, ${nOut}, ${nState}, ${gateCount})`,
      };
    }

    // 3. Retrieve on-chain netlist bytecode
    const rawNetlistHex = await client.readContract({
      address: MAINNET_CONTRACTS.LINGXI_PROCESSOR,
      abi: processorAbi,
      functionName: "netlist",
      args: [circuitId],
    });

    const netlistBytes = Buffer.from(
      rawNetlistHex.startsWith("0x") ? rawNetlistHex.slice(2) : rawNetlistHex,
      "hex"
    );

    if (netlistBytes.length !== EXPECTED_NETLIST_BYTE_LENGTH) {
      return {
        verified: false,
        circuitId,
        owner,
        netlistLength: netlistBytes.length,
        reason: `NETLIST_BYTE_LENGTH_MISMATCH: Expected ${EXPECTED_NETLIST_BYTE_LENGTH}, got ${netlistBytes.length}`,
      };
    }

    // 4. Verify cryptographic digests
    const integrity = verifyNetlistIntegrity(new Uint8Array(netlistBytes));
    if (!integrity.isValid) {
      return {
        verified: false,
        circuitId,
        owner,
        reason: `INTEGRITY_ERRORS: ${integrity.errors.join("; ")}`,
      };
    }

    if (
      integrity.keccak256.toLowerCase() !== EXPECTED_NETLIST_KECCAK256.toLowerCase() ||
      integrity.sha256.toLowerCase() !== EXPECTED_NETLIST_SHA256.toLowerCase()
    ) {
      return {
        verified: false,
        circuitId,
        owner,
        keccak256: integrity.keccak256,
        sha256: integrity.sha256,
        reason: `HASH_DIGEST_MISMATCH: Keccak/SHA did not match canonical contingency netlist.`,
      };
    }

    return {
      verified: true,
      circuitId,
      owner,
      dimensions: { nIn, nOut, nState, gateCount },
      netlistLength: netlistBytes.length,
      keccak256: integrity.keccak256,
      sha256: integrity.sha256,
    };
  } catch (err: any) {
    return {
      verified: false,
      circuitId,
      reason: `VERIFICATION_EXCEPTION: ${err?.message ?? "RPC call failed"}`,
    };
  }
}

export interface RecoveredWorkflowState {
  step: number; // PublishStep (1..5)
  isRecoveryPaused: boolean;
  recoveryReason: string | null;
  confirmedCircuitId: bigint | null;
  needsParityVerification: boolean;
  onChainBalances: {
    okb: bigint;
    bem: bigint;
    allowance: bigint;
    nand: bigint;
    operator: boolean;
    procBal: bigint;
  };
}

/**
 * Authoritative On-Chain Progress Recovery Engine.
 * Follows exact recovery rules:
 * - Published circuit found & verified: resume post-publication verification.
 * - NAND balance >= 2,257 without verified workflow history: pause into RECOVERY_PAUSED.
 * - Partial NAND balance: pause into RECOVERY_PAUSED.
 * - No circuit found after complete scan: reconstruct step from BEM allowance, NAND balance, and operator approval.
 * - Re-scan completely reruns this engine and cannot dismiss an unresolved guard.
 */
export async function recoverWorkflowState(
  client: Pick<PublicClient, "getBalance" | "readContract">,
  options: {
    address: Address;
    persistedTracker?: ActiveTxTracker | null;
    hasVerifiedSessionWorkflowHistory?: boolean;
  }
): Promise<RecoveredWorkflowState> {
  const { address, persistedTracker, hasVerifiedSessionWorkflowHistory } = options;

  // 1. Query live balances
  const [
    okb,
    bem,
    allowance,
    nand,
    operator,
    procBal,
  ] = await Promise.all([
    client.getBalance({ address }),
    client.readContract({
      address: MAINNET_CONTRACTS.BEM_TOKEN,
      abi: bemAbi,
      functionName: "balanceOf",
      args: [address],
    }),
    client.readContract({
      address: MAINNET_CONTRACTS.BEM_TOKEN,
      abi: bemAbi,
      functionName: "allowance",
      args: [address, MAINNET_CONTRACTS.TRANSISTOR_PROXY],
    }),
    client.readContract({
      address: MAINNET_CONTRACTS.TRANSISTOR_PROXY,
      abi: transistorsAbi,
      functionName: "balanceOf",
      args: [address, PUBLICATION_CONSTANTS.NAND_TOKEN_ID],
    }),
    client.readContract({
      address: MAINNET_CONTRACTS.TRANSISTOR_PROXY,
      abi: transistorsAbi,
      functionName: "isApprovedForAll",
      args: [address, MAINNET_CONTRACTS.LINGXI_PROCESSOR],
    }),
    client.readContract({
      address: MAINNET_CONTRACTS.LINGXI_PROCESSOR,
      abi: processorAbi,
      functionName: "balanceOf",
      args: [address],
    }),
  ]);

  const onChainBalances = { okb, bem, allowance, nand, operator, procBal };

  // 2. Circuit Ownership Check
  if (procBal > 0n) {
    try {
      // Processor uses sequential IDs up to nextId()
      const nextId = await client.readContract({
        address: MAINNET_CONTRACTS.LINGXI_PROCESSOR,
        abi: processorAbi,
        functionName: "nextId",
      });

      // Find circuits owned by publisher (1-indexed: circuits 1 through nextId)
      let verifiedCircuitId: bigint | null = null;
      for (let i = 1n; i <= nextId; i++) {
        try {
          const owner = await client.readContract({
            address: MAINNET_CONTRACTS.LINGXI_PROCESSOR,
            abi: processorAbi,
            functionName: "ownerOf",
            args: [i],
          });

          if (owner.toLowerCase() === address.toLowerCase()) {
            const verification = await verifyCandidateCircuit(client, i, address);
            if (verification.verified) {
              verifiedCircuitId = i;
              break;
            } else if (verification.reason?.startsWith("VERIFICATION_EXCEPTION")) {
              throw new Error(`Verification query error on Circuit #${i}: ${verification.reason}`);
            }
          }
        } catch (err: any) {
          if (err?.message?.startsWith("Verification query error")) {
            throw err;
          }
          const isRevert =
            err?.message?.includes("revert") ||
            err?.name === "ContractFunctionExecutionError" ||
            err?.shortMessage?.includes("reverted");

          if (isRevert) {
            // Nonexistent / burned circuit ID - safely skip
            continue;
          }

          // Genuine network/RPC error - do not treat as nonexistence, rethrow to trigger recovery pause
          throw new Error(`Failed to query ownerOf(${i}): ${err?.message ?? "RPC connection error"}`);
        }
      }

      if (verifiedCircuitId !== null) {
        return {
          step: 5, // VerifiedComplete / VerificationRunning
          isRecoveryPaused: false,
          recoveryReason: null,
          confirmedCircuitId: verifiedCircuitId,
          needsParityVerification: true,
          onChainBalances,
        };
      }

      // Publisher holds a processor balance, but no candidate circuit verified as SIGNATURE
      return {
        step: 5,
        isRecoveryPaused: true,
        recoveryReason: `Publisher owns ${procBal.toString()} circuit NFT(s) on Lingxi Processor, but none matched the SIGNATURE canonical netlist hash and dimensions. Review on-chain ownership before proceeding.`,
        confirmedCircuitId: null,
        needsParityVerification: false,
        onChainBalances,
      };
    } catch (e: any) {
      return {
        step: 5,
        isRecoveryPaused: true,
        recoveryReason: `Failed to query circuit registry on processor: ${e?.message ?? "RPC error"}. Recovery paused.`,
        confirmedCircuitId: null,
        needsParityVerification: false,
        onChainBalances,
      };
    }
  }

  // 3. Evaluate NAND Balance Guard
  if (nand > 0n && nand < PUBLICATION_CONSTANTS.NAND_GATE_COUNT) {
    // Partial NAND balance
    return {
      step: 2,
      isRecoveryPaused: true,
      recoveryReason: `Wallet holds a partial balance of ${nand.toString()} NAND tokens. Exactly 2,257 NAND tokens are required to publish. Safe recovery paused for reconciliation.`,
      confirmedCircuitId: null,
      needsParityVerification: false,
      onChainBalances,
    };
  }

  if (nand >= PUBLICATION_CONSTANTS.NAND_GATE_COUNT) {
    // Guard: NAND balance exists without verified workflow history
    const isVerifiedInSession =
      Boolean(hasVerifiedSessionWorkflowHistory) ||
      (persistedTracker && persistedTracker.step >= 2 && persistedTracker.status === "confirmed");

    if (!isVerifiedInSession) {
      return {
        step: 3,
        isRecoveryPaused: true,
        recoveryReason: `Wallet holds ${nand.toString()} NAND tokens without verified workflow history in this session. Do not assume they belong to this workflow. Please review on-chain state.`,
        confirmedCircuitId: null,
        needsParityVerification: false,
        onChainBalances,
      };
    }

    // Verified workflow history exists
    if (operator) {
      return {
        step: 4, // PublishCircuit
        isRecoveryPaused: false,
        recoveryReason: null,
        confirmedCircuitId: null,
        needsParityVerification: false,
        onChainBalances,
      };
    } else {
      return {
        step: 3, // AuthorizeOperator
        isRecoveryPaused: false,
        recoveryReason: null,
        confirmedCircuitId: null,
        needsParityVerification: false,
        onChainBalances,
      };
    }
  }

  // 4. Zero NAND balance: Reconstruct from BEM allowance
  if (allowance >= PUBLICATION_CONSTANTS.BEM_PROTOCOL_FEE) {
    return {
      step: 2, // MintNand
      isRecoveryPaused: false,
      recoveryReason: null,
      confirmedCircuitId: null,
      needsParityVerification: false,
      onChainBalances,
    };
  }

  // Initial step: Approve BEM
  return {
    step: 1, // ApproveBem
    isRecoveryPaused: false,
    recoveryReason: null,
    confirmedCircuitId: null,
    needsParityVerification: false,
    onChainBalances,
  };
}
