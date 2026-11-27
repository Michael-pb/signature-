import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertDeploymentTargetAllowed,
  assertGitCheckpointForDeployment,
  assertGitCheckpointUnchanged,
  assertImmutableLayout,
  assertRecordPathSafe,
  checkOverwriteGuard,
  classifyInitializeError,
  flattenImmutableReferences,
  isForceOverwriteAllowed,
  mapBuildInfoSourcePath,
  parseOptimizerEnabled,
  resolveDeploymentTarget,
  resolveGitCheckpoint,
  selectDeploymentBuildInfo,
  validateDeploymentNetwork,
  verifyBuildInfoSources,
  verifyRuntimeBytecode,
  type BuildInfoEntry,
} from "../scripts/deploy-factory.js";

describe("Deployment Network Guard", function () {
  it("allows X Layer Testnet name with exact chain ID 1952", function () {
    const result = validateDeploymentNetwork("xlayerTestnet", 1952);
    assert.equal(result.networkName, "xlayerTestnet");
    assert.equal(result.chainId, 1952);
    assert.equal(result.isTestnet, true);
    assert.equal(result.isLocal, false);

    // Also support BigInt chain ID as returned by Viem getChainId()
    const resultBigInt = validateDeploymentNetwork("xlayerTestnet", 1952n);
    assert.equal(resultBigInt.chainId, 1952);
    assert.equal(resultBigInt.isTestnet, true);
  });

  it("rejects X Layer Testnet name with incorrect chain ID", function () {
    assert.throws(
      () => validateDeploymentNetwork("xlayerTestnet", 1953),
      (err: Error) => {
        assert.match(err.message, /CHAIN_ID_MISMATCH/);
        assert.match(err.message, /Expected 1952/);
        return true;
      }
    );

    assert.throws(
      () => validateDeploymentNetwork("xlayerTestnet", 1),
      (err: Error) => {
        assert.match(err.message, /CHAIN_ID_MISMATCH/);
        assert.match(err.message, /Expected 1952/);
        return true;
      }
    );

    assert.throws(
      () => validateDeploymentNetwork("xlayerTestnet", 31337),
      (err: Error) => {
        assert.match(err.message, /CHAIN_ID_MISMATCH/);
        assert.match(err.message, /Expected 1952/);
        return true;
      }
    );
  });

  it("rejects production networks including X Layer Mainnet (196) and mainnet names", function () {
    // Exact X Layer Mainnet chain ID 196
    assert.throws(
      () => validateDeploymentNetwork("xlayerMainnet", 196),
      (err: Error) => {
        assert.match(err.message, /UNAUTHORIZED_NETWORK/);
        assert.match(err.message, /Production network detected/);
        return true;
      }
    );

    // Chain ID 196 even if network name is spoofed as xlayerTestnet
    assert.throws(
      () => validateDeploymentNetwork("xlayerTestnet", 196),
      (err: Error) => {
        assert.match(err.message, /UNAUTHORIZED_NETWORK/);
        assert.match(err.message, /Production network detected/);
        return true;
      }
    );

    // Ethereum Mainnet name
    assert.throws(
      () => validateDeploymentNetwork("mainnet", 1),
      (err: Error) => {
        assert.match(err.message, /UNAUTHORIZED_NETWORK/);
        assert.match(err.message, /Production network detected/);
        return true;
      }
    );

    // Hardhat Mainnet profile
    assert.throws(
      () => validateDeploymentNetwork("hardhatMainnet", 1),
      (err: Error) => {
        assert.match(err.message, /UNAUTHORIZED_NETWORK/);
        assert.match(err.message, /Production network detected/);
        return true;
      }
    );
  });

  it("rejects unknown network names", function () {
    assert.throws(
      () => validateDeploymentNetwork("sepolia", 11155111),
      (err: Error) => {
        assert.match(err.message, /UNAUTHORIZED_NETWORK/);
        assert.match(err.message, /not permitted/);
        return true;
      }
    );

    assert.throws(
      () => validateDeploymentNetwork("arbitrum", 42161),
      (err: Error) => {
        assert.match(err.message, /UNAUTHORIZED_NETWORK/);
        return true;
      }
    );

    assert.throws(
      () => validateDeploymentNetwork("hardhatOp", 10),
      (err: Error) => {
        assert.match(err.message, /UNAUTHORIZED_NETWORK/);
        return true;
      }
    );
  });

  it("allows local Hardhat networks with chain ID 31337 for simulation", function () {
    const localhostResult = validateDeploymentNetwork("localhost", 31337);
    assert.equal(localhostResult.networkName, "localhost");
    assert.equal(localhostResult.chainId, 31337);
    assert.equal(localhostResult.isTestnet, false);
    assert.equal(localhostResult.isLocal, true);

    const defaultResult = validateDeploymentNetwork("default", 31337n);
    assert.equal(defaultResult.networkName, "default");
    assert.equal(defaultResult.chainId, 31337);
    assert.equal(defaultResult.isTestnet, false);
    assert.equal(defaultResult.isLocal, true);
  });

  it("resolves the v1 testnet target to the original record and legacy env var (7.6G F1)", function () {
    const t = resolveDeploymentTarget(true, "v1");
    assert.equal(t.recordFilename, "xlayer-testnet.json");
    assert.equal(t.frontendEnvVar, "NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS");
    assert.equal(t.vaultVersion, 1);
  });

  it("resolves the v2 testnet target to the SEPARATE v2 record and the *_V2 env var (7.6G F1)", function () {
    const t = resolveDeploymentTarget(true, "v2");
    assert.equal(t.recordFilename, "xlayer-testnet-v2.json");
    assert.equal(t.frontendEnvVar, "NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2");
    assert.equal(t.vaultVersion, 2);
  });

  it("requires an explicit variant on testnet and rejects invalid variants (7.6G F1)", function () {
    assert.throws(() => resolveDeploymentTarget(true, undefined), /DEPLOY_VARIANT_REQUIRED/);
    assert.throws(() => resolveDeploymentTarget(true, ""), /DEPLOY_VARIANT_REQUIRED/);
    assert.throws(() => resolveDeploymentTarget(true, "v3"), /DEPLOY_VARIANT_INVALID/);
    // Local simulation defaults to v1 and always uses the local record.
    const local = resolveDeploymentTarget(false, undefined);
    assert.equal(local.recordFilename, "hardhat-simulated.json");
    const localV2 = resolveDeploymentTarget(false, "v2");
    assert.equal(localV2.recordFilename, "hardhat-simulated.json");
    assert.equal(localV2.frontendEnvVar, "NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS_V2");
  });

  it("never lets a v2 target resolve to the v1 record path (7.6G F1)", function () {
    const v2 = resolveDeploymentTarget(true, "v2");
    assert.throws(
      () => assertRecordPathSafe(v2, "/repo/deployments/xlayer-testnet.json"),
      /V2_RECORD_PATH_VIOLATION/
    );
    // The correct v2 path passes, and the v1 target passes against its own record.
    assertRecordPathSafe(v2, "/repo/deployments/xlayer-testnet-v2.json");
    assertRecordPathSafe(resolveDeploymentTarget(true, "v1"), "/repo/deployments/xlayer-testnet.json");
  });

  it("refuses v1 testnet deployment outright, before any record state is considered (v1 closure)", function () {
    const v1 = resolveDeploymentTarget(true, "v1");
    assert.equal(isForceOverwriteAllowed(v1), false);
    assert.throws(
      () => assertDeploymentTargetAllowed(v1),
      (err: Error) => {
        assert.match(err.message, /V1_TESTNET_DEPLOYMENT_REFUSED/);
        assert.match(err.message, /not supported through this script/);
        assert.match(err.message, /immutable through this script/);
        assert.match(err.message, /FORCE_DEPLOY cannot bypass/);
        assert.match(err.message, /preserved, not redeployed/);
        return true;
      }
    );
    // The v2 testnet target and every local target remain allowed.
    assertDeploymentTargetAllowed(resolveDeploymentTarget(true, "v2"));
    assertDeploymentTargetAllowed(resolveDeploymentTarget(false, undefined));
    assertDeploymentTargetAllowed(resolveDeploymentTarget(false, "v1"));
    assertDeploymentTargetAllowed(resolveDeploymentTarget(false, "v2"));
  });

  it("refuses v1 testnet deployment with a VALID existing record, with and without FORCE_DEPLOY (v1 closure)", function () {
    const v1 = resolveDeploymentTarget(true, "v1");
    const existing = { factoryAddress: "0x848711E2741A3bdBaCd03b8E5b759eD82494b404" };
    assert.throws(() => checkOverwriteGuard(v1, existing, true), /V1_TESTNET_DEPLOYMENT_REFUSED/);
    assert.throws(() => checkOverwriteGuard(v1, existing, false), /V1_TESTNET_DEPLOYMENT_REFUSED/);
  });

  it("refuses v1 testnet deployment when the record is MISSING, with and without FORCE_DEPLOY (v1 closure)", function () {
    const v1 = resolveDeploymentTarget(true, "v1");
    // main() passes null when the record file cannot be read (missing file).
    assert.throws(() => checkOverwriteGuard(v1, null, true), /V1_TESTNET_DEPLOYMENT_REFUSED/);
    assert.throws(() => checkOverwriteGuard(v1, null, false), /V1_TESTNET_DEPLOYMENT_REFUSED/);
  });

  it("refuses v1 testnet deployment when the record is EMPTY or CORRUPTED (v1 closure)", function () {
    const v1 = resolveDeploymentTarget(true, "v1");
    // main() passes null when JSON.parse fails (empty or corrupted file);
    // these object shapes cover records that parse but carry no valid
    // factory address. Every one must be refused, never "proceed".
    const corruptedShapes: Array<{ factoryAddress?: unknown } | null> = [
      null,
      {},
      { factoryAddress: undefined },
      { factoryAddress: "" },
      { factoryAddress: "not-an-address" },
      { factoryAddress: "0x0000000000000000000000000000000000000000" },
      { factoryAddress: 12345 },
    ];
    for (const shape of corruptedShapes) {
      assert.throws(() => checkOverwriteGuard(v1, shape, true), /V1_TESTNET_DEPLOYMENT_REFUSED/);
      assert.throws(() => checkOverwriteGuard(v1, shape, false), /V1_TESTNET_DEPLOYMENT_REFUSED/);
    }
  });

  it("still allows FORCE_DEPLOY overwrites for the v2 record and the local record (7.6G F1 fix)", function () {
    const existing = { factoryAddress: "0x1111111111111111111111111111111111111111" };
    const v2 = resolveDeploymentTarget(true, "v2");
    assert.equal(isForceOverwriteAllowed(v2), true);
    assert.equal(checkOverwriteGuard(v2, existing, true), "proceed-forced");
    assert.throws(() => checkOverwriteGuard(v2, existing, false), /OVERWRITE_PREVENTED/);

    const local = resolveDeploymentTarget(false, undefined);
    assert.equal(isForceOverwriteAllowed(local), true);
    assert.equal(checkOverwriteGuard(local, existing, true), "proceed-forced");
    const localV2 = resolveDeploymentTarget(false, "v2");
    assert.equal(checkOverwriteGuard(localV2, existing, true), "proceed-forced");
  });

  it("resolves the git checkpoint from HEAD and tree status, failing closed when git cannot answer (hardening)", function () {
    const clean = resolveGitCheckpoint((args) =>
      args[0] === "rev-parse" ? "09008031c8b11f80fd2ff317f1299dc194a5fe52\n" : ""
    );
    assert.equal(clean.commit, "09008031c8b11f80fd2ff317f1299dc194a5fe52");
    assert.equal(clean.dirty, false);

    const dirty = resolveGitCheckpoint((args) =>
      args[0] === "rev-parse" ? "09008031c8b11f80fd2ff317f1299dc194a5fe52\n" : " M scripts/deploy-factory.ts\n"
    );
    assert.equal(dirty.dirty, true);

    assert.throws(
      () =>
        resolveGitCheckpoint(() => {
          throw new Error("git not found");
        }),
      /GIT_CHECKPOINT_UNAVAILABLE/
    );
    assert.throws(() => resolveGitCheckpoint(() => "not-a-hash"), /GIT_CHECKPOINT_UNAVAILABLE/);
  });

  it("refuses a dirty tree on testnet but only warns locally; HEAD changes abort (hardening)", function () {
    const cleanCp = { commit: "09008031c8b11f80fd2ff317f1299dc194a5fe52", dirty: false };
    const dirtyCp = { commit: cleanCp.commit, dirty: true };
    assert.equal(assertGitCheckpointForDeployment(cleanCp, true), "clean");
    assert.throws(() => assertGitCheckpointForDeployment(dirtyCp, true), /REPO_DIRTY/);
    assert.equal(assertGitCheckpointForDeployment(dirtyCp, false), "dirty-warned");

    assertGitCheckpointUnchanged(cleanCp, cleanCp, true);
    assert.throws(
      () => assertGitCheckpointUnchanged(cleanCp, { commit: "bf74d7993f9c186407440c0393967ad78a3a7ed4", dirty: false }, true),
      /GIT_HEAD_CHANGED/
    );
    assert.throws(() => assertGitCheckpointUnchanged(cleanCp, dirtyCp, true), /REPO_DIRTY/);
    // Local: a tree becoming dirty after the initial check does not abort.
    assertGitCheckpointUnchanged(cleanCp, dirtyCp, false);
  });

  it("selects the build-info with both artifacts under the default profile and rejects other profiles (hardening)", function () {
    const artifact = { deployedBytecode: "6000", immutableReferences: [] };
    const good: BuildInfoEntry = {
      solcVersion: "0.8.34",
      optimizerEnabled: false,
      evmVersion: "osaka",
      factory: artifact,
      implementation: artifact,
      sources: [],
    };
    const unrelated: BuildInfoEntry = {
      solcVersion: "0.8.34",
      optimizerEnabled: false,
      evmVersion: "osaka",
      factory: null,
      implementation: null,
      sources: [],
    };
    // Other build-info files may exist; the one with both artifacts wins.
    assert.equal(selectDeploymentBuildInfo([unrelated, good]), good);

    const production: BuildInfoEntry = { ...good, optimizerEnabled: true };
    assert.throws(() => selectDeploymentBuildInfo([production]), /BUILD_PROFILE_MISMATCH/);
    assert.throws(() => selectDeploymentBuildInfo([unrelated]), /BUILD_INFO_NOT_FOUND/);
    assert.throws(() => selectDeploymentBuildInfo([good, { ...good }]), /BUILD_INFO_AMBIGUOUS/);
    const wrongSolc: BuildInfoEntry = { ...good, solcVersion: "0.8.20" };
    assert.throws(() => selectDeploymentBuildInfo([wrongSolc]), /BUILD_PROFILE_MISMATCH/);
  });

  it("verifies exact runtime bytecode, masking and checking factory immutable slots (hardening)", function () {
    const impl = "0x1111111111111111111111111111111111111111";
    const slot = impl.slice(2).padStart(64, "0");
    // Artifact has zeroed immutable slot at byte 2 (length 32); on-chain has the address there.
    const artifactHex = "0x" + "aabb" + "00".repeat(32) + "ccdd";
    const onChainHex = "0x" + "aabb" + slot + "ccdd";
    const refs = [{ start: 2, length: 32 }];
    verifyRuntimeBytecode("Factory", onChainHex, artifactHex, refs, impl);
    // Strict equality for the implementation (no immutables).
    verifyRuntimeBytecode("Implementation", "0xdeadbeef", "0xdeadbeef", [], impl);
    // Any other byte differing fails.
    assert.throws(
      () => verifyRuntimeBytecode("Implementation", "0xdeadbeee", "0xdeadbeef", [], impl),
      /POST_DEPLOY_CHECK_FAILED/
    );
    // Wrong immutable slot content fails.
    assert.throws(
      () => verifyRuntimeBytecode("Factory", "0x" + "aabb" + "00".repeat(32) + "ccdd", artifactHex, refs, impl),
      /immutable slot/
    );
    // Length mismatch fails.
    assert.throws(() => verifyRuntimeBytecode("Factory", "0xaabb", artifactHex, refs, impl), /length mismatch/);
  });

  it("counts ONLY the exact initialize() revert on the exact implementation as proof of the lock (follow-up hardening)", function () {
    const impl = "0xa16E02E87b7454126E5E10d957A927A7F5B5d2be";
    // Real viem shape (observed against a local node): the execution
    // error carries the call identity; its reverted-error cause carries
    // the decoded error and raw revert bytes.
    const reverted = {
      name: "ContractFunctionRevertedError",
      data: { errorName: "InvalidInitialization" },
      raw: "0xf92ee8a9",
    };
    const genuine = { name: "ContractFunctionExecutionError", functionName: "initialize", contractAddress: impl, cause: reverted };
    assert.equal(classifyInitializeError(genuine, impl), "locked");
    // Address comparison is case-insensitive; raw data may be absent.
    assert.equal(
      classifyInitializeError({ ...genuine, contractAddress: impl.toLowerCase(), cause: { ...reverted, raw: undefined } }, impl),
      "locked"
    );
    // Wrong implementation address in the call identity: inconclusive.
    assert.equal(
      classifyInitializeError({ ...genuine, contractAddress: "0x1111111111111111111111111111111111111111" }, impl),
      "inconclusive"
    );
    // Raw selector mismatch on an otherwise-matching revert: inconclusive.
    assert.equal(classifyInitializeError({ ...genuine, cause: { ...reverted, raw: "0xdeadbeef" } }, impl), "inconclusive");
    // Unrelated nested InvalidInitialization (no call identity, no reverted-error node): inconclusive.
    assert.equal(
      classifyInitializeError({ message: "wrapper", cause: { data: { errorName: "InvalidInitialization" } } }, impl),
      "inconclusive"
    );
    assert.equal(classifyInitializeError({ data: { errorName: "InvalidInitialization" } }, impl), "inconclusive");
    // A reverted error without the identifying execution error: inconclusive.
    assert.equal(classifyInitializeError({ cause: reverted }, impl), "inconclusive");
    // Different function or different decoded error: inconclusive.
    assert.equal(classifyInitializeError({ ...genuine, functionName: "checkIn" }, impl), "inconclusive");
    assert.equal(
      classifyInitializeError({ ...genuine, cause: { ...reverted, data: { errorName: "NotClaimable" } } }, impl),
      "inconclusive"
    );
    // RPC / transport failures: inconclusive, never "locked".
    assert.equal(classifyInitializeError(new Error("fetch failed: socket hang up"), impl), "inconclusive");
    assert.equal(
      classifyInitializeError({ message: "HTTP request failed", cause: { message: "timeout" } }, impl),
      "inconclusive"
    );
  });

  it("rejects build-info with missing or wrong EVM-version metadata (follow-up hardening)", function () {
    const artifact = { deployedBytecode: "6000", immutableReferences: [] };
    const base: BuildInfoEntry = {
      solcVersion: "0.8.34",
      optimizerEnabled: false,
      evmVersion: "osaka",
      factory: artifact,
      implementation: artifact,
      sources: [],
    };
    assert.equal(selectDeploymentBuildInfo([base]), base);
    assert.throws(() => selectDeploymentBuildInfo([{ ...base, evmVersion: undefined }]), /BUILD_PROFILE_MISMATCH/);
    assert.throws(() => selectDeploymentBuildInfo([{ ...base, evmVersion: "cancun" }]), /BUILD_PROFILE_MISMATCH/);
    // No settings at all (solc and EVM metadata both unverifiable).
    assert.throws(
      () => selectDeploymentBuildInfo([{ ...base, solcVersion: "", evmVersion: undefined }]),
      /BUILD_PROFILE_MISMATCH/
    );
  });

  it("verifies build-info source provenance against disk exactly (follow-up hardening)", function () {
    const entry: BuildInfoEntry = {
      solcVersion: "0.8.34",
      optimizerEnabled: false,
      evmVersion: "osaka",
      factory: { deployedBytecode: "6000", immutableReferences: [] },
      implementation: { deployedBytecode: "6000", immutableReferences: [] },
      sources: [
        { path: "project/contracts/SignatureVault.sol", content: "contract SignatureVault {}" },
        { path: "npm/@openzeppelin/contracts@5.6.1/utils/ReentrancyGuard.sol", content: "contract ReentrancyGuard {}" },
      ],
    };
    const files = new Map<string, string>([
      ["/repo/contracts/SignatureVault.sol", "contract SignatureVault {}"],
      ["/repo/node_modules/@openzeppelin/contracts/utils/ReentrancyGuard.sol", "contract ReentrancyGuard {}"],
    ]);
    const reader = (p: string) => {
      const v = files.get(p);
      if (v === undefined) throw new Error("ENOENT");
      return v;
    };
    const result = verifyBuildInfoSources(entry, reader, "/repo");
    assert.deepEqual(result, { total: 2, projectSources: 1, dependencySources: 1 });
    // Path mapping: version suffixes are stripped for installed dependency files.
    assert.equal(
      mapBuildInfoSourcePath("npm/@openzeppelin/contracts@5.6.1/utils/ReentrancyGuard.sol"),
      "node_modules/@openzeppelin/contracts/utils/ReentrancyGuard.sol"
    );
    assert.equal(mapBuildInfoSourcePath("project/contracts/SignatureVault.sol"), "contracts/SignatureVault.sol");
    assert.equal(mapBuildInfoSourcePath("unknown/Thing.sol"), null);
    // Content mismatch (stale/foreign artifact) fails.
    const stale: BuildInfoEntry = {
      ...entry,
      sources: [{ path: "project/contracts/SignatureVault.sol", content: "contract SignatureVault { /* old */ }" }, entry.sources[1]],
    };
    assert.throws(() => verifyBuildInfoSources(stale, reader, "/repo"), /SOURCE_PROVENANCE_MISMATCH/);
    // Missing file fails.
    const missing: BuildInfoEntry = {
      ...entry,
      sources: [{ path: "project/contracts/Gone.sol", content: "x" }, entry.sources[1]],
    };
    assert.throws(() => verifyBuildInfoSources(missing, reader, "/repo"), /SOURCE_PROVENANCE_MISMATCH/);
    // Unmapped path fails.
    const unmapped: BuildInfoEntry = { ...entry, sources: [{ path: "elsewhere/X.sol", content: "x" }] };
    assert.throws(() => verifyBuildInfoSources(unmapped, reader, "/repo"), /SOURCE_PROVENANCE_MISMATCH/);
    // Duplicate path fails.
    const dup: BuildInfoEntry = { ...entry, sources: [entry.sources[0], entry.sources[0]] };
    assert.throws(() => verifyBuildInfoSources(dup, reader, "/repo"), /Duplicate source path/);
    // No embedded sources at all fails closed.
    assert.throws(() => verifyBuildInfoSources({ ...entry, sources: [] }, reader, "/repo"), /SOURCE_PROVENANCE_MISMATCH/);
  });

  it("enforces the exact factory immutable layout and zero implementation immutables (follow-up hardening)", function () {
    const base: BuildInfoEntry = {
      solcVersion: "0.8.34",
      optimizerEnabled: false,
      evmVersion: "osaka",
      factory: {
        deployedBytecode: "6000",
        immutableReferences: [
          { start: 226, length: 32 },
          { start: 820, length: 32 },
        ],
      },
      implementation: { deployedBytecode: "6000", immutableReferences: [] },
      sources: [],
    };
    assertImmutableLayout(base);
    const withFactoryRefs = (refs: Array<{ start: number; length: number }>): BuildInfoEntry => ({
      ...base,
      factory: { deployedBytecode: "6000", immutableReferences: refs },
    });
    // Shifted offset fails.
    assert.throws(
      () => assertImmutableLayout(withFactoryRefs([{ start: 227, length: 32 }, { start: 820, length: 32 }])),
      /IMMUTABLE_LAYOUT_UNEXPECTED/
    );
    // Extra slot fails.
    assert.throws(
      () =>
        assertImmutableLayout(
          withFactoryRefs([{ start: 226, length: 32 }, { start: 820, length: 32 }, { start: 900, length: 32 }])
        ),
      /IMMUTABLE_LAYOUT_UNEXPECTED/
    );
    // Missing slot fails.
    assert.throws(() => assertImmutableLayout(withFactoryRefs([{ start: 226, length: 32 }])), /IMMUTABLE_LAYOUT_UNEXPECTED/);
    // Incorrect length fails.
    assert.throws(
      () => assertImmutableLayout(withFactoryRefs([{ start: 226, length: 20 }, { start: 820, length: 32 }])),
      /IMMUTABLE_LAYOUT_UNEXPECTED/
    );
    // Implementation carrying an immutable fails.
    assert.throws(
      () =>
        assertImmutableLayout({
          ...base,
          implementation: { deployedBytecode: "6000", immutableReferences: [{ start: 0, length: 32 }] },
        }),
      /IMMUTABLE_LAYOUT_UNEXPECTED/
    );
  });

  it("fails closed on malformed immutable references instead of dropping them (final review)", function () {
    // Valid map flattens and sorts; absent map means no immutables.
    assert.deepEqual(flattenImmutableReferences({ "0": [{ start: 820, length: 32 }, { start: 226, length: 32 }] }), [
      { start: 226, length: 32 },
      { start: 820, length: 32 },
    ]);
    assert.deepEqual(flattenImmutableReferences(undefined), []);
    assert.deepEqual(flattenImmutableReferences({}), []);
    // Malformed structures throw.
    assert.throws(() => flattenImmutableReferences({ "0": { start: 226, length: 32 } }), /IMMUTABLE_LAYOUT_UNEXPECTED/);
    assert.throws(() => flattenImmutableReferences({ "0": [{ start: "226", length: 32 }] }), /IMMUTABLE_LAYOUT_UNEXPECTED/);
    assert.throws(() => flattenImmutableReferences({ "0": [{ start: 226 }] }), /IMMUTABLE_LAYOUT_UNEXPECTED/);
    assert.throws(() => flattenImmutableReferences({ "0": [{ start: -1, length: 32 }] }), /IMMUTABLE_LAYOUT_UNEXPECTED/);
    assert.throws(() => flattenImmutableReferences({ "0": [{ start: 226, length: 0 }] }), /IMMUTABLE_LAYOUT_UNEXPECTED/);
    assert.throws(() => flattenImmutableReferences({ "0": [{ start: 226.5, length: 32 }] }), /IMMUTABLE_LAYOUT_UNEXPECTED/);
    assert.throws(() => flattenImmutableReferences([{ start: 226, length: 32 }]), /IMMUTABLE_LAYOUT_UNEXPECTED/);
  });

  it("treats malformed or truncated raw revert data as inconclusive (final review)", function () {
    const impl = "0xa16E02E87b7454126E5E10d957A927A7F5B5d2be";
    const reverted = { name: "ContractFunctionRevertedError", data: { errorName: "InvalidInitialization" }, raw: "0xf92ee8a9" };
    const genuine = { name: "ContractFunctionExecutionError", functionName: "initialize", contractAddress: impl, cause: reverted };
    assert.equal(classifyInitializeError(genuine, impl), "locked");
    // Truncated raw (shorter than the 4-byte selector): inconclusive.
    assert.equal(classifyInitializeError({ ...genuine, cause: { ...reverted, raw: "0xf92e" } }, impl), "inconclusive");
    // Non-hex raw: inconclusive.
    assert.equal(classifyInitializeError({ ...genuine, cause: { ...reverted, raw: "0xZZZZZZZZ" } }, impl), "inconclusive");
    // Non-string raw: inconclusive.
    assert.equal(classifyInitializeError({ ...genuine, cause: { ...reverted, raw: 1234 } }, impl), "inconclusive");
    // Odd-length hex payload (valid selector prefix, malformed length): inconclusive.
    assert.equal(classifyInitializeError({ ...genuine, cause: { ...reverted, raw: "0xf92ee8a9f" } }, impl), "inconclusive");
    // Empty-data marker "0x" counts as absent; the decoded error still proves the lock.
    assert.equal(classifyInitializeError({ ...genuine, cause: { ...reverted, raw: "0x" } }, impl), "locked");
  });

  it("rejects traversal, absolute, and malformed source paths (final review)", function () {
    assert.equal(mapBuildInfoSourcePath("project/../secret.txt"), null);
    assert.equal(mapBuildInfoSourcePath("project/contracts/../../secret.txt"), null);
    assert.equal(mapBuildInfoSourcePath("npm/../../etc/passwd"), null);
    assert.equal(mapBuildInfoSourcePath("project//contracts/SignatureVault.sol"), null);
    assert.equal(mapBuildInfoSourcePath("project/./contracts/SignatureVault.sol"), null);
    assert.equal(mapBuildInfoSourcePath("project/contracts\\SignatureVault.sol"), null);
    assert.equal(mapBuildInfoSourcePath("/project/contracts/SignatureVault.sol"), null);
    assert.equal(mapBuildInfoSourcePath("C:/project/contracts/SignatureVault.sol"), null);
    assert.equal(mapBuildInfoSourcePath(""), null);
    // Legitimate paths still map.
    assert.equal(mapBuildInfoSourcePath("project/contracts/SignatureVault.sol"), "contracts/SignatureVault.sol");
  });

  it("parses optimizer metadata strictly: absent/false disabled, true enabled, malformed throws (final review)", function () {
    assert.equal(parseOptimizerEnabled(undefined), false);
    assert.equal(parseOptimizerEnabled({}), false);
    assert.equal(parseOptimizerEnabled({ optimizer: { runs: 200 } }), false);
    assert.equal(parseOptimizerEnabled({ optimizer: { enabled: false } }), false);
    assert.equal(parseOptimizerEnabled({ optimizer: { enabled: true, runs: 200 } }), true);
    assert.throws(() => parseOptimizerEnabled({ optimizer: { enabled: "false" } }), /BUILD_PROFILE_MISMATCH/);
    assert.throws(() => parseOptimizerEnabled({ optimizer: { enabled: 0 } }), /BUILD_PROFILE_MISMATCH/);
    assert.throws(() => parseOptimizerEnabled({ optimizer: true }), /BUILD_PROFILE_MISMATCH/);
    assert.throws(() => parseOptimizerEnabled("default"), /BUILD_PROFILE_MISMATCH/);
  });

  it("rejects local network names with incorrect chain ID", function () {
    assert.throws(
      () => validateDeploymentNetwork("localhost", 1337),
      (err: Error) => {
        assert.match(err.message, /CHAIN_ID_MISMATCH/);
        assert.match(err.message, /Expected 31337/);
        return true;
      }
    );

    assert.throws(
      () => validateDeploymentNetwork("default", 1952),
      (err: Error) => {
        assert.match(err.message, /CHAIN_ID_MISMATCH/);
        assert.match(err.message, /Expected 31337/);
        return true;
      }
    );
  });
});
