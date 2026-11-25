import {
  type Address,
  type PublicClient,
} from "viem";
import { MAINNET_CONTRACTS, processorAbi } from "../xlayer-mainnet.ts";
import {
  TapeOutStatusByte,
  MainnetTapeOutAdapter,
  parseRawStatusByte,
} from "./verifier.ts";
import {
  PACKING_WITNESS,
  packInputs,
  statusByte,
} from "./status.ts";
import { verifyCandidateCircuit } from "./recovery.ts";

export type VerificationState =
  | "PUBLICATION_CONFIRMED"
  | "VERIFICATION_RUNNING"
  | "VERIFIED"
  | "VERIFICATION_FAILED"
  | "VERIFIER_OFFLINE"
  | "RECOVERY_PAUSED";

export interface ParityVectorResult {
  name: string;
  expectedByte: TapeOutStatusByte;
  expectedLabel: string;
  decodedByte: TapeOutStatusByte | null;
  actualLabel: string;
  localByte: TapeOutStatusByte;
  passed: boolean;
  error?: string;
}

export interface PostPublicationVerificationResult {
  state: VerificationState;
  circuitId: bigint;
  metadataVerified: boolean;
  netlistHashVerified: boolean;
  parityResults: ParityVectorResult[];
  error?: string;
}

/**
 * Returns canonical multi-vector test suite including interior states and deadline boundaries:
 * - Active Interior & Boundaries (C-1, C)
 * - Grace Interior & Boundaries (C+1, G)
 * - Claimable Packing Witness & Boundary (G+1)
 */
export function getAuthoritativeParityVectors(): Array<{
  name: string;
  lastCheckIn: bigint;
  inactivity: bigint;
  grace: bigint;
  now: bigint;
  expectedByte: TapeOutStatusByte;
  expectedLabel: string;
}> {
  return [
    {
      name: "Packing Witness (Claimable)",
      lastCheckIn: PACKING_WITNESS.lastCheckIn,
      inactivity: PACKING_WITNESS.inactivityPeriod,
      grace: PACKING_WITNESS.gracePeriod,
      now: PACKING_WITNESS.now,
      expectedByte: TapeOutStatusByte.Claimable,
      expectedLabel: "Claimable (0x03)",
    },
    {
      name: "Active Interior",
      lastCheckIn: 1000n,
      inactivity: 600n,
      grace: 300n,
      now: 1100n,
      expectedByte: TapeOutStatusByte.Active,
      expectedLabel: "Active (0x01)",
    },
    {
      name: "Grace Interior",
      lastCheckIn: 1000n,
      inactivity: 600n,
      grace: 300n,
      now: 1700n,
      expectedByte: TapeOutStatusByte.Grace,
      expectedLabel: "Grace (0x02)",
    },
    {
      name: "Boundary C-1 (Active)",
      lastCheckIn: 1000n,
      inactivity: 600n,
      grace: 300n,
      now: 1599n, // 1000 + 600 - 1
      expectedByte: TapeOutStatusByte.Active,
      expectedLabel: "Active (0x01)",
    },
    {
      name: "Boundary C (Active Deadline)",
      lastCheckIn: 1000n,
      inactivity: 600n,
      grace: 300n,
      now: 1600n, // 1000 + 600
      expectedByte: TapeOutStatusByte.Active,
      expectedLabel: "Active (0x01)",
    },
    {
      name: "Boundary C+1 (Grace Start)",
      lastCheckIn: 1000n,
      inactivity: 600n,
      grace: 300n,
      now: 1601n, // 1000 + 600 + 1
      expectedByte: TapeOutStatusByte.Grace,
      expectedLabel: "Grace (0x02)",
    },
    {
      name: "Boundary G-1 (Grace Pre-Deadline)",
      lastCheckIn: 1000n,
      inactivity: 600n,
      grace: 300n,
      now: 1899n, // 1000 + 600 + 300 - 1
      expectedByte: TapeOutStatusByte.Grace,
      expectedLabel: "Grace (0x02)",
    },
    {
      name: "Boundary G (Grace Deadline)",
      lastCheckIn: 1000n,
      inactivity: 600n,
      grace: 300n,
      now: 1900n, // 1000 + 600 + 300
      expectedByte: TapeOutStatusByte.Grace,
      expectedLabel: "Grace (0x02)",
    },
    {
      name: "Boundary G+1 (Claimable Start)",
      lastCheckIn: 1000n,
      inactivity: 600n,
      grace: 300n,
      now: 1901n, // 1000 + 600 + 300 + 1
      expectedByte: TapeOutStatusByte.Claimable,
      expectedLabel: "Claimable (0x03)",
    },
  ];
}

