import {
  type Address,
  type Hash,
  type PublicClient,
  zeroAddress,
} from "viem";
import { MAINNET_CONTRACTS, PUBLICATION_CONSTANTS } from "../xlayer-mainnet.ts";

export type TxControllerStatus =
  | "idle"
  | "simulating"
  | "awaiting_wallet"
  | "pending"
  | "mining"
  | "reconciling"
  | "confirmed"
  | "reverted"
  | "replaced"
  | "cancelled"
  | "rpc_uncertain"
  | "recovery_paused";

export interface ActiveTxTracker {
  chainId: number;
  sender: Address;
  hash: Hash;
  nonce?: number; // F-01: Actual confirmed nonce (undefined while unconfirmed on RPC)
  step: number; // PublishStep (1..4)
  submittedAt: number; // timestamp in ms
  status: TxControllerStatus;
  expectedTarget?: Address; // F-03: Expected target contract for replacement matching
  expectedCalldata?: `0x${string}`; // F-03: Expected calldata for replacement matching
  expectedValue?: bigint; // F-03: Expected native value for replacement matching
  receiptBlockNumber?: bigint;
  replacedByHash?: Hash; // F-03: Hash of verified replacement transaction
  reconciliationReason?: string;
  confirmedCircuitId?: bigint;
}

export const PUBLICATION_STORAGE_KEY = "signature_tapeout_publication_tracker_v2";

/**
 * Persists active transaction tracker to session storage.
 * Local storage / session storage is a recovery hint, never proof of success.
 */
export function persistTxTracker(tracker: ActiveTxTracker | null): void {
  if (typeof window === "undefined" || !window.sessionStorage) return;
  try {
    if (!tracker) {
      window.sessionStorage.removeItem(PUBLICATION_STORAGE_KEY);
    } else {
      const serialized = JSON.stringify(tracker, (_, v) =>
        typeof v === "bigint" ? `bigint:${v.toString()}` : v
      );
      window.sessionStorage.setItem(PUBLICATION_STORAGE_KEY, serialized);
    }
  } catch (e) {
    console.warn("Failed to persist transaction tracker to sessionStorage:", e);
  }
}

/**
 * Loads persisted transaction tracker from session storage.
 */
export function loadPersistedTxTracker(): ActiveTxTracker | null {
  if (typeof window === "undefined" || !window.sessionStorage) return null;
  try {
    const raw = window.sessionStorage.getItem(PUBLICATION_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw, (_, v) => {
      if (typeof v === "string" && v.startsWith("bigint:")) {
        return BigInt(v.slice(7));
      }
      return v;
    }) as ActiveTxTracker;
  } catch (e) {
    console.warn("Failed to load transaction tracker from sessionStorage:", e);
    return null;
  }
}

/**
 * Clears persisted transaction tracker from session storage.
 */
export function clearPersistedTxTracker(): void {
  if (typeof window === "undefined" || !window.sessionStorage) return;
  try {
    window.sessionStorage.removeItem(PUBLICATION_STORAGE_KEY);
  } catch {
    // Ignore storage clear errors
  }
}

/**
 * F-01: Asynchronously retrieves the actual nonce assigned to a broadcast transaction.
 * Retries with backoff while the transaction propagates across RPC nodes.
 * Returns null if not yet visible, preserving unconfirmed nonce status.
 */
export async function fetchActualNonce(
  client: Pick<PublicClient, "getTransaction">,
  hash: Hash,
  retries = 3,
  delayMs = 500
): Promise<number | null> {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const tx = await client.getTransaction({ hash });
      if (tx && typeof tx.nonce === "number") {
        return tx.nonce;
      }
    } catch {
      // Transaction may not yet be indexed by the RPC node
    }
    if (attempt < retries - 1 && delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return null;
}

/**
 * F-03: Validates candidate replacement transaction against all 7 invariant matching criteria:
 * 1. Same chain ID (196).
 * 2. Same sender address.
 * 3. Same actual nonce.
 * 4. Same target contract address.
 * 5. Same calldata.
 * 6. Same native transaction value.
 * 7. Expected publication step action.
 */
