import test from "node:test";
import assert from "node:assert/strict";

import {
  xLayerMainnet,
  MAINNET_CONTRACTS,
  PUBLICATION_CONSTANTS,
  isMainnetChainId,
} from "../lib/xlayer-mainnet.ts";

import {
  EXPECTED_NETLIST_BYTE_LENGTH,
  EXPECTED_GATE_COUNT,
  EXPECTED_NETLIST_KECCAK256,
  EXPECTED_NETLIST_SHA256,
  CIRCUIT_PARAMETERS,
  TapeOutStatusByte,
  verifyNetlistIntegrity,
  MainnetTapeOutAdapter,
  parseRawStatusByte,
} from "../lib/tapeout/verifier.ts";

import { buildStatusNetlist } from "../lib/tapeout/netlist.ts";
import { PACKING_WITNESS, packInputs, statusByte } from "../lib/tapeout/status.ts";

import {
  validateMintLog,
  validateBurnLog,
  validateCircuitMintLog,
  reconcileTransactionOnChain,
  fetchActualNonce,
  validateReplacementTx,
} from "../lib/tapeout/tx-controller.ts";

import {
  PROCESSOR_DEPLOYMENT_BLOCK,
  MAX_LOG_CHUNK_BLOCKS,
  scanHistoricalTransferLogs,
  verifyCandidateCircuit,
  recoverWorkflowState,
} from "../lib/tapeout/recovery.ts";

import {
  getAuthoritativeParityVectors,
  runCompletePostPublicationVerification,
} from "../lib/tapeout/post-publication-verifier.ts";

import {
  resolveFeePerGas,
  runStepPreflight,
  runStep4Preflight,
} from "../lib/tapeout/preflight.ts";

const TEST_PUBLISHER = "0xb754d46a605acbeb963a972cfe74662d9aed0323";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

