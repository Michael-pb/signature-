import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";

import {
  CIRCUIT_PARAMETERS,
  EXPECTED_GATE_COUNT,
  EXPECTED_NETLIST_BYTE_LENGTH,
  EXPECTED_NETLIST_KECCAK256,
  EXPECTED_NETLIST_SHA256,
  MainnetTapeOutAdapter,
  normalizeSolidityToTapeOut,
  normalizeTapeOutToSolidity,
  parseRawStatusByte,
  SolidityVaultStatus,
  TapeOutStatusByte,
  verifyNetlistIntegrity,
  verifyVaultStatusLocally,
} from "../tapeout/verifier.ts";
import { buildStatusNetlist } from "../tapeout/netlist.ts";
import { PACKING_WITNESS } from "../tapeout/status.ts";

const CANONICAL_NETLIST = buildStatusNetlist();

describe("TapeOut Verifier & Integrity", () => {
  it("verifies the canonical netlist dimensions and gate count", () => {
    assert.equal(CANONICAL_NETLIST.bytes.length, EXPECTED_NETLIST_BYTE_LENGTH);
    assert.equal(CANONICAL_NETLIST.nand, EXPECTED_GATE_COUNT);
    assert.equal(CANONICAL_NETLIST.nIn, CIRCUIT_PARAMETERS.nIn);
    assert.equal(CANONICAL_NETLIST.nOut, CIRCUIT_PARAMETERS.nOut);
    assert.equal(CANONICAL_NETLIST.nState, CIRCUIT_PARAMETERS.nState);
  });

  it("verifies the canonical netlist against pinned Keccak-256 and SHA-256 hashes", () => {
    const integrity = verifyNetlistIntegrity(CANONICAL_NETLIST.bytes);
    assert.equal(integrity.isValid, true);
    assert.equal(integrity.errors.length, 0);
    assert.equal(
      integrity.keccak256.toLowerCase(),
      EXPECTED_NETLIST_KECCAK256.toLowerCase(),
    );
    assert.equal(
      integrity.sha256.toLowerCase(),
      EXPECTED_NETLIST_SHA256.toLowerCase(),
    );
  });

  it("detects and flags tampered or truncated netlist bytes", () => {
    const tampered = new Uint8Array(CANONICAL_NETLIST.bytes);
    tampered[100] = (tampered[100]! ^ 0xff) & 0xff; // Flip bits at byte 100

    const integrity = verifyNetlistIntegrity(tampered);
    assert.equal(integrity.isValid, false);
    assert.ok(integrity.errors.length > 0);

    const result = verifyVaultStatusLocally(
      {
        lastCheckIn: 1_000_000n,
        inactivityPeriod: 600n,
        gracePeriod: 300n,
        now: 1_000_100n,
      },
      SolidityVaultStatus.Active,
      { ...CANONICAL_NETLIST, bytes: tampered },
    );

    assert.equal(result.state, "TAMPERED_NETLIST");
    assert.equal(result.netlistHashVerified, false);
  });

  it("normalizes Solidity status enum and TapeOut status bytes reversibly", () => {
    assert.equal(
      normalizeSolidityToTapeOut(SolidityVaultStatus.Active),
      TapeOutStatusByte.Active,
    );
    assert.equal(
      normalizeSolidityToTapeOut(SolidityVaultStatus.Grace),
      TapeOutStatusByte.Grace,
    );
    assert.equal(
      normalizeSolidityToTapeOut(SolidityVaultStatus.Claimable),
      TapeOutStatusByte.Claimable,
    );
    assert.equal(normalizeSolidityToTapeOut(99), TapeOutStatusByte.Invalid);

    assert.equal(
      normalizeTapeOutToSolidity(TapeOutStatusByte.Active),
      SolidityVaultStatus.Active,
    );
    assert.equal(
      normalizeTapeOutToSolidity(TapeOutStatusByte.Grace),
      SolidityVaultStatus.Grace,
    );
    assert.equal(
      normalizeTapeOutToSolidity(TapeOutStatusByte.Claimable),
      SolidityVaultStatus.Claimable,
    );
    assert.equal(normalizeTapeOutToSolidity(TapeOutStatusByte.Invalid), null);
    assert.equal(normalizeTapeOutToSolidity(0x04), null);
  });
});