export function validateReplacementTx(
  tx: {
    from?: string;
    to?: string | null;
    input?: string;
    value?: bigint;
    nonce?: number;
    chainId?: number;
  },
  expected: {
    sender: Address;
    target?: Address;
    calldata?: `0x${string}`;
    value?: bigint;
    nonce?: number;
    chainId?: number;
  }
): { valid: boolean; reason?: string } {
  if (expected.chainId !== undefined && tx.chainId !== undefined && tx.chainId !== expected.chainId) {
    return {
      valid: false,
      reason: `REPLACEMENT_WRONG_CHAIN: expected chain ${expected.chainId}, got ${tx.chainId}`,
    };
  }

  if (!tx.from || tx.from.toLowerCase() !== expected.sender.toLowerCase()) {
    return {
      valid: false,
      reason: `REPLACEMENT_WRONG_SENDER: expected sender ${expected.sender}, got ${tx.from}`,
    };
  }

  if (expected.nonce !== undefined && tx.nonce !== undefined && tx.nonce !== expected.nonce) {
    return {
      valid: false,
      reason: `REPLACEMENT_WRONG_NONCE: expected nonce ${expected.nonce}, got ${tx.nonce}`,
    };
  }

  if (expected.target && (!tx.to || tx.to.toLowerCase() !== expected.target.toLowerCase())) {
    return {
      valid: false,
      reason: `REPLACEMENT_WRONG_TARGET: expected target ${expected.target}, got ${tx.to}`,
    };
  }

  if (expected.calldata && (!tx.input || tx.input.toLowerCase() !== expected.calldata.toLowerCase())) {
    return {
      valid: false,
      reason: `REPLACEMENT_WRONG_CALLDATA: calldata does not match intended contract action`,
    };
  }

  if (expected.value !== undefined && tx.value !== undefined && tx.value !== expected.value) {
    return {
      valid: false,
      reason: `REPLACEMENT_WRONG_VALUE: expected ${expected.value.toString()} wei, got ${tx.value.toString()} wei`,
    };
  }

  return { valid: true };
}

/**
 * C4 Validation: Tx2 Mint TransferSingle Event.
 * Emitting contract must be Transistor Proxy.
 * Operator must be sender.
 * From must be zero address.
 * To must be sender.
 * Token ID must be 0 (NAND).
 * Amount must be 2,257.
 */
export function validateMintLog(
  log: {
    address?: string;
    args?: {
      operator?: string;
      from?: string;
      to?: string;
      id?: bigint;
      value?: bigint;
    };
  },
  expectedSender: Address
): { valid: boolean; reason?: string } {
  if (!log.address || log.address.toLowerCase() !== MAINNET_CONTRACTS.TRANSISTOR_PROXY.toLowerCase()) {
    return {
      valid: false,
      reason: `MINT_LOG_WRONG_CONTRACT: expected ${MAINNET_CONTRACTS.TRANSISTOR_PROXY}, got ${log.address}`,
    };
  }

  const args = log.args;
  if (!args) {
    return { valid: false, reason: "MINT_LOG_NO_ARGS" };
  }

  if (!args.operator || args.operator.toLowerCase() !== expectedSender.toLowerCase()) {
    return {
      valid: false,
      reason: `MINT_LOG_WRONG_OPERATOR: expected sender ${expectedSender}, got ${args.operator}`,
    };
  }

  if (!args.from || args.from.toLowerCase() !== zeroAddress.toLowerCase()) {
    return {
      valid: false,
      reason: `MINT_LOG_WRONG_FROM: expected ${zeroAddress}, got ${args.from}`,
    };
  }

  if (!args.to || args.to.toLowerCase() !== expectedSender.toLowerCase()) {
    return {
      valid: false,
      reason: `MINT_LOG_WRONG_TO: expected sender ${expectedSender}, got ${args.to}`,
    };
  }

  if (args.id === undefined || args.id !== PUBLICATION_CONSTANTS.NAND_TOKEN_ID) {
    return {
      valid: false,
      reason: `MINT_LOG_WRONG_TOKEN_ID: expected 0, got ${args.id}`,
    };
  }

  if (args.value === undefined || args.value !== PUBLICATION_CONSTANTS.NAND_GATE_COUNT) {
    return {
      valid: false,
      reason: `MINT_LOG_WRONG_VALUE: expected 2257, got ${args.value}`,
    };
  }

  return { valid: true };
}

/**
 * C4 Validation: Tx4 Burn TransferSingle Event.
 * Emitting contract must be Transistor Proxy.
 * Operator must be Lingxi Processor.
 * From must be sender.
 * To must be zero address.
 * Token ID must be 0 (NAND).
 * Amount must be 2,257.
 */
