import { keccak256, sha256, type Address } from "viem";

import { evalNand } from "./eval.ts";
import {
  buildStatusNetlist,
  decodeNetlist,
  type StatusNetlist,
} from "./netlist.ts";
import {
  ACTIVE,
  CLAIMABLE,
  GRACE,
  INVALID,
  MAX_PERIOD,
  MIN_GRACE_PERIOD,
  MIN_INACTIVITY_PERIOD,
  packInputs,
  UINT32_MAX,
} from "./status.ts";

/** Expected size and gate count of the synthesized SIGNATURE netlist. */
export const EXPECTED_NETLIST_BYTE_LENGTH = 15_799;
export const EXPECTED_GATE_COUNT = 2_257;

/** Pinned cryptographic hashes of the canonical 15,799-byte netlist. */
export const EXPECTED_NETLIST_KECCAK256 =
  "0x3d96654cf1c13776e285554c13d3c73eb983f3fc9233c428e52fc3bbd1015ee8" as const;
export const EXPECTED_NETLIST_SHA256 =
  "0xb812ebe44404d39fa502d83fb46eedfc926aeb94ebfcc1770910fbc6eb6f9a95" as const;

export const EXPECTED_NETLIST_HASHES = {
  keccak256: EXPECTED_NETLIST_KECCAK256,
  sha256: EXPECTED_NETLIST_SHA256,
} as const;

export const EXPECTED_NETLIST_DIMENSIONS = {
  byteLength: EXPECTED_NETLIST_BYTE_LENGTH,
  gateCount: EXPECTED_GATE_COUNT,
} as const;

/** Canonical TapeOut circuit parameters. */
export const CIRCUIT_PARAMETERS = {
  nIn: 128,
  nOut: 2,
  nState: 0,
  gateCount: 2_257,
} as const;

/**
 * Verification state machine exposed to tests and user interfaces.
 *
 * Distinction:
 * - VERIFIED: TapeOut logic and Solidity agree on the lifecycle state.
 * - DESYNCHRONIZED: TapeOut logic disagrees with Solidity status (Solidity governs).
 * - TAMPERED_NETLIST: On-chain or retrieved netlist hash differs from pinned build.
 * - VERIFIER_OFFLINE: Mainnet or Testnet RPC is unreachable or timing out.
 * - INVALID_OUTPUT: Circuit output is malformed (not 0x01, 0x02, or 0x03).
 * - PENDING_PUBLICATION: Mainnet circuit publication is pending confirmation.
 */
export type VerificationState =
  | "VERIFIED"
  | "DESYNCHRONIZED"
  | "TAMPERED_NETLIST"
  | "VERIFIER_OFFLINE"
  | "INVALID_OUTPUT"
  | "PENDING_PUBLICATION";

/** Raw TapeOut two-bit status byte values. */
export const TapeOutStatusByte = {
  Invalid: 0x00,
  Active: 0x01,
  Grace: 0x02,
  Claimable: 0x03,
} as const;
export type TapeOutStatusByte =
  (typeof TapeOutStatusByte)[keyof typeof TapeOutStatusByte];

/** Solidity contract status enum values (matches SignatureVault.Status). */
export const SolidityVaultStatus = {
  Active: 0,
  Grace: 1,
  Claimable: 2,
} as const;
export type SolidityVaultStatus =
  (typeof SolidityVaultStatus)[keyof typeof SolidityVaultStatus];

export type TapeOutVerificationState = VerificationState;
export type TapeOutStatusByteType = TapeOutStatusByte;
export type SolidityVaultStatusType = SolidityVaultStatus;

/**
 * Maps Solidity vault status to the expected TapeOut 2-bit status byte.
 * Active (0) -> 0x01
 * Grace (1)  -> 0x02
 * Claimable (2) -> 0x03
 */
export function normalizeSolidityToTapeOut(
  status: SolidityVaultStatus | number,
): TapeOutStatusByte {
  switch (status) {
    case SolidityVaultStatus.Active:
      return TapeOutStatusByte.Active;
    case SolidityVaultStatus.Grace:
      return TapeOutStatusByte.Grace;
    case SolidityVaultStatus.Claimable:
      return TapeOutStatusByte.Claimable;
    default:
      return TapeOutStatusByte.Invalid;
  }
}

/**
 * Maps TapeOut 2-bit status byte to Solidity vault status.
 * 0x01 -> Active (0)
 * 0x02 -> Grace (1)
 * 0x03 -> Claimable (2)
 * Invalid (0x00 or other) -> null (never coerced to a valid state)
 */