describe("TapeOut & Solidity Lifecycle Boundary Tests", () => {
  const lastCheckIn = 1_000_000n;
  const inactivityPeriod = 86_400n; // 1 day
  const gracePeriod = 43_200n; // 12 hours
  const checkInDeadline = lastCheckIn + inactivityPeriod; // 1_086_400
  const graceDeadline = checkInDeadline + gracePeriod; // 1_129_600

  it("verifies Active interior: now well before checkInDeadline", () => {
    const res = verifyVaultStatusLocally(
      {
        lastCheckIn,
        inactivityPeriod,
        gracePeriod,
        now: lastCheckIn + 100n,
      },
      SolidityVaultStatus.Active,
    );
    assert.equal(res.state, "VERIFIED");
    assert.equal(res.tapeoutStatus, TapeOutStatusByte.Active);
    assert.equal(res.solidityEquivalent, SolidityVaultStatus.Active);
  });

  it("verifies boundary: now immediately before checkInDeadline (C - 1) -> Active", () => {
    const res = verifyVaultStatusLocally(
      {
        lastCheckIn,
        inactivityPeriod,
        gracePeriod,
        now: checkInDeadline - 1n,
      },
      SolidityVaultStatus.Active,
    );
    assert.equal(res.state, "VERIFIED");
    assert.equal(res.tapeoutStatus, TapeOutStatusByte.Active);
    assert.equal(res.solidityEquivalent, SolidityVaultStatus.Active);
  });

  it("verifies boundary: now exactly at checkInDeadline (C) -> Active", () => {
    const res = verifyVaultStatusLocally(
      {
        lastCheckIn,
        inactivityPeriod,
        gracePeriod,
        now: checkInDeadline,
      },
      SolidityVaultStatus.Active,
    );
    assert.equal(res.state, "VERIFIED");
    assert.equal(res.tapeoutStatus, TapeOutStatusByte.Active);
    assert.equal(res.solidityEquivalent, SolidityVaultStatus.Active);
  });

  it("verifies boundary: now immediately after checkInDeadline (C + 1) -> Grace", () => {
    const res = verifyVaultStatusLocally(
      {
        lastCheckIn,
        inactivityPeriod,
        gracePeriod,
        now: checkInDeadline + 1n,
      },
      SolidityVaultStatus.Grace,
    );
    assert.equal(res.state, "VERIFIED");
    assert.equal(res.tapeoutStatus, TapeOutStatusByte.Grace);
    assert.equal(res.solidityEquivalent, SolidityVaultStatus.Grace);
  });

  it("verifies boundary: now immediately before graceDeadline (G - 1) -> Grace", () => {
    const res = verifyVaultStatusLocally(
      {
        lastCheckIn,
        inactivityPeriod,
        gracePeriod,
        now: graceDeadline - 1n,
      },
      SolidityVaultStatus.Grace,
    );
    assert.equal(res.state, "VERIFIED");
    assert.equal(res.tapeoutStatus, TapeOutStatusByte.Grace);
    assert.equal(res.solidityEquivalent, SolidityVaultStatus.Grace);
  });

  it("verifies boundary: now exactly at graceDeadline (G) -> Grace", () => {
    const res = verifyVaultStatusLocally(
      {
        lastCheckIn,
        inactivityPeriod,
        gracePeriod,
        now: graceDeadline,
      },
      SolidityVaultStatus.Grace,
    );
    assert.equal(res.state, "VERIFIED");
    assert.equal(res.tapeoutStatus, TapeOutStatusByte.Grace);
    assert.equal(res.solidityEquivalent, SolidityVaultStatus.Grace);
  });

  it("verifies boundary: now immediately after graceDeadline (G + 1) -> Claimable", () => {
    const res = verifyVaultStatusLocally(
      {
        lastCheckIn,
        inactivityPeriod,
        gracePeriod,
        now: graceDeadline + 1n,
      },
      SolidityVaultStatus.Claimable,
    );
    assert.equal(res.state, "VERIFIED");
    assert.equal(res.tapeoutStatus, TapeOutStatusByte.Claimable);
    assert.equal(res.solidityEquivalent, SolidityVaultStatus.Claimable);
  });

  it("verifies Claimable interior: now far past graceDeadline -> Claimable", () => {
    const res = verifyVaultStatusLocally(
      {
        lastCheckIn,
        inactivityPeriod,
        gracePeriod,
        now: graceDeadline + 10_000n,
      },
      SolidityVaultStatus.Claimable,
    );
    assert.equal(res.state, "VERIFIED");
    assert.equal(res.tapeoutStatus, TapeOutStatusByte.Claimable);
    assert.equal(res.solidityEquivalent, SolidityVaultStatus.Claimable);
  });

  it("evaluates Section 4 packing witness correctly to Claimable (0x03)", () => {
    const res = verifyVaultStatusLocally({
      lastCheckIn: PACKING_WITNESS.lastCheckIn,
      inactivityPeriod: PACKING_WITNESS.inactivityPeriod,
      gracePeriod: PACKING_WITNESS.gracePeriod,
      now: PACKING_WITNESS.now,
    });
    assert.equal(res.tapeoutStatus, TapeOutStatusByte.Claimable);
  });
});

