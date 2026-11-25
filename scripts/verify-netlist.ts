import { keccak256, sha256 } from "viem";

import {
  EXPECTED_GATE_COUNT,
  EXPECTED_NETLIST_BYTE_LENGTH,
  EXPECTED_NETLIST_KECCAK256,
  EXPECTED_NETLIST_SHA256,
  TapeOutStatusByte,
  verifyNetlistIntegrity,
  verifyVaultStatusLocally,
} from "../tapeout/verifier.ts";
import { buildStatusNetlist } from "../tapeout/netlist.ts";
import { PACKING_WITNESS } from "../tapeout/status.ts";

function main() {
  console.log("============================================================");
  console.log("SIGNATURE — Reproducible Netlist Integrity Verification");
  console.log("============================================================");

  console.log("\n[1/4] Rebuilding Status Netlist from Source...");
  const startTime = Date.now();
  const netlist = buildStatusNetlist();
  const elapsedMs = Date.now() - startTime;
  console.log(`[PASS] Netlist synthesized in ${elapsedMs}ms`);
  console.log(`       - Input bits (nIn):    ${netlist.nIn}`);
  console.log(`       - Output bits (nOut):  ${netlist.nOut}`);
  console.log(`       - State bits (nState): ${netlist.nState}`);
  console.log(`       - Total NAND records:  ${netlist.nand}`);
  console.log(`       - Binary byte length:  ${netlist.bytes.length} bytes`);

  console.log("\n[2/4] Verifying Dimensions & Gate Count...");
  if (netlist.nand !== EXPECTED_GATE_COUNT) {
    console.error(
      `[FAIL] Gate count mismatch: expected ${EXPECTED_GATE_COUNT}, got ${netlist.nand}`,
    );
    process.exit(1);
  }
  if (netlist.bytes.length !== EXPECTED_NETLIST_BYTE_LENGTH) {
    console.error(
      `[FAIL] Byte length mismatch: expected ${EXPECTED_NETLIST_BYTE_LENGTH}, got ${netlist.bytes.length}`,
    );
    process.exit(1);
  }
  console.log(`[PASS] Gate count matches exact expected: ${EXPECTED_GATE_COUNT}`);
  console.log(`[PASS] Byte length matches exact expected: ${EXPECTED_NETLIST_BYTE_LENGTH}`);

  console.log("\n[3/4] Computing Cryptographic Hashes (via public viem)...");
  const computedKeccak = keccak256(netlist.bytes);
  const computedSha = sha256(netlist.bytes);

  console.log(`       - Computed Keccak-256: ${computedKeccak}`);
  console.log(`       - Expected Keccak-256: ${EXPECTED_NETLIST_KECCAK256}`);
  console.log(`       - Computed SHA-256:    ${computedSha}`);
  console.log(`       - Expected SHA-256:    ${EXPECTED_NETLIST_SHA256}`);

  const integrity = verifyNetlistIntegrity(netlist.bytes);
  if (!integrity.isValid) {
    console.error("[FAIL] Cryptographic integrity verification failed:");
    for (const err of integrity.errors) {
      console.error(`       - ${err}`);
    }
    process.exit(1);
  }
  console.log("[PASS] Keccak-256 matches pinned hash 100%");
  console.log("[PASS] SHA-256 matches pinned hash 100%");

  console.log("\n[4/4] Verifying Functional Evaluation Vectors...");
  // Test 1: Section 4 Packing Witness -> 0x03 (Claimable)
  const witnessResult = verifyVaultStatusLocally({
    lastCheckIn: PACKING_WITNESS.lastCheckIn,
    inactivityPeriod: PACKING_WITNESS.inactivityPeriod,
    gracePeriod: PACKING_WITNESS.gracePeriod,
    now: PACKING_WITNESS.now,
  });
  if (witnessResult.tapeoutStatus !== TapeOutStatusByte.Claimable) {
    console.error(
      `[FAIL] Packing witness failed: expected 0x03, received 0x0${witnessResult.tapeoutStatus}`,
    );
    process.exit(1);
  }
  console.log("[PASS] Section 4 packing witness evaluates to Claimable (0x03)");

  // Test 2: Active State
  const activeResult = verifyVaultStatusLocally({
    lastCheckIn: 1_000_000n,
    inactivityPeriod: 600n,
    gracePeriod: 300n,
    now: 1_000_500n,
  });
  if (activeResult.tapeoutStatus !== TapeOutStatusByte.Active) {
    console.error(`[FAIL] Active vector failed: expected 0x01, received 0x0${activeResult.tapeoutStatus}`);
    process.exit(1);
  }
  console.log("[PASS] Active interior evaluates to Active (0x01)");

  // Test 3: Grace State
  const graceResult = verifyVaultStatusLocally({
    lastCheckIn: 1_000_000n,
    inactivityPeriod: 600n,
    gracePeriod: 300n,
    now: 1_000_700n,
  });
  if (graceResult.tapeoutStatus !== TapeOutStatusByte.Grace) {
    console.error(`[FAIL] Grace vector failed: expected 0x02, received 0x0${graceResult.tapeoutStatus}`);
    process.exit(1);
  }
  console.log("[PASS] Grace interior evaluates to Grace (0x02)");

  console.log("\n============================================================");
  console.log("NETLIST INTEGRITY VERIFICATION: 100% PASS");
  console.log("The synthesized netlist is bit-for-bit identical to the pinned specification.");
  console.log("============================================================");
}

main();