export function normalizeTapeOutToSolidity(
  byte: TapeOutStatusByte | number,
): SolidityVaultStatus | null {
  switch (byte) {
    case TapeOutStatusByte.Active:
      return SolidityVaultStatus.Active;
    case TapeOutStatusByte.Grace:
      return SolidityVaultStatus.Grace;
    case TapeOutStatusByte.Claimable:
      return SolidityVaultStatus.Claimable;
    default:
      return null;
  }
}

/**
 * Standalone helper to parse a raw status byte value (number or 1-byte hex string)
 * into a typed TapeOutStatusByte.
 *
 * Accepted values:
 * - 0x01 / 1 / "0x01" / "01" -> TapeOutStatusByte.Active
 * - 0x02 / 2 / "0x02" / "02" -> TapeOutStatusByte.Grace
 * - 0x03 / 3 / "0x03" / "03" -> TapeOutStatusByte.Claimable
 *
 * All other values, non-hex strings, out-of-range numbers, or empty inputs
 * return TapeOutStatusByte.Invalid.
 */
export function parseRawStatusByte(raw: number | string): TapeOutStatusByte {
  if (typeof raw === "number") {
    if (Number.isInteger(raw) && (raw === 1 || raw === 2 || raw === 3)) {
      return raw as TapeOutStatusByte;
    }
    return TapeOutStatusByte.Invalid;
  }

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const clean =
      trimmed.startsWith("0x") || trimmed.startsWith("0X")
        ? trimmed.slice(2)
        : trimmed;
    if (clean.length === 1 || clean.length === 2) {
      if (!/^[0-9a-fA-F]+$/.test(clean)) return TapeOutStatusByte.Invalid;
      const val = parseInt(clean, 16);
      if (val === 1 || val === 2 || val === 3) {
        return val as TapeOutStatusByte;
      }
    }
    return TapeOutStatusByte.Invalid;
  }

  return TapeOutStatusByte.Invalid;
}

/** Result of netlist hash and integrity verification. */
export interface NetlistIntegrityResult {
  isValid: boolean;
  byteLength: number;
  keccak256: `0x${string}`;
  sha256: `0x${string}`;
  errors: string[];
}

/**
 * Checks a netlist byte array against expected dimensions and pinned cryptographic hashes.
 * If customBytes is omitted, verifies the canonical buildStatusNetlist().
 */
export function verifyNetlistIntegrity(customBytes?: Uint8Array): NetlistIntegrityResult {
  const bytes = customBytes ?? buildStatusNetlist().bytes;
  const errors: string[] = [];

  if (bytes.length !== EXPECTED_NETLIST_BYTE_LENGTH) {
    errors.push(
      `Netlist byte length mismatch: expected ${EXPECTED_NETLIST_BYTE_LENGTH}, received ${bytes.length}`,
    );
  }

  const computedKeccak = keccak256(bytes);
  if (computedKeccak.toLowerCase() !== EXPECTED_NETLIST_KECCAK256.toLowerCase()) {
    errors.push(
      `Keccak-256 hash mismatch: expected ${EXPECTED_NETLIST_KECCAK256}, computed ${computedKeccak}`,
    );
  }

  const computedSha = sha256(bytes);
  if (computedSha.toLowerCase() !== EXPECTED_NETLIST_SHA256.toLowerCase()) {
    errors.push(
      `SHA-256 hash mismatch: expected ${EXPECTED_NETLIST_SHA256}, computed ${computedSha}`,
    );
  }

  return {
    isValid: errors.length === 0,
    byteLength: bytes.length,
    keccak256: computedKeccak,
    sha256: computedSha,
    errors,
  };
}

/** Inputs required for vault lifecycle evaluation. */
export interface VaultLifecycleInputs {
  lastCheckIn: bigint;
  inactivityPeriod: bigint;
  gracePeriod: bigint;
  now: bigint;
}

/** Pinned block state snapshot for deterministic reproducibility. */
export interface PinnedBlockSnapshot {
  chainId: number;
  blockNumber: bigint;
  blockHash: `0x${string}`;
  blockTimestamp: bigint;
  capturedAtMs: number;
}

/** Result of local TAP-02 netlist evaluation. */
export interface LocalEvaluationResult {
  state: VerificationState;
  rawTapeoutByte: number;
  tapeoutStatus: TapeOutStatusByte;
  solidityEquivalent: SolidityVaultStatus | null;
  matchesSolidity: boolean;
  packedInputs: Uint8Array;
  netlistHashVerified: boolean;
  reason?: string;
}

/**
 * Verifies vault status locally using the canonical TAP-02 netlist.
 *
 * Parameters:
 * - inputs: { lastCheckIn, inactivityPeriod, gracePeriod, now }
 * - expectedSolidityStatus: Status reported by Solidity contract (0, 1, or 2)
 * - optionalNetlist: Custom netlist (defaults to canonical buildStatusNetlist())
 */