describe("TapeOut Invalid Inputs & Desynchronization Handling", () => {
  it("rejects inactivity period below minimum (599s) with Invalid output (0x00)", () => {
    const res = verifyVaultStatusLocally({
      lastCheckIn: 1_000_000n,
      inactivityPeriod: 599n,
      gracePeriod: 300n,
      now: 1_000_100n,
    });
    assert.equal(res.state, "INVALID_OUTPUT");
    assert.equal(res.tapeoutStatus, TapeOutStatusByte.Invalid);
    assert.equal(res.solidityEquivalent, null);
  });

  it("rejects grace period below minimum (299s) with Invalid output (0x00)", () => {
    const res = verifyVaultStatusLocally({
      lastCheckIn: 1_000_000n,
      inactivityPeriod: 600n,
      gracePeriod: 299n,
      now: 1_000_100n,
    });
    assert.equal(res.state, "INVALID_OUTPUT");
    assert.equal(res.tapeoutStatus, TapeOutStatusByte.Invalid);
  });

  it("rejects values exceeding uint32 range gracefully without EVM panic", () => {
    const res = verifyVaultStatusLocally({
      lastCheckIn: 1_000_000n,
      inactivityPeriod: 600n,
      gracePeriod: 300n,
      now: 4_294_967_296n, // 2^32
    });
    assert.equal(res.state, "INVALID_OUTPUT");
    assert.equal(res.rawTapeoutByte, 0);
  });

  it("flags DESYNCHRONIZED when TapeOut output disagrees with expected Solidity status", () => {
    // Input is Active, but caller provides Grace as expected status
    const res = verifyVaultStatusLocally(
      {
        lastCheckIn: 1_000_000n,
        inactivityPeriod: 600n,
        gracePeriod: 300n,
        now: 1_000_100n, // Active
      },
      SolidityVaultStatus.Grace, // Deliberately mismatching expected
    );
    assert.equal(res.state, "DESYNCHRONIZED");
    assert.equal(res.matchesSolidity, false);
    assert.equal(res.tapeoutStatus, TapeOutStatusByte.Active);
    assert.ok(res.reason?.includes("State mismatch"));
  });
});