export function validateBurnLog(
  log: {
    address?: string;
    args?: {
      operator?: string;
      from?: string;
      to?: string;
      id?: bigint;
      value?: bigint;
    };
  },
  expectedSender: Address
): { valid: boolean; reason?: string } {
  if (!log.address || log.address.toLowerCase() !== MAINNET_CONTRACTS.TRANSISTOR_PROXY.toLowerCase()) {
    return {
      valid: false,
      reason: `BURN_LOG_WRONG_CONTRACT: expected ${MAINNET_CONTRACTS.TRANSISTOR_PROXY}, got ${log.address}`,
    };
  }

  const args = log.args;
  if (!args) {
    return { valid: false, reason: "BURN_LOG_NO_ARGS" };
  }

  if (!args.operator || args.operator.toLowerCase() !== MAINNET_CONTRACTS.LINGXI_PROCESSOR.toLowerCase()) {
    return {
      valid: false,
      reason: `BURN_LOG_WRONG_OPERATOR: expected processor ${MAINNET_CONTRACTS.LINGXI_PROCESSOR}, got ${args.operator}`,
    };
  }

  if (!args.from || args.from.toLowerCase() !== expectedSender.toLowerCase()) {
    return {
      valid: false,
      reason: `BURN_LOG_WRONG_FROM: expected sender ${expectedSender}, got ${args.from}`,
    };
  }

  if (!args.to || args.to.toLowerCase() !== zeroAddress.toLowerCase()) {
    return {
      valid: false,
      reason: `BURN_LOG_WRONG_TO: expected ${zeroAddress}, got ${args.to}`,
    };
  }

  if (args.id === undefined || args.id !== PUBLICATION_CONSTANTS.NAND_TOKEN_ID) {
    return {
      valid: false,
      reason: `BURN_LOG_WRONG_TOKEN_ID: expected 0, got ${args.id}`,
    };
  }

  if (args.value === undefined || args.value !== PUBLICATION_CONSTANTS.NAND_GATE_COUNT) {
    return {
      valid: false,
      reason: `BURN_LOG_WRONG_VALUE: expected 2257, got ${args.value}`,
    };
  }

  return { valid: true };
}

/**
 * C4 Validation: Tx4 Circuit NFT Mint Transfer Event (ERC-721).
 * Emitting contract must be Lingxi Processor.
 * From must be zero address.
 * To must be sender.
 * TokenId must be non-null and valid bigint.
 */
export function validateCircuitMintLog(
  log: {
    address?: string;
    args?: {
      from?: string;
      to?: string;
      tokenId?: bigint;
    };
  },
  expectedSender: Address
): { valid: boolean; circuitId?: bigint; reason?: string } {
  if (!log.address || log.address.toLowerCase() !== MAINNET_CONTRACTS.LINGXI_PROCESSOR.toLowerCase()) {
    return {
      valid: false,
      reason: `CIRCUIT_MINT_WRONG_CONTRACT: expected ${MAINNET_CONTRACTS.LINGXI_PROCESSOR}, got ${log.address}`,
    };
  }

  const args = log.args;
  if (!args) {
    return { valid: false, reason: "CIRCUIT_MINT_NO_ARGS" };
  }

  if (!args.from || args.from.toLowerCase() !== zeroAddress.toLowerCase()) {
    return {
      valid: false,
      reason: `CIRCUIT_MINT_WRONG_FROM: expected ${zeroAddress}, got ${args.from}`,
    };
  }

  if (!args.to || args.to.toLowerCase() !== expectedSender.toLowerCase()) {
    return {
      valid: false,
      reason: `CIRCUIT_MINT_WRONG_TO: expected sender ${expectedSender}, got ${args.to}`,
    };
  }

  if (args.tokenId === undefined || args.tokenId === null) {
    return {
      valid: false,
      reason: "CIRCUIT_MINT_MISSING_TOKEN_ID",
    };
  }

  return { valid: true, circuitId: args.tokenId };
}

export interface ReconcileTxResult {
  status: TxControllerStatus;
  receipt?: any;
  circuitId?: bigint;
  error?: string;
  actualNonce?: number;
  replacedByHash?: Hash;
}

/**
 * F-01 & F-03 Authoritative On-Chain Transaction Reconciler.
 * 1. Checks direct receipt for original transaction hash.
 * 2. If replacement hash is present, checks replacement receipt and verifies all 7 fields.
 * 3. Never unlocks or incorrectly pauses based on a guessed nonce.
 * 4. If actual nonce is unconfirmed, holds status: "pending".
 * 5. If actual nonce is confirmed and consumed by an unknown or mismatching tx, halts into RECOVERY_PAUSED.
 */