export function verifyVaultStatusLocally(
  inputs: VaultLifecycleInputs,
  expectedSolidityStatus?: SolidityVaultStatus | number,
  optionalNetlist?: StatusNetlist,
): LocalEvaluationResult {
  const netlist = optionalNetlist ?? buildStatusNetlist();
  const integrity = verifyNetlistIntegrity(netlist.bytes);

  if (!integrity.isValid) {
    return {
      state: "TAMPERED_NETLIST",
      rawTapeoutByte: 0,
      tapeoutStatus: TapeOutStatusByte.Invalid,
      solidityEquivalent: null,
      matchesSolidity: false,
      packedInputs: new Uint8Array(16),
      netlistHashVerified: false,
      reason: integrity.errors.join("; "),
    };
  }

  // Validate uint32 ranges before packing
  for (const [key, val] of Object.entries(inputs)) {
    if (val < BigInt(0) || val > UINT32_MAX) {
      return {
        state: "INVALID_OUTPUT",
        rawTapeoutByte: 0,
        tapeoutStatus: TapeOutStatusByte.Invalid,
        solidityEquivalent: null,
        matchesSolidity: false,
        packedInputs: new Uint8Array(16),
        netlistHashVerified: true,
        reason: `Input ${key} (${val}) exceeds uint32 range`,
      };
    }
  }

  let packedInputs: Uint8Array;
  try {
    packedInputs = packInputs(
      inputs.lastCheckIn,
      inputs.inactivityPeriod,
      inputs.gracePeriod,
      inputs.now,
    );
  } catch (err) {
    return {
      state: "INVALID_OUTPUT",
      rawTapeoutByte: 0,
      tapeoutStatus: TapeOutStatusByte.Invalid,
      solidityEquivalent: null,
      matchesSolidity: false,
      packedInputs: new Uint8Array(16),
      netlistHashVerified: true,
      reason: err instanceof Error ? err.message : String(err),
    };
  }

  // Run TAP-02 evaluator
  const output = evalNand(
    netlist.records,
    packedInputs,
    netlist.nIn,
    netlist.nOut,
  );

  const rawByte = output[0] ?? 0;
  const isKnown =
    rawByte === TapeOutStatusByte.Invalid ||
    rawByte === TapeOutStatusByte.Active ||
    rawByte === TapeOutStatusByte.Grace ||
    rawByte === TapeOutStatusByte.Claimable;

  const tapeoutStatus: TapeOutStatusByte = isKnown
    ? (rawByte as TapeOutStatusByte)
    : TapeOutStatusByte.Invalid;
  const solidityEquivalent = normalizeTapeOutToSolidity(tapeoutStatus);

  if (tapeoutStatus === TapeOutStatusByte.Invalid || solidityEquivalent === null) {
    return {
      state: "INVALID_OUTPUT",
      rawTapeoutByte: rawByte,
      tapeoutStatus: TapeOutStatusByte.Invalid,
      solidityEquivalent: null,
      matchesSolidity: false,
      packedInputs,
      netlistHashVerified: true,
      reason: `Circuit produced invalid output byte 0x${rawByte.toString(16).padStart(2, "0")}`,
    };
  }

  if (expectedSolidityStatus !== undefined) {
    const matches = solidityEquivalent === expectedSolidityStatus;
    return {
      state: matches ? "VERIFIED" : "DESYNCHRONIZED",
      rawTapeoutByte: rawByte,
      tapeoutStatus,
      solidityEquivalent,
      matchesSolidity: matches,
      packedInputs,
      netlistHashVerified: true,
      reason: matches
        ? undefined
        : `State mismatch: Solidity reports ${expectedSolidityStatus}, TapeOut evaluates to ${tapeoutStatus} (equivalent to ${solidityEquivalent})`,
    };
  }

  return {
    state: "VERIFIED",
    rawTapeoutByte: rawByte,
    tapeoutStatus,
    solidityEquivalent,
    matchesSolidity: true,
    packedInputs,
    netlistHashVerified: true,
  };
}

/** Configuration interface for the published Mainnet TapeOut processor. */
export interface MainnetTapeOutConfig {
  chainId: number;
  processorAddress?: Address;
  circuitId?: bigint;
}

/**
 * Adapter interface for querying published circuits on X Layer Mainnet.
 * Keeps configuration explicitly pending until confirmed on-chain post-publication.
 */
export class MainnetTapeOutAdapter {
  readonly chainId: number;
  readonly processorAddress?: Address;
  readonly circuitId?: bigint;

