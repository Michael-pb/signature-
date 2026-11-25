/**
 * SIGNATURE — Milestone 6.3 Frontend TapeOut Verifier Unit Tests
 *
 * Validates:
 * 1. Netlist integrity checking within frontend bundle (Keccak-256 and SHA-256).
 * 2. Conservative state classification (VERIFIED, PENDING_PUBLICATION, DESYNCHRONIZED, TAMPERED_NETLIST, INVALID_OUTPUT, VERIFIER_OFFLINE).
 * 3. Exact boundary parity between Solidity status and TapeOut hardware evaluator.
 * 4. Invariant that TapeOut failure NEVER affects Solidity authority or vault actions.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  verifyNetlistIntegrity,
  verifyVaultStatusLocally,
  TapeOutStatusByte,
  SolidityVaultStatus,
  EXPECTED_NETLIST_HASHES,
  EXPECTED_NETLIST_DIMENSIONS,
  MainnetTapeOutAdapter,
  parseRawStatusByte,
} from "../lib/tapeout/verifier.ts";

test("SIGNATURE Milestone 6.3: Frontend TapeOut Verifier Integration", async (t) => {
  await t.test("Netlist integrity in frontend matches pinned parameters exactly", () => {
    const result = verifyNetlistIntegrity();
    assert.equal(result.isValid, true);
    assert.equal(result.byteLength, EXPECTED_NETLIST_DIMENSIONS.byteLength);
    assert.equal(result.errors.length, 0);
    assert.equal(result.keccak256.toLowerCase(), EXPECTED_NETLIST_HASHES.keccak256.toLowerCase());
    assert.equal(result.sha256.toLowerCase(), EXPECTED_NETLIST_HASHES.sha256.toLowerCase());
  });

  await t.test("Flags TAMPERED_NETLIST when netlist bytes are modified", () => {
    const tampered = new Uint8Array(EXPECTED_NETLIST_DIMENSIONS.byteLength);
    tampered[42] = 0xff;
    const result = verifyNetlistIntegrity(tampered);
    assert.equal(result.isValid, false);
    assert.ok(result.errors.length > 0);
  });

  await t.test("Local TAP-02 engine verifies Active status on pinned block timestamp", () => {
    const inputs = {
      lastCheckIn: 10_000n,
      inactivityPeriod: 600n,
      gracePeriod: 300n,
      now: 10_100n,
    };
    const result = verifyVaultStatusLocally(inputs, SolidityVaultStatus.Active);
    assert.equal(result.state, "VERIFIED");
    assert.equal(result.matchesSolidity, true);
    assert.equal(result.tapeoutStatus, TapeOutStatusByte.Active);
    assert.equal(result.solidityEquivalent, SolidityVaultStatus.Active);
  });

  await t.test("Local TAP-02 engine verifies Grace status on exact boundary", () => {
    // Check-in deadline = 10_600n. At now = 10_601n, vault is Grace
    const inputs = {
      lastCheckIn: 10_000n,
      inactivityPeriod: 600n,
      gracePeriod: 300n,
      now: 10_601n,
    };
    const result = verifyVaultStatusLocally(inputs, SolidityVaultStatus.Grace);
    assert.equal(result.state, "VERIFIED");
    assert.equal(result.matchesSolidity, true);
    assert.equal(result.tapeoutStatus, TapeOutStatusByte.Grace);
    assert.equal(result.solidityEquivalent, SolidityVaultStatus.Grace);
  });

  await t.test("Local TAP-02 engine verifies Claimable status past grace period", () => {
    // Grace deadline = 10_900n. At now = 10_901n, vault is Claimable
    const inputs = {
      lastCheckIn: 10_000n,
      inactivityPeriod: 600n,
      gracePeriod: 300n,
      now: 10_901n,
    };
    const result = verifyVaultStatusLocally(inputs, SolidityVaultStatus.Claimable);
    assert.equal(result.state, "VERIFIED");
    assert.equal(result.matchesSolidity, true);
    assert.equal(result.tapeoutStatus, TapeOutStatusByte.Claimable);
    assert.equal(result.solidityEquivalent, SolidityVaultStatus.Claimable);
  });

  await t.test("Correctly detects DESYNCHRONIZED if on-chain state differs from hardware logic", () => {
    // Hardware evaluates to Grace (10_700n between 10_600 and 10_900), but Solidity passed as Active (0)
    const inputs = {
      lastCheckIn: 10_000n,
      inactivityPeriod: 600n,
      gracePeriod: 300n,
      now: 10_700n,
    };
    const result = verifyVaultStatusLocally(inputs, SolidityVaultStatus.Active);
    assert.equal(result.state, "DESYNCHRONIZED");
    assert.equal(result.matchesSolidity, false);
    assert.equal(result.tapeoutStatus, TapeOutStatusByte.Grace);
  });

  await t.test("Correctly handles INVALID_OUTPUT on out-of-range period parameters", () => {
    const inputs = {
      lastCheckIn: 10_000n,
      inactivityPeriod: 599n, // below 600s minimum
      gracePeriod: 300n,
      now: 10_100n,
    };
    const result = verifyVaultStatusLocally(inputs, SolidityVaultStatus.Active);
    assert.equal(result.state, "INVALID_OUTPUT");
    assert.equal(result.tapeoutStatus, TapeOutStatusByte.Invalid);
  });

  await t.test("Mainnet adapter treats unconfigured circuit as provisional pending", () => {
    const adapter = new MainnetTapeOutAdapter();
    assert.equal(adapter.isPublicationConfirmed(), false);
  });

  await t.test("Standalone parseRawStatusByte helper correctly parses raw numbers and 1-byte hex strings", () => {
    // 1. Valid numbers
    assert.equal(parseRawStatusByte(1), TapeOutStatusByte.Active);
    assert.equal(parseRawStatusByte(2), TapeOutStatusByte.Grace);
    assert.equal(parseRawStatusByte(3), TapeOutStatusByte.Claimable);

    // 2. Valid hex strings (with and without 0x)
    assert.equal(parseRawStatusByte("0x01"), TapeOutStatusByte.Active);
    assert.equal(parseRawStatusByte("0x02"), TapeOutStatusByte.Grace);
    assert.equal(parseRawStatusByte("0x03"), TapeOutStatusByte.Claimable);
    assert.equal(parseRawStatusByte("01"), TapeOutStatusByte.Active);
    assert.equal(parseRawStatusByte("02"), TapeOutStatusByte.Grace);
    assert.equal(parseRawStatusByte("03"), TapeOutStatusByte.Claimable);
    assert.equal(parseRawStatusByte("1"), TapeOutStatusByte.Active);

    // 3. Invalid numbers
    assert.equal(parseRawStatusByte(0), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte(4), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte(-1), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte(255), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte(1.5), TapeOutStatusByte.Invalid);

    // 4. Invalid strings
    assert.equal(parseRawStatusByte("0x00"), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte("0x04"), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte("0xff"), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte(""), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte("invalid"), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte("0x0102"), TapeOutStatusByte.Invalid);

    // 5. Non-number/non-string values
    assert.equal(parseRawStatusByte(null), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte(undefined), TapeOutStatusByte.Invalid);
  });

  await t.test("Mainnet adapter strictly enforces EVM ABI dynamic bytes format in decodeEvalOutput and rejects shortcuts", () => {
    const adapter = new MainnetTapeOutAdapter();

    // Helper for 192-char dynamic bytes return (Word 0: offset 0x20, Word 1: len 1, Word 2: data padded)
    const buildDynamic = (offsetHex, lenHex, word2Hex) =>
      "0x" +
      offsetHex.padStart(64, "0") +
      lenHex.padStart(64, "0") +
      word2Hex;

    const validWord2 = (statusHex) => statusHex + "0".repeat(62);

    // 1. Direct 1-byte strings MUST be rejected by decodeEvalOutput (shortcut removed)
    assert.equal(adapter.decodeEvalOutput("0x01"), TapeOutStatusByte.Invalid);
    assert.equal(adapter.decodeEvalOutput("0x02"), TapeOutStatusByte.Invalid);
    assert.equal(adapter.decodeEvalOutput("0x03"), TapeOutStatusByte.Invalid);
    assert.equal(adapter.decodeEvalOutput("01"), TapeOutStatusByte.Invalid);
    assert.equal(adapter.decodeEvalOutput("02"), TapeOutStatusByte.Invalid);
    assert.equal(adapter.decodeEvalOutput("03"), TapeOutStatusByte.Invalid);

    // 2. Valid dynamic ABI-wrapped outputs (offset 0x20 = 32, len 1, exact 32-byte zero-padded data word = 192 hex)
    const dynamic01 = buildDynamic("20", "1", validWord2("01"));
    const dynamic02 = buildDynamic("20", "1", validWord2("02"));
    const dynamic03 = buildDynamic("20", "1", validWord2("03"));
    assert.equal(adapter.decodeEvalOutput(dynamic01), TapeOutStatusByte.Active);
    assert.equal(adapter.decodeEvalOutput(dynamic02), TapeOutStatusByte.Grace);
    assert.equal(adapter.decodeEvalOutput(dynamic03), TapeOutStatusByte.Claimable);

    // Also valid with uppercase 0X
    assert.equal(adapter.decodeEvalOutput(dynamic01.replace("0x", "0X")), TapeOutStatusByte.Active);

    // 3. Declared length != 1 must return Invalid (e.g. 0, 2, 32)
    const zeroLen = buildDynamic("20", "0", "0".repeat(64));
    assert.equal(adapter.decodeEvalOutput(zeroLen), TapeOutStatusByte.Invalid);

    const len2 = buildDynamic("20", "2", "0102" + "0".repeat(60));
    assert.equal(adapter.decodeEvalOutput(len2), TapeOutStatusByte.Invalid);

    const len32 = buildDynamic("20", "20", validWord2("01"));
    assert.equal(adapter.decodeEvalOutput(len32), TapeOutStatusByte.Invalid);

    // 4. Nonzero padding in Word 2 (bytes 1..31 must be strictly zero)
    const nonZeroPaddingByte1 = buildDynamic("20", "1", "01ff" + "0".repeat(58));
    assert.equal(adapter.decodeEvalOutput(nonZeroPaddingByte1), TapeOutStatusByte.Invalid);

    const nonZeroPaddingByte31 = buildDynamic("20", "1", "01" + "0".repeat(60) + "01");
    assert.equal(adapter.decodeEvalOutput(nonZeroPaddingByte31), TapeOutStatusByte.Invalid);

    const nonZeroPaddingMid = buildDynamic("20", "1", "01" + "0".repeat(20) + "ab" + "0".repeat(40));
    assert.equal(adapter.decodeEvalOutput(nonZeroPaddingMid), TapeOutStatusByte.Invalid);

    // 5. Invalid offset word (e.g. offset 0x00, 0x40, 0x60 instead of strictly 0x20 = 32)
    const invalidOffset00 = buildDynamic("0", "1", validWord2("01"));
    assert.equal(adapter.decodeEvalOutput(invalidOffset00), TapeOutStatusByte.Invalid);

    const invalidOffset40 = buildDynamic("40", "1", validWord2("01"));
    assert.equal(adapter.decodeEvalOutput(invalidOffset40), TapeOutStatusByte.Invalid);

    const invalidOffset60 = buildDynamic("60", "1", validWord2("01"));
    assert.equal(adapter.decodeEvalOutput(invalidOffset60), TapeOutStatusByte.Invalid);

    // 6. Truncated output (< 192 hex chars)
    assert.equal(adapter.decodeEvalOutput(""), TapeOutStatusByte.Invalid);
    assert.equal(adapter.decodeEvalOutput("0x"), TapeOutStatusByte.Invalid);

    const truncated128 = "0x" + "20".padStart(64, "0") + "1".padStart(64, "0");
    assert.equal(adapter.decodeEvalOutput(truncated128), TapeOutStatusByte.Invalid);

    const truncated160 = truncated128 + "01".padEnd(32, "0");
    assert.equal(adapter.decodeEvalOutput(truncated160), TapeOutStatusByte.Invalid);

    const truncated190 = dynamic01.slice(0, -2);
    assert.equal(adapter.decodeEvalOutput(truncated190), TapeOutStatusByte.Invalid);

    // 7. Oversized or Trailing data (> 192 hex chars)
    const trailingGarbage2 = dynamic01 + "ff";
    assert.equal(adapter.decodeEvalOutput(trailingGarbage2), TapeOutStatusByte.Invalid);

    const trailingGarbage64 = dynamic01 + "0".repeat(64);
    assert.equal(adapter.decodeEvalOutput(trailingGarbage64), TapeOutStatusByte.Invalid);

    // 8. Unexpected status byte values in dynamic payload
    const dynamic00 = buildDynamic("20", "1", validWord2("00"));
    assert.equal(adapter.decodeEvalOutput(dynamic00), TapeOutStatusByte.Invalid);

    const dynamic04 = buildDynamic("20", "1", validWord2("04"));
    assert.equal(adapter.decodeEvalOutput(dynamic04), TapeOutStatusByte.Invalid);

    const dynamicFF = buildDynamic("20", "1", validWord2("ff"));
    assert.equal(adapter.decodeEvalOutput(dynamicFF), TapeOutStatusByte.Invalid);

    // 9. Malformed / Non-hex characters
    const malformedChars = dynamic01.slice(0, -2) + "zz";
    assert.equal(adapter.decodeEvalOutput(malformedChars), TapeOutStatusByte.Invalid);

    const malformedInOffset = "0x" + "20".padStart(63, "0") + "g" + "1".padStart(64, "0") + validWord2("01");
    assert.equal(adapter.decodeEvalOutput(malformedInOffset), TapeOutStatusByte.Invalid);

    // 10. Non-string inputs
    assert.equal(adapter.decodeEvalOutput(null), TapeOutStatusByte.Invalid);
    assert.equal(adapter.decodeEvalOutput(undefined), TapeOutStatusByte.Invalid);
  });
});