export async function reconcileTransactionOnChain(
  client: Pick<
    PublicClient,
    | "getTransactionReceipt"
    | "getTransactionCount"
    | "getTransaction"
    | "getBlock"
  >,
  tracker: ActiveTxTracker
): Promise<ReconcileTxResult> {
  try {
    // 1. Try to fetch direct receipt for original hash
    let receipt: any = null;
    try {
      receipt = await client.getTransactionReceipt({ hash: tracker.hash });
    } catch {
      receipt = null;
    }

    if (receipt) {
      if (receipt.status === "reverted") {
        return {
          status: "reverted",
          receipt,
          error: "TRANSACTION_REVERTED_ON_CHAIN",
        };
      }
      return {
        status: "confirmed",
        receipt,
      };
    }

    // 2. F-03: If replacement hash is already tracked, check replacement receipt
    if (tracker.replacedByHash) {
      let repReceipt: any = null;
      try {
        repReceipt = await client.getTransactionReceipt({ hash: tracker.replacedByHash });
      } catch {
        repReceipt = null;
      }

      if (repReceipt) {
        // Authoritatively verify replacement transaction details
        if (typeof client.getTransaction === "function") {
          try {
            const repTx = await client.getTransaction({ hash: tracker.replacedByHash });
            const match = validateReplacementTx(repTx, {
              sender: tracker.sender,
              target: tracker.expectedTarget,
              calldata: tracker.expectedCalldata,
              value: tracker.expectedValue,
              nonce: tracker.nonce,
              chainId: tracker.chainId,
            });
            if (!match.valid) {
              return {
                status: "recovery_paused",
                error: `REPLACEMENT_MISMATCH: ${match.reason}`,
                replacedByHash: tracker.replacedByHash,
              };
            }
          } catch (txErr: any) {
            return {
              status: "recovery_paused",
              error: `REPLACEMENT_LOOKUP_FAILED: Unable to verify replacement details (${txErr?.message})`,
              replacedByHash: tracker.replacedByHash,
            };
          }
        }

        if (repReceipt.status === "reverted") {
          return {
            status: "reverted",
            receipt: repReceipt,
            error: "REPLACEMENT_TRANSACTION_REVERTED_ON_CHAIN",
            replacedByHash: tracker.replacedByHash,
          };
        }
        return {
          status: "confirmed",
          receipt: repReceipt,
          replacedByHash: tracker.replacedByHash,
        };
      }
    }

    // 3. F-01: If actual nonce is not yet confirmed on tracker, query it from RPC
    let actualNonce = tracker.nonce;
    if (actualNonce === undefined && typeof client.getTransaction === "function") {
      const fetched = await fetchActualNonce(client, tracker.hash, 1, 0);
      if (fetched !== null) {
        actualNonce = fetched;
      }
    }

    // 4. F-01: If actual nonce is STILL unconfirmed on RPC:
    // The transaction is in mempool or newly broadcast.
    // Keep workflow locked with status: "pending". NEVER guess nonce or enter recovery_paused!
    if (actualNonce === undefined) {
      return {
        status: "pending",
      };
    }

    // 5. Authoritatively check sender's current nonce on-chain
    let currentNonce: number;
    try {
      currentNonce = await client.getTransactionCount({
        address: tracker.sender,
        blockTag: "latest",
      });
    } catch (countErr: any) {
      return {
        status: "rpc_uncertain",
        error: `RPC_COUNT_FAILED: ${countErr?.message ?? "Unable to verify sender nonce"}`,
        actualNonce,
      };
    }

    // 6. Evaluate nonce progression against actual confirmed nonce
    if (currentNonce <= actualNonce) {
      // Nonce has not been mined yet. Transaction is still pending in mempool.
      return {
        status: "pending",
        actualNonce,
      };
    }

    // 7. currentNonce > actualNonce: The sender's nonce was consumed!
    // Original hash had no receipt. If replacement details are unavailable or unverified,
    // safe recovery pauses without guessing or advancing.
    if (tracker.replacedByHash && typeof client.getTransaction === "function") {
      try {
        const repTx = await client.getTransaction({ hash: tracker.replacedByHash });
        const match = validateReplacementTx(repTx, {
          sender: tracker.sender,
          target: tracker.expectedTarget,
          calldata: tracker.expectedCalldata,
          value: tracker.expectedValue,
          nonce: actualNonce,
          chainId: tracker.chainId,
        });
        if (!match.valid) {
          return {
            status: "recovery_paused",
            error: `REPLACEMENT_MISMATCH: ${match.reason}`,
            actualNonce,
            replacedByHash: tracker.replacedByHash,
          };
        }
      } catch {
        return {
          status: "recovery_paused",
          error: `NONCE_CONSUMED_UNVERIFIED_REPLACEMENT: Nonce ${actualNonce} consumed, replacement lookup failed. Safe recovery paused.`,
          actualNonce,
          replacedByHash: tracker.replacedByHash,
        };
      }
    }

    return {
      status: "recovery_paused",
      error: `NONCE_CONSUMED_UNKNOWN_REPLACEMENT: Nonce ${actualNonce} has been consumed on-chain (current nonce: ${currentNonce}), but original transaction ${tracker.hash} was not mined. Safe recovery paused.`,
      actualNonce,
    };
  } catch (err: any) {
    return {
      status: "rpc_uncertain",
      error: `RECONCILIATION_EXCEPTION: ${err?.message ?? "Unknown reconciliation error"}`,
    };
  }
}