  constructor(config?: Partial<MainnetTapeOutConfig>) {
    this.chainId = config?.chainId ?? 196;
    this.processorAddress = config?.processorAddress;
    this.circuitId = config?.circuitId;
  }

  /**
   * Whether the circuit publication is confirmed and ready for live on-chain evaluation.
   */
  isPublicationConfirmed(): boolean {
    return Boolean(
      this.processorAddress &&
      this.circuitId !== undefined &&
      this.circuitId > BigInt(0),
    );
  }

  /**
   * Generates calldata for calling eval(uint256 id, bytes inputs) on the processor contract.
   */
  encodeEvalCalldata(packedInputs: Uint8Array): `0x${string}` {
    if (!this.circuitId) {
      throw new Error("Cannot encode eval calldata without a confirmed circuit ID");
    }

    // selector: 0x934d06ea = eval(uint256,bytes)
    const selector = "0x934d06ea";
    const idHex = this.circuitId.toString(16).padStart(64, "0");
    const offsetHex = (64).toString(16).padStart(64, "0"); // 0x40
    const lenHex = packedInputs.length.toString(16).padStart(64, "0");
    const dataHex = Buffer.from(packedInputs).toString("hex").padEnd(64, "0");

    return `${selector}${idHex}${offsetHex}${lenHex}${dataHex}` as `0x${string}`;
  }

  /**
   * Decodes the raw output byte from a successful Mainnet eval() call.
   *
   * The canonical function signature is:
   *   function eval(uint256 circuitId, bytes calldata inputs) external view returns (bytes memory);
   *
   * EVM ABI Specification for dynamic `bytes memory` return:
   * - Word 0 (hex index 0..63): Offset to dynamic bytes payload. MUST be strictly 32 (0x20).
   * - Word 1 (hex index 64..127): Declared byte length of payload. MUST be strictly 1 (0x01).
   * - Word 2 (hex index 128..191): Complete 32-byte data word.
   *   - Byte 0 (hex index 128..130): Status byte (MUST be 0x01, 0x02, or 0x03).
   *   - Bytes 1..31 (hex index 130..191): Remaining 31 padding bytes (MUST be strictly all zero).
   *
   * Total required length: exactly 192 hex characters (3 words * 32 bytes = 96 bytes, excluding '0x').
   *
   * Rejects truncated, malformed, oversized, empty, incorrectly padded, invalid-status,
   * wrong-offset, wrong-length, trailing-data, and raw single-byte responses.
   * For raw byte parsing, use the standalone parseRawStatusByte() helper instead.
   */
  decodeEvalOutput(outputHex: string): TapeOutStatusByte {
    if (!outputHex || typeof outputHex !== "string") return TapeOutStatusByte.Invalid;
    const clean =
      outputHex.startsWith("0x") || outputHex.startsWith("0X")
        ? outputHex.slice(2)
        : outputHex;

    // Strict length check: exactly 192 hex characters (3 ABI words of 32 bytes each = 96 bytes)
    // Rejects empty, truncated (< 192), oversized (> 192), odd-length, or raw 1-byte strings
    if (clean.length !== 192) return TapeOutStatusByte.Invalid;

    // Strict hexadecimal validation across entire 192-character string
    if (!/^[0-9a-fA-F]{192}$/.test(clean)) return TapeOutStatusByte.Invalid;

    // 1. Validate Word 0: Offset to dynamic bytes payload (hex index 0..64)
    // Offset must be strictly 32 (0x20)
    const offsetHex = clean.slice(0, 64);
    if (BigInt(`0x${offsetHex}`) !== 32n) {
      return TapeOutStatusByte.Invalid;
    }

    // 2. Validate Word 1: Declared byte length (hex index 64..128)
    // SIGNATURE circuit outputs exactly 1 status byte; declared length must be strictly 1
    const lenHex = clean.slice(64, 128);
    if (BigInt(`0x${lenHex}`) !== 1n) {
      return TapeOutStatusByte.Invalid;
    }

    // 3. Validate Word 2 padding: Bytes 1..31 (hex index 130..192)
    // Remaining 31 padding bytes (62 hex chars) in the data word MUST be strictly zero
    const paddingHex = clean.slice(130, 192);
    if (paddingHex !== "0".repeat(62)) {
      return TapeOutStatusByte.Invalid;
    }

    // 4. Validate Word 2 status byte: Byte 0 (hex index 128..130)
    const byteHex = clean.slice(128, 130);
    const val = parseInt(byteHex, 16);
    if (val === 1 || val === 2 || val === 3) {
      return val as TapeOutStatusByte;
    }

    return TapeOutStatusByte.Invalid;
  }
}