describe("Mainnet Evaluator Adapter (Provisional vs Confirmed)", () => {
  it("reports publication unconfirmed when circuitId is missing", () => {
    const adapter = new MainnetTapeOutAdapter({
      chainId: 196,
      processorAddress: "0xf70d324da8c1c4cb0de3ff147e53e7e9db543c4e",
    });
    assert.equal(adapter.isPublicationConfirmed(), false);
    assert.throws(
      () => adapter.encodeEvalCalldata(new Uint8Array(16)),
      /without a confirmed circuit ID/,
    );
  });

  it("encodes valid eval calldata when circuit is confirmed", () => {
    const adapter = new MainnetTapeOutAdapter({
      chainId: 196,
      processorAddress: "0xf70d324da8c1c4cb0de3ff147e53e7e9db543c4e",
      circuitId: 23n, // Provisional test ID
    });
    assert.equal(adapter.isPublicationConfirmed(), true);
    const inputs = new Uint8Array(16);
    inputs[0] = 0x42;
    const calldata = adapter.encodeEvalCalldata(inputs);
    assert.ok(calldata.startsWith("0x934d06ea"));
    // 4 bytes selector + 4 ABI words (circuitId, offset, length, 32-byte padded data) = 10 + 64 * 4 = 266 hex characters
    assert.equal(calldata.length, 10 + 64 * 4);
  });

  it("standalone parseRawStatusByte helper correctly parses raw numbers and 1-byte hex strings", () => {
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
    assert.equal(
      parseRawStatusByte(null as unknown as number),
      TapeOutStatusByte.Invalid,
    );
    assert.equal(
      parseRawStatusByte(undefined as unknown as string),
      TapeOutStatusByte.Invalid,
    );
  });

  it("strictly enforces EVM ABI dynamic bytes format in decodeEvalOutput and rejects shortcuts", () => {
    const adapter = new MainnetTapeOutAdapter();

    // Helper to build standard 192-char dynamic bytes return
    // Word 0 (64 hex): offset
    // Word 1 (64 hex): length
    // Word 2 (64 hex): data word (status byte + padding)
    const buildDynamic = (
      offsetHex: string,
      lenHex: string,
      word2Hex: string,
    ) =>
      "0x" +
      offsetHex.padStart(64, "0") +
      lenHex.padStart(64, "0") +
      word2Hex;

    const validWord2 = (statusHex: string) => statusHex + "0".repeat(62);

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
    assert.equal(
      adapter.decodeEvalOutput(dynamic03),
      TapeOutStatusByte.Claimable,
    );

    // Also valid with uppercase 0X
    assert.equal(
      adapter.decodeEvalOutput(dynamic01.replace("0x", "0X")),
      TapeOutStatusByte.Active,
    );

    // 3. Declared length != 1 must return Invalid (e.g. 0, 2, 32)
    const zeroLen = buildDynamic("20", "0", "0".repeat(64));
    assert.equal(adapter.decodeEvalOutput(zeroLen), TapeOutStatusByte.Invalid);

    const len2 = buildDynamic("20", "2", "0102" + "0".repeat(60));
    assert.equal(adapter.decodeEvalOutput(len2), TapeOutStatusByte.Invalid);

    const len32 = buildDynamic("20", "20", validWord2("01"));
    assert.equal(adapter.decodeEvalOutput(len32), TapeOutStatusByte.Invalid);

    // 4. Nonzero padding in Word 2 (bytes 1..31 must be strictly zero)
    // Nonzero at byte 1 (hex index 130..132)
    const nonZeroPaddingByte1 = buildDynamic(
      "20",
      "1",
      "01ff" + "0".repeat(58),
    );
    assert.equal(
      adapter.decodeEvalOutput(nonZeroPaddingByte1),
      TapeOutStatusByte.Invalid,
    );

    // Nonzero at byte 31 (hex index 190..192)
    const nonZeroPaddingByte31 = buildDynamic(
      "20",
      "1",
      "01" + "0".repeat(60) + "01",
    );
    assert.equal(
      adapter.decodeEvalOutput(nonZeroPaddingByte31),
      TapeOutStatusByte.Invalid,
    );

    // Nonzero in middle of padding
    const nonZeroPaddingMid = buildDynamic(
      "20",
      "1",
      "01" + "0".repeat(20) + "ab" + "0".repeat(40),
    );
    assert.equal(
      adapter.decodeEvalOutput(nonZeroPaddingMid),
      TapeOutStatusByte.Invalid,
    );

    // 5. Invalid offset word (e.g. offset 0x00, 0x40, 0x60 instead of strictly 0x20 = 32)
    const invalidOffset00 = buildDynamic("0", "1", validWord2("01"));
    assert.equal(
      adapter.decodeEvalOutput(invalidOffset00),
      TapeOutStatusByte.Invalid,
    );

    const invalidOffset40 = buildDynamic("40", "1", validWord2("01"));
    assert.equal(
      adapter.decodeEvalOutput(invalidOffset40),
      TapeOutStatusByte.Invalid,
    );

    const invalidOffset60 = buildDynamic("60", "1", validWord2("01"));
    assert.equal(
      adapter.decodeEvalOutput(invalidOffset60),
      TapeOutStatusByte.Invalid,
    );

    // 6. Truncated output (< 192 hex chars)
    assert.equal(adapter.decodeEvalOutput(""), TapeOutStatusByte.Invalid);
    assert.equal(adapter.decodeEvalOutput("0x"), TapeOutStatusByte.Invalid);

    // 128 chars: Word 0 + Word 1 only, no Word 2
    const truncated128 = "0x" + "20".padStart(64, "0") + "1".padStart(64, "0");
    assert.equal(
      adapter.decodeEvalOutput(truncated128),
      TapeOutStatusByte.Invalid,
    );

    // 160 chars: Word 0 + Word 1 + half of Word 2
    const truncated160 = truncated128 + "01".padEnd(32, "0");
    assert.equal(
      adapter.decodeEvalOutput(truncated160),
      TapeOutStatusByte.Invalid,
    );

    // 190 chars: 2 chars short of 192
    const truncated190 = dynamic01.slice(0, -2);
    assert.equal(
      adapter.decodeEvalOutput(truncated190),
      TapeOutStatusByte.Invalid,
    );

    // 7. Oversized or Trailing data (> 192 hex chars)
    const trailingGarbage2 = dynamic01 + "ff"; // 194 chars
    assert.equal(
      adapter.decodeEvalOutput(trailingGarbage2),
      TapeOutStatusByte.Invalid,
    );

    const trailingGarbage64 = dynamic01 + "0".repeat(64); // 256 chars (4 words)
    assert.equal(
      adapter.decodeEvalOutput(trailingGarbage64),
      TapeOutStatusByte.Invalid,
    );

    // 8. Unexpected status byte values in dynamic payload
    const dynamic00 = buildDynamic("20", "1", validWord2("00"));
    assert.equal(
      adapter.decodeEvalOutput(dynamic00),
      TapeOutStatusByte.Invalid,
    );

    const dynamic04 = buildDynamic("20", "1", validWord2("04"));
    assert.equal(
      adapter.decodeEvalOutput(dynamic04),
      TapeOutStatusByte.Invalid,
    );

    const dynamicFF = buildDynamic("20", "1", validWord2("ff"));
    assert.equal(
      adapter.decodeEvalOutput(dynamicFF),
      TapeOutStatusByte.Invalid,
    );

    // 9. Malformed / Non-hex characters
    const malformedChars = dynamic01.slice(0, -2) + "zz";
    assert.equal(
      adapter.decodeEvalOutput(malformedChars),
      TapeOutStatusByte.Invalid,
    );

    const malformedInOffset =
      "0x" +
      "20".padStart(63, "0") +
      "g" +
      "1".padStart(64, "0") +
      validWord2("01");
    assert.equal(
      adapter.decodeEvalOutput(malformedInOffset),
      TapeOutStatusByte.Invalid,
    );

    // 10. Non-string inputs
    assert.equal(
      adapter.decodeEvalOutput(null as unknown as string),
      TapeOutStatusByte.Invalid,
    );
    assert.equal(
      adapter.decodeEvalOutput(undefined as unknown as string),
      TapeOutStatusByte.Invalid,
    );
  });
});