function formatStatusByteLabel(b: TapeOutStatusByte | null): string {
  if (b === TapeOutStatusByte.Active) return "Active (0x01)";
  if (b === TapeOutStatusByte.Grace) return "Grace (0x02)";
  if (b === TapeOutStatusByte.Claimable) return "Claimable (0x03)";
  if (b === null) return "None";
  return `Invalid (${b})`;
}

/**
 * C3 Complete Post-Publication Verifier.
 * Strictly requires ALL 9 criteria:
 * 1. Confirmed circuit ID.
 * 2. ownerOf(circuitId) confirms publisher ownership.
 * 3. circuitInfo(circuitId) returns exact dimensions (128, 2, 0, 2257).
 * 4. netlist(circuitId) retrieves on-chain SSTORE2 bytecode.
 * 5. Netlist length is exactly 15,799 bytes.
 * 6. Keccak-256 and SHA-256 match canonical digests.
 * 7. Live eval() executes against all boundary & interior vectors.
 * 8. Strict 7-rule ABI decoder parses returned bytes.
 * 9. Live output matches local TAP-02 and expected status 100%.
 */
export async function runCompletePostPublicationVerification(
  client: Pick<PublicClient, "readContract">,
  circuitId: bigint,
  publisherAddress: Address
): Promise<PostPublicationVerificationResult> {
  // 1. Authoritative Candidate Circuit Verification (Metadata & Netlist Hashes)
  const candidateCheck = await verifyCandidateCircuit(client, circuitId, publisherAddress);
  if (!candidateCheck.verified) {
    return {
      state: "VERIFICATION_FAILED",
      circuitId,
      metadataVerified: Boolean(candidateCheck.dimensions),
      netlistHashVerified: Boolean(candidateCheck.keccak256),
      parityResults: [],
      error: `METADATA_OR_HASH_VERIFICATION_FAILED: ${candidateCheck.reason}`,
    };
  }

  // 2. Parity Engine on Multi-Vector Boundary Suite
  const adapter = new MainnetTapeOutAdapter({
    chainId: 196,
    processorAddress: MAINNET_CONTRACTS.LINGXI_PROCESSOR,
    circuitId,
  });

  const vectors = getAuthoritativeParityVectors();
  const parityResults: ParityVectorResult[] = [];
  let allVectorsPassed = true;

  for (const vec of vectors) {
    const localByteVal = statusByte(vec.lastCheckIn, vec.inactivity, vec.grace, vec.now);
    const packed = packInputs(vec.lastCheckIn, vec.inactivity, vec.grace, vec.now);
    const packedHex = `0x${Buffer.from(packed).toString("hex")}` as `0x${string}`;

    try {
      const rawOutput = await client.readContract({
        address: MAINNET_CONTRACTS.LINGXI_PROCESSOR,
        abi: processorAbi,
        functionName: "eval",
        args: [circuitId, packedHex],
      });

      const decodedByte = parseRawStatusByte(rawOutput);
      const passed =
        decodedByte !== TapeOutStatusByte.Invalid &&
        decodedByte === vec.expectedByte &&
        decodedByte === (localByteVal as unknown as TapeOutStatusByte);

      if (!passed) {
        allVectorsPassed = false;
      }

      parityResults.push({
        name: vec.name,
        expectedByte: vec.expectedByte,
        expectedLabel: vec.expectedLabel,
        decodedByte,
        actualLabel: formatStatusByteLabel(decodedByte),
        localByte: localByteVal as unknown as TapeOutStatusByte,
        passed,
      });
    } catch (evalErr: any) {
      allVectorsPassed = false;
      parityResults.push({
        name: vec.name,
        expectedByte: vec.expectedByte,
        expectedLabel: vec.expectedLabel,
        decodedByte: null,
        actualLabel: "EVAL_REVERTED_OR_FAILED",
        localByte: localByteVal as unknown as TapeOutStatusByte,
        passed: false,
        error: evalErr?.message ?? "eval() call threw",
      });
    }
  }

  if (!allVectorsPassed) {
    return {
      state: "VERIFICATION_FAILED",
      circuitId,
      metadataVerified: true,
      netlistHashVerified: true,
      parityResults,
      error: "PARITY_MISMATCH: One or more eval() test vectors did not match expected TAP-02 hardware status.",
    };
  }

  return {
    state: "VERIFIED",
    circuitId,
    metadataVerified: true,
    netlistHashVerified: true,
    parityResults,
  };
}