test("SIGNATURE Milestone 6.4.5.4: Transaction Identity, Boundary & Replacement Verification Suite", async (t) => {

  // =========================================================================
  // F-01: Correct Transaction Identity and Nonce Tracking (Scenarios 1, 2, 3, 4, 10)
  // =========================================================================

  await t.test("Scenario 1: Concurrent wallet transaction consumes pre-observed nonce; tracker binds actual broadcast nonce", async () => {
    // Initial state: sender nonce was 10.
    // While prompt was open, concurrent external tx mined with nonce 10.
    // Wallet actually signs and broadcasts with actual nonce 11.
    const mockBroadcastHash = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    const mockClient = {
      getTransactionReceipt: async () => null,
      getTransaction: async ({ hash }) => {
        assert.equal(hash, mockBroadcastHash);
        return {
          hash: mockBroadcastHash,
          from: TEST_PUBLISHER,
          nonce: 11, // Actual broadcast nonce
          chainId: 196,
        };
      },
      getTransactionCount: async () => 11, // Nonce 10 was consumed by concurrent tx, latest is 11
    };

    // Actual nonce is recovered from transaction object on RPC
    const actualNonce = await fetchActualNonce(mockClient, mockBroadcastHash);
    assert.equal(actualNonce, 11);

    const tracker = {
      chainId: 196,
      sender: TEST_PUBLISHER,
      hash: mockBroadcastHash,
      nonce: actualNonce, // Bound to actual nonce 11, NOT stale 10
      step: 1,
      submittedAt: Date.now(),
      status: "mining",
    };

    // Reconciler checks on-chain: currentNonce (11) <= actualNonce (11) -> transaction is pending in mempool!
    // It does NOT falsely trigger RECOVERY_PAUSED because it did not rely on stale pre-fetched nonce 10!
    const recon = await reconcileTransactionOnChain(mockClient, tracker);
    assert.equal(recon.status, "pending");
  });

  await t.test("Scenario 2: Actual nonce is recovered directly from returned transaction hash", async () => {
    const mockHash = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const mockClient = {
      getTransaction: async ({ hash }) => ({
        hash,
        from: TEST_PUBLISHER,
        nonce: 42,
        chainId: 196,
      }),
    };

    const nonce = await fetchActualNonce(mockClient, mockHash);
    assert.equal(nonce, 42);
  });

  await t.test("Scenario 3: Transaction not yet indexed on RPC; tracker remains locked with nonce unconfirmed", async () => {
    const mockHash = "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
    const mockClient = {
      getTransactionReceipt: async () => null,
      getTransaction: async () => {
        throw new Error("TransactionNotFoundError: Transaction could not be found.");
      },
      getTransactionCount: async () => 50,
    };

    const tracker = {
      chainId: 196,
      sender: TEST_PUBLISHER,
      hash: mockHash,
      nonce: undefined, // Nonce unconfirmed
      step: 1,
      submittedAt: Date.now(),
      status: "mining",
    };

    // Reconciler must NOT guess nonce or falsely pause; it must preserve pending lock!
    const recon = await reconcileTransactionOnChain(mockClient, tracker);
    assert.equal(recon.status, "pending");
    assert.equal(recon.actualNonce, undefined);
  });

  await t.test("Scenario 4: Receipt confirms by original hash", async () => {
    const mockHash = "0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
    const mockReceipt = {
      transactionHash: mockHash,
      blockNumber: 76822000n,
      status: "success",
      logs: [],
    };

    const mockClient = {
      getTransactionReceipt: async ({ hash }) => {
        assert.equal(hash, mockHash);
        return mockReceipt;
      },
    };

    const tracker = {
      chainId: 196,
      sender: TEST_PUBLISHER,
      hash: mockHash,
      nonce: 5,
      step: 1,
      submittedAt: Date.now(),
      status: "mining",
    };

    const recon = await reconcileTransactionOnChain(mockClient, tracker);
    assert.equal(recon.status, "confirmed");
    assert.equal(recon.receipt.status, "success");
    assert.equal(recon.receipt.transactionHash, mockHash);
  });

  await t.test("Scenario 10: Reload with hash persisted but nonce unknown remains safely recoverable", async () => {
    const mockHash = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
    let attempts = 0;

    const mockClient = {
      getTransactionReceipt: async () => null,
      getTransaction: async () => {
        attempts++;
        if (attempts === 1) return null; // not indexed yet on reload attempt 1
        return { hash: mockHash, from: TEST_PUBLISHER, nonce: 77, chainId: 196 };
      },
      getTransactionCount: async () => 77,
    };

    const tracker = {
      chainId: 196,
      sender: TEST_PUBLISHER,
      hash: mockHash,
      nonce: undefined, // Unknown nonce persisted in sessionStorage
      step: 2,
      submittedAt: Date.now(),
      status: "mining",
    };

    // Attempt 1: Not yet indexed -> remains pending
    const recon1 = await reconcileTransactionOnChain(mockClient, tracker);
    assert.equal(recon1.status, "pending");

    // Attempt 2: Indexed -> actualNonce recovered as 77, mempool confirmed
    const recon2 = await reconcileTransactionOnChain(mockClient, tracker);
    assert.equal(recon2.status, "pending");
    assert.equal(recon2.actualNonce, 77);
  });

  // =========================================================================
  // F-03: Safe Replacement Transaction Matching (Scenarios 5, 6, 7)
  // =========================================================================

  await t.test("Scenario 5: Matching speed-up replacement is accepted only after full transaction matching", async () => {
    const origHash = "0x1111111111111111111111111111111111111111111111111111111111111111";
    const repHash = "0x2222222222222222222222222222222222222222222222222222222222222222";
    const target = MAINNET_CONTRACTS.TRANSISTOR_PROXY;
    const calldata = "0x12345678";
    const value = 0n;
    const nonce = 15;

    const repTx = {
      hash: repHash,
      from: TEST_PUBLISHER,
      to: target,
      input: calldata,
      value: 0n,
      nonce: 15,
      chainId: 196,
    };

    const repReceipt = {
      transactionHash: repHash,
      status: "success",
      blockNumber: 76822500n,
      logs: [],
    };

    // Verify all 7 invariant matching criteria
    const match = validateReplacementTx(repTx, {
      sender: TEST_PUBLISHER,
      target,
      calldata,
      value,
      nonce,
      chainId: 196,
    });
    assert.equal(match.valid, true);

    const mockClient = {
      getTransactionReceipt: async ({ hash }) => {
        if (hash === origHash) return null; // original hash dropped
        if (hash === repHash) return repReceipt; // replacement mined
        return null;
      },
      getTransaction: async ({ hash }) => {
        if (hash === repHash) return repTx;
        return null;
      },
      getTransactionCount: async () => 16, // Nonce consumed
    };

    const tracker = {
      chainId: 196,
      sender: TEST_PUBLISHER,
      hash: origHash,
      replacedByHash: repHash, // Tracked from onReplaced
      nonce: 15,
      step: 2,
      submittedAt: Date.now(),
      status: "mining",
      expectedTarget: target,
      expectedCalldata: calldata,
      expectedValue: value,
    };

    const recon = await reconcileTransactionOnChain(mockClient, tracker);
    assert.equal(recon.status, "confirmed");
    assert.equal(recon.receipt.transactionHash, repHash);
  });

  await t.test("Scenario 6: Replacement with wrong target, calldata, value, sender, chain, or nonce pauses safely", () => {
    const valid = {
      from: TEST_PUBLISHER,
      to: MAINNET_CONTRACTS.BEM_TOKEN,
      input: "0x095ea7b300000000000000000000000092dfda52386386be40efd7becb545139372c713900000000000000000000000000000000000000000000000000000000000f4240",
      value: 0n,
      nonce: 20,
      chainId: 196,
    };

    const expected = {
      sender: TEST_PUBLISHER,
      target: MAINNET_CONTRACTS.BEM_TOKEN,
      calldata: valid.input,
      value: 0n,
      nonce: 20,
      chainId: 196,
    };

    assert.equal(validateReplacementTx(valid, expected).valid, true);

    // 1. Wrong chain
    assert.equal(
      validateReplacementTx({ ...valid, chainId: 1 }, expected).valid,
      false
    );
    // 2. Wrong sender
    assert.equal(
      validateReplacementTx({ ...valid, from: ZERO_ADDRESS }, expected).valid,
      false
    );
    // 3. Wrong nonce
    assert.equal(
      validateReplacementTx({ ...valid, nonce: 21 }, expected).valid,
      false
    );
    // 4. Wrong target contract
    assert.equal(
      validateReplacementTx({ ...valid, to: MAINNET_CONTRACTS.TRANSISTOR_PROXY }, expected).valid,
      false
    );
    // 5. Wrong calldata (e.g. transfer instead of approve)
    assert.equal(
      validateReplacementTx({ ...valid, input: "0xa9059cbb" }, expected).valid,
      false
    );
    // 6. Wrong native value
    assert.equal(
      validateReplacementTx({ ...valid, value: 1000n }, expected).valid,
      false
    );
  });

  await t.test("Scenario 7: Cancelled or unknown replacement pauses safely into RECOVERY_PAUSED", async () => {
    const origHash = "0x3333333333333333333333333333333333333333333333333333333333333333";
    const cancelHash = "0x4444444444444444444444444444444444444444444444444444444444444444";

    // Cancel transaction: 0 value transfer to self, empty data
    const cancelTx = {
      hash: cancelHash,
      from: TEST_PUBLISHER,
      to: TEST_PUBLISHER,
      input: "0x",
      value: 0n,
      nonce: 30,
      chainId: 196,
    };

    const cancelReceipt = {
      transactionHash: cancelHash,
      status: "success",
      logs: [],
    };

    const mockClient = {
      getTransactionReceipt: async ({ hash }) => {
        if (hash === origHash) return null;
        if (hash === cancelHash) return cancelReceipt;
        return null;
      },
      getTransaction: async ({ hash }) => {
        if (hash === cancelHash) return cancelTx;
        return null;
      },
      getTransactionCount: async () => 31, // Nonce consumed
    };

    const tracker = {
      chainId: 196,
      sender: TEST_PUBLISHER,
      hash: origHash,
      replacedByHash: cancelHash,
      nonce: 30,
      step: 1,
      submittedAt: Date.now(),
      status: "mining",
      expectedTarget: MAINNET_CONTRACTS.BEM_TOKEN,
      expectedCalldata: "0x123456",
      expectedValue: 0n,
    };

    const recon = await reconcileTransactionOnChain(mockClient, tracker);
    assert.equal(recon.status, "recovery_paused");
    assert.match(recon.error, /REPLACEMENT_MISMATCH/);
  });

  // =========================================================================
  // F-02: Complete Runtime Lifecycle Boundaries (Scenarios 8, 9)
  // =========================================================================

  await t.test("Scenario 8: Runtime parity includes G−1 and all six boundary vectors", () => {
    const vectors = getAuthoritativeParityVectors();

    // Verify exactly 9 vectors (Packing Witness + 2 Interiors + 6 Boundaries)
    assert.equal(vectors.length, 9);

    const boundaryTimestamps = [
      { name: "C-1", now: 1599n, expectedByte: TapeOutStatusByte.Active },
      { name: "C",   now: 1600n, expectedByte: TapeOutStatusByte.Active },
      { name: "C+1", now: 1601n, expectedByte: TapeOutStatusByte.Grace },
      { name: "G-1", now: 1899n, expectedByte: TapeOutStatusByte.Grace },
      { name: "G",   now: 1900n, expectedByte: TapeOutStatusByte.Grace },
      { name: "G+1", now: 1901n, expectedByte: TapeOutStatusByte.Claimable },
    ];

    for (const b of boundaryTimestamps) {
      const match = vectors.find((v) => v.now === b.now);
      assert.ok(match, `Missing boundary vector timestamp ${b.name} (${b.now.toString()}) in getAuthoritativeParityVectors()!`);
      assert.equal(match.expectedByte, b.expectedByte, `Boundary vector ${b.name} expectedByte mismatch!`);

      // Verify exact matching against Solidity status reference
      const localByte = statusByte(match.lastCheckIn, match.inactivity, match.grace, match.now);
      assert.equal(localByte, Number(b.expectedByte), `Local TAP-02 disagrees on boundary ${b.name}!`);
    }
  });

  await t.test("Scenario 9: Missing any boundary vector causes completeness test to fail", () => {
    const verifyCompleteness = (vecs) => {
      const requiredNows = [1599n, 1600n, 1601n, 1899n, 1900n, 1901n];
      for (const required of requiredNows) {
        if (!vecs.some((v) => v.now === required)) {
          throw new Error(`COMPLETENESS_CHECK_FAILED: Missing boundary timestamp ${required}`);
        }
      }
      return true;
    };

    const completeVectors = getAuthoritativeParityVectors();
    assert.equal(verifyCompleteness(completeVectors), true);

    // Omit G-1 (1899n) as in the previous review finding
    const incompleteVectors = completeVectors.filter((v) => v.now !== 1899n);
    assert.throws(
      () => verifyCompleteness(incompleteVectors),
      /COMPLETENESS_CHECK_FAILED: Missing boundary timestamp 1899/
    );
  });

  // =========================================================================
  // Core Architecture, Event Evidence & Gas Policies (Preserved Invariants)
  // =========================================================================

  await t.test("Tx2 & Tx4 Event-First Validation Invariants", () => {
    const validMint = {
      address: MAINNET_CONTRACTS.TRANSISTOR_PROXY,
      args: {
        operator: TEST_PUBLISHER,
        from: ZERO_ADDRESS,
        to: TEST_PUBLISHER,
        id: 0n,
        value: 2257n,
      },
    };
    assert.equal(validateMintLog(validMint, TEST_PUBLISHER).valid, true);

    const validBurn = {
      address: MAINNET_CONTRACTS.TRANSISTOR_PROXY,
      args: {
        operator: MAINNET_CONTRACTS.LINGXI_PROCESSOR,
        from: TEST_PUBLISHER,
        to: ZERO_ADDRESS,
        id: 0n,
        value: 2257n,
      },
    };
    assert.equal(validateBurnLog(validBurn, TEST_PUBLISHER).valid, true);

    const validCircuitMint = {
      address: MAINNET_CONTRACTS.LINGXI_PROCESSOR,
      args: {
        from: ZERO_ADDRESS,
        to: TEST_PUBLISHER,
        tokenId: 23n,
      },
    };
    const cCheck = validateCircuitMintLog(validCircuitMint, TEST_PUBLISHER);
    assert.equal(cCheck.valid, true);
    assert.equal(cCheck.circuitId, 23n);
  });

  await t.test("Bounded 100-Block Log Scanning & Processor Deployment Floor", async () => {
    assert.equal(PROCESSOR_DEPLOYMENT_BLOCK, 75968095n);
    assert.equal(MAX_LOG_CHUNK_BLOCKS, 100n);

    let chunksCalled = 0;
    const mockClient = {
      getLogs: async ({ fromBlock, toBlock }) => {
        const span = toBlock - fromBlock + 1n;
        assert.ok(span <= 100n, `Chunk span ${span} exceeded 100 block maximum!`);
        chunksCalled++;
        return [];
      },
    };

    const scan = await scanHistoricalTransferLogs(mockClient, {
      address: TEST_PUBLISHER,
      targetContract: MAINNET_CONTRACTS.LINGXI_PROCESSOR,
      eventAbi: "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
      fromBlock: 75968095n,
      toBlock: 75968295n, // 201 blocks -> 3 chunks
      chunkSize: 100n,
    });

    assert.equal(scan.success, true);
    assert.equal(chunksCalled, 3);
  });

  await t.test("Tx4 Unified Gas Policy & In-Memory Canonical Netlist Synthesis", async () => {
    assert.equal(PUBLICATION_CONSTANTS.PLAUSIBILITY_GAS_FLOOR, 3_100_000n);
    assert.equal(PUBLICATION_CONSTANTS.CONFIGURED_GAS_CEILING, 8_500_000n);
    assert.equal(PUBLICATION_CONSTANTS.BUFFER_PERCENT, 15n);
    assert.equal(PUBLICATION_CONSTANTS.TAPEOUT_FEE_WEI, 1_300_000_000_000_000n);
    assert.equal(PUBLICATION_CONSTANTS.EXPECTED_CALLDATA_BYTES, 15940);
    assert.equal(PUBLICATION_CONSTANTS.EXPECTED_CALLDATA_HEX_LENGTH, 31882);

    // Verify 15% buffer calculation on live 6.77M estimate
    const liveEstimate = 6_773_974n;
    const bufferedLive = (liveEstimate * 115n) / 100n; // 7,790,070n
    assert.equal(bufferedLive, 7_790_070n);
    assert.ok(bufferedLive <= PUBLICATION_CONSTANTS.CONFIGURED_GAS_CEILING, "Live 6.77M estimate buffered must fit under 8.5M ceiling");

    // Verify that an estimate exceeding ceiling fails preflight
    const excessiveEstimate = 7_500_000n;
    const bufferedExcessive = (excessiveEstimate * 115n) / 100n; // 8,625,000n
    assert.ok(bufferedExcessive > PUBLICATION_CONSTANTS.CONFIGURED_GAS_CEILING, "Excessive estimate must exceed ceiling");

    const netlist = buildStatusNetlist();
    assert.equal(netlist.bytes.length, EXPECTED_NETLIST_BYTE_LENGTH);
    assert.equal(netlist.nand, EXPECTED_GATE_COUNT);

    const integrity = verifyNetlistIntegrity(netlist.bytes);
    assert.equal(integrity.isValid, true);
    assert.equal(integrity.keccak256, EXPECTED_NETLIST_KECCAK256);
    assert.equal(integrity.sha256, EXPECTED_NETLIST_SHA256);
  });

  // =========================================================================
  // Milestone 6.4.8: Live Eval Decoding, Recovery Scan & State Transition Suite
  // =========================================================================

  await t.test("Milestone 6.4.8: parseRawStatusByte decodes Viem readContract results and rejects invalid", () => {
    // 1. Viem-decoded valid strings
    assert.equal(parseRawStatusByte("0x01"), TapeOutStatusByte.Active);
    assert.equal(parseRawStatusByte("0x02"), TapeOutStatusByte.Grace);
    assert.equal(parseRawStatusByte("0x03"), TapeOutStatusByte.Claimable);
    assert.equal(parseRawStatusByte("01"), TapeOutStatusByte.Active);
    assert.equal(parseRawStatusByte("02"), TapeOutStatusByte.Grace);
    assert.equal(parseRawStatusByte("03"), TapeOutStatusByte.Claimable);

    // 2. Invalid decoded outputs
    assert.equal(parseRawStatusByte("0x00"), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte("0x04"), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte("0x0001"), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte(""), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte("0x"), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte("invalid"), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte(null), TapeOutStatusByte.Invalid);
    assert.equal(parseRawStatusByte(undefined), TapeOutStatusByte.Invalid);
  });

  await t.test("Milestone 6.4.8: Strict raw ABI decoder continues rejecting short strings and enforcing dynamic bytes rules", () => {
    const adapter = new MainnetTapeOutAdapter();
    // Direct 1-byte strings must be rejected by decodeEvalOutput (strict ABI word validation preserved)
    assert.equal(adapter.decodeEvalOutput("0x01"), TapeOutStatusByte.Invalid);
    assert.equal(adapter.decodeEvalOutput("0x02"), TapeOutStatusByte.Invalid);
    assert.equal(adapter.decodeEvalOutput("0x03"), TapeOutStatusByte.Invalid);
    assert.equal(adapter.decodeEvalOutput("01"), TapeOutStatusByte.Invalid);

    // Raw 192-char ABI envelope with offset 32, len 1, status 0x01 passes
    const validWord2 = "01" + "0".repeat(62);
    const validAbi192 = "0x" + (32).toString(16).padStart(64, "0") + (1).toString(16).padStart(64, "0") + validWord2;
    assert.equal(adapter.decodeEvalOutput(validAbi192), TapeOutStatusByte.Active);
  });

  await t.test("Milestone 6.4.8: Recovery scans 1-indexed registry from 1 through nextId, skips 0, and handles reverts safely", async () => {
    const queries = [];
    const mockNetlistHex = `0x${Buffer.from(buildStatusNetlist().bytes).toString("hex")}`;

    const mockClient = {
      getBalance: async () => 10_000_000_000_000_000n,
      readContract: async ({ address, functionName, args }) => {
        if (functionName === "balanceOf" && address === MAINNET_CONTRACTS.BEM_TOKEN) return 10_000_000n;
        if (functionName === "allowance" && address === MAINNET_CONTRACTS.BEM_TOKEN) return 1_000_000n;
        if (functionName === "balanceOf" && address === MAINNET_CONTRACTS.TRANSISTOR_PROXY) return 0n;
        if (functionName === "isApprovedForAll" && address === MAINNET_CONTRACTS.TRANSISTOR_PROXY) return true;
        if (functionName === "balanceOf" && address === MAINNET_CONTRACTS.LINGXI_PROCESSOR) return 1n; // Owns 1 circuit
        if (functionName === "nextId") return 24n; // Highest minted ID is 24

        if (functionName === "ownerOf") {
          const id = args[0];
          queries.push(id);
          // Circuit 0 should never be queried.
          // Circuits 1..23 owned by someone else, or revert if burned.
          if (id === 13n) {
            const revertErr = new Error("execution reverted");
            revertErr.name = "ContractFunctionExecutionError";
            throw revertErr;
          }
          if (id === 24n) {
            return TEST_PUBLISHER; // Target circuit owned by publisher
          }
          return "0x1111111111111111111111111111111111111111"; // Someone else
        }

        if (functionName === "circuitInfo" && args[0] === 24n) {
          return [128, 2, 0, 2257];
        }

        if (functionName === "netlist" && args[0] === 24n) {
          return mockNetlistHex;
        }

        throw new Error(`Unexpected call: ${functionName}`);
      },
    };

    const res = await recoverWorkflowState(mockClient, { address: TEST_PUBLISHER });
    // 1. Circuit 0 must NOT be queried
    assert.ok(!queries.includes(0n), "Circuit 0 must not be queried (1-indexed registry)");
    // 2. Starts from ID 1
    assert.equal(queries[0], 1n);
    // 3. Highest ID 24n must be queried
    assert.ok(queries.includes(24n), "Must scan up to and including nextId (24n)");
    // 4. Safely recovered Step 5 with confirmed circuit ID 24n
    assert.equal(res.step, 5);
    assert.equal(res.isRecoveryPaused, false);
    assert.equal(res.recoveryReason, null);
    assert.equal(res.confirmedCircuitId, 24n);
    assert.equal(res.needsParityVerification, true);
  });

  await t.test("Milestone 6.4.8: Verification failure cannot produce VERIFIED", async () => {
    // Mock client where circuit returns mismatch on an eval vector
    const mockNetlistHex = `0x${Buffer.from(buildStatusNetlist().bytes).toString("hex")}`;
    const mockClient = {
      readContract: async ({ functionName, args }) => {
        if (functionName === "ownerOf") return TEST_PUBLISHER;
        if (functionName === "circuitInfo") return [128, 2, 0, 2257];
        if (functionName === "netlist") return mockNetlistHex;
        if (functionName === "eval") {
          // Returns 0x00 (invalid) for all vectors
          return "0x00";
        }
        throw new Error(`Unexpected function ${functionName}`);
      },
    };

    const verif = await runCompletePostPublicationVerification(mockClient, 24n, TEST_PUBLISHER);
    assert.equal(verif.state, "VERIFICATION_FAILED");
    assert.notEqual(verif.state, "VERIFIED");
    assert.ok(verif.error?.includes("PARITY_MISMATCH"));
    assert.ok(verif.parityResults.every(r => !r.passed));
  });

  await t.test("Milestone 6.4.8: Complete post-publication verification produces VERIFIED when all vectors match", async () => {
    const netlist = buildStatusNetlist();
    const mockNetlistHex = `0x${Buffer.from(netlist.bytes).toString("hex")}`;
    const mockClient = {
      readContract: async ({ functionName, args }) => {
        if (functionName === "ownerOf") return TEST_PUBLISHER;
        if (functionName === "circuitInfo") return [128, 2, 0, 2257];
        if (functionName === "netlist") return mockNetlistHex;
        if (functionName === "eval") {
          const inputHex = args[1];
          const inputBytes = Buffer.from(inputHex.slice(2), "hex");
          // Calculate expected local byte
          const expected = statusByte(
            BigInt(inputBytes.readUInt32LE(0)),
            BigInt(inputBytes.readUInt32LE(4)),
            BigInt(inputBytes.readUInt32LE(8)),
            BigInt(inputBytes.readUInt32LE(12))
          );
          // Return viem-decoded hex string format
          return `0x0${expected}`;
        }
        throw new Error(`Unexpected function ${functionName}`);
      },
    };

    const verif = await runCompletePostPublicationVerification(mockClient, 24n, TEST_PUBLISHER);
    assert.equal(verif.state, "VERIFIED");
    assert.equal(verif.metadataVerified, true);
    assert.equal(verif.netlistHashVerified, true);
    assert.equal(verif.parityResults.length, 9);
    assert.ok(verif.parityResults.every(r => r.passed));
  });
});
