import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateDeploymentNetwork } from "../scripts/deploy-factory.js";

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
