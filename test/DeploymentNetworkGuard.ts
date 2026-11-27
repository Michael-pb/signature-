import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertDeploymentTargetAllowed,
  assertRecordPathSafe,
  checkOverwriteGuard,
  isForceOverwriteAllowed,
  resolveDeploymentTarget,
  validateDeploymentNetwork,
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
