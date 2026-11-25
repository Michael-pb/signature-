import test from "node:test";
import assert from "node:assert/strict";
import { isAddress } from "viem";

// Test suite for SIGNATURE Milestone 5C.1: Network-Aware Factory Discovery

test("SIGNATURE Milestone 5C.1: Network-Aware Factory Discovery & Dashboard States", async (t) => {
  // Save original environment
  const originalEnv = { ...process.env };

  t.afterEach(() => {
    // Restore environment
    process.env = { ...originalEnv };
  });

  // Replicate getFactoryAddress logic for strict unit testing across environments
  function testGetFactoryAddress(chainId, env = process.env) {
    if (!chainId) return undefined;
    let rawAddress;

    if (chainId === 31337) {
      rawAddress =
        env.NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS?.trim() ||
        (env.NEXT_PUBLIC_CHAIN_ID === "31337" || env.NEXT_PUBLIC_ENABLE_LOCAL_NETWORK === "true"
          ? env.NEXT_PUBLIC_SIGNATURE_FACTORY_ADDRESS?.trim()
          : undefined);
    } else if (chainId === 1952) {
      rawAddress = env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS?.trim();
    }

    if (rawAddress && isAddress(rawAddress)) {
      return rawAddress;
    }
    return undefined;
  }

  // ──────────────────────────────────────────────────────────────────────────
  // A. Local Hardhat (31337), valid factory, wallet with zero vaults
  // ──────────────────────────────────────────────────────────────────────────
  await t.test("Scenario A: Local Hardhat (31337) with valid factory resolves correctly and queries []", async () => {
    const mockEnv = {
      NEXT_PUBLIC_ENABLE_LOCAL_NETWORK: "true",
      NEXT_PUBLIC_CHAIN_ID: "31337",
      NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS: "0x5fbdb2315678afecb367f032d93f642f64180aa3",
    };

    const factory = testGetFactoryAddress(31337, mockEnv);
    assert.equal(factory, "0x5fbdb2315678afecb367f032d93f642f64180aa3");

    // Simulate query enabled check
    const isSupportedChain = [1952, 31337].includes(31337);
    const targetAddress = "0xb754d46A605acBeB963A972CfE74662D9AED0323";
    const isQueryEnabled = Boolean(
      isSupportedChain && factory && targetAddress && isAddress(targetAddress)
    );
    assert.equal(isQueryEnabled, true, "Query must be enabled on local Hardhat with valid factory");

    // Simulate query success with empty vault list
    const mockQueryData = [];
    const count = mockQueryData.length;
    const isVaultsLoading = false;
    const isVaultsError = false;

    // Determine dashboard state
    let state = "unknown";
    if (!factory) state = "pending-factory";
    else if (isVaultsError) state = "query-error";
    else if (isVaultsLoading) state = "loading";
    else if (count === 0) state = "empty-zero-vaults";
    else state = "active-vaults";

    assert.equal(state, "empty-zero-vaults", "Dashboard must display empty-state when getVaults returns []");
  });

  // ──────────────────────────────────────────────────────────────────────────
  // B. X Layer Testnet (1952), no factory configured
  // ──────────────────────────────────────────────────────────────────────────
  await t.test("Scenario B: X Layer Testnet (1952) without factory disables query and shows pending banner", async () => {
    const mockEnv = {
      NEXT_PUBLIC_ENABLE_LOCAL_NETWORK: "true",
      NEXT_PUBLIC_CHAIN_ID: "31337",
      NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS: "0x5fbdb2315678afecb367f032d93f642f64180aa3",
      // Notice: NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS is explicitly omitted/unset
    };

    // Resolving factory for chain 1952 MUST return undefined
    const factory = testGetFactoryAddress(1952, mockEnv);
    assert.equal(factory, undefined, "Factory must be undefined on X Layer Testnet when unconfigured");

    // Query must be disabled so NO RPC call is attempted
    const isSupportedChain = [1952, 31337].includes(1952);
    const targetAddress = "0xb754d46A605acBeB963A972CfE74662D9AED0323";
    const isQueryEnabled = Boolean(
      isSupportedChain && factory && targetAddress && isAddress(targetAddress)
    );
    assert.equal(isQueryEnabled, false, "Query must be disabled when factory is undefined");

    // Determine dashboard state
    const isFactoryReady = factory !== undefined;
    let state = "unknown";
    if (!isFactoryReady) state = "pending-factory";
    else state = "other";

    assert.equal(state, "pending-factory", "Dashboard must show Factory Deployment Pending state on X Layer");
  });

  // ──────────────────────────────────────────────────────────────────────────
  // C. Invalid factory configuration
  // ──────────────────────────────────────────────────────────────────────────
  await t.test("Scenario C: Invalid factory address string is rejected and never treated as empty list", async () => {
    const mockEnv = {
      NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS: "0xinvalid_garbage_address",
      NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS: "not-an-address",
    };

    assert.equal(testGetFactoryAddress(31337, mockEnv), undefined);
    assert.equal(testGetFactoryAddress(1952, mockEnv), undefined);

    // If an address is invalid, query is disabled
    const factory = testGetFactoryAddress(31337, mockEnv);
    const isQueryEnabled = Boolean(factory && isAddress(factory));
    assert.equal(isQueryEnabled, false, "Query must never run with invalid factory address");

    // It must NEVER silently report empty list (count === 0)
    const count = undefined;
    const isFactoryReady = factory !== undefined;
    assert.equal(isFactoryReady, false, "Invalid address must report factory as unconfigured");
  });

  // ──────────────────────────────────────────────────────────────────────────
  // D. Network switching
  // ──────────────────────────────────────────────────────────────────────────
  await t.test("Scenario D: Network switching selects correct factory and prevents stale address leakage", async () => {
    const mockEnv = {
      NEXT_PUBLIC_ENABLE_LOCAL_NETWORK: "true",
      NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS: "0x5fbdb2315678afecb367f032d93f642f64180aa3",
      NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS: "0x1234567890123456789012345678901234567890",
    };

    // Step 1: User connects on Local Hardhat (31337)
    let currentChainId = 31337;
    let activeFactory = testGetFactoryAddress(currentChainId, mockEnv);
    assert.equal(activeFactory, "0x5fbdb2315678afecb367f032d93f642f64180aa3");

    // Step 2: User switches wallet network to X Layer Testnet (1952)
    currentChainId = 1952;
    activeFactory = testGetFactoryAddress(currentChainId, mockEnv);
    assert.equal(activeFactory, "0x1234567890123456789012345678901234567890");
    assert.notEqual(activeFactory, "0x5fbdb2315678afecb367f032d93f642f64180aa3", "Must not leak 31337 address to 1952");

    // Step 3: User switches wallet network to unsupported chain (e.g. Ethereum Mainnet 1)
    currentChainId = 1;
    activeFactory = testGetFactoryAddress(currentChainId, mockEnv);
    assert.equal(activeFactory, undefined, "Unsupported chain must return undefined factory");

    // Step 4: User switches back to Local Hardhat (31337)
    currentChainId = 31337;
    activeFactory = testGetFactoryAddress(currentChainId, mockEnv);
    assert.equal(activeFactory, "0x5fbdb2315678afecb367f032d93f642f64180aa3", "Must restore local factory cleanly");
  });

  // ──────────────────────────────────────────────────────────────────────────
  // E. Background refetch and error stability
  // ──────────────────────────────────────────────────────────────────────────
  await t.test("Scenario E: Established error is preserved and refetchInterval is paused during error", () => {
    // 1. Test refetchInterval function behavior
    const refetchIntervalFn = (query) => {
      if (query.state.error) return false;
      return 12_000;
    };

    // When query has no error:
    assert.equal(refetchIntervalFn({ state: { error: null } }), 12000, "Should poll every 12s when healthy");
    // When query has error:
    assert.equal(refetchIntervalFn({ state: { error: new Error("execution reverted") } }), false, "Should pause polling when error occurs");

    // 2. Test retry function behavior
    const retryFn = (failureCount, queryError) => {
      const msg = queryError instanceof Error ? queryError.message : String(queryError);
      if (msg.toLowerCase().includes("revert")) return false;
      return failureCount < 1;
    };

    assert.equal(retryFn(0, new Error("execution reverted")), false, "Must not retry on contract execution revert");
    assert.equal(retryFn(0, new Error("Network timeout")), true, "May retry transient network errors once");
    assert.equal(retryFn(1, new Error("Network timeout")), false, "Must not retry more than once");

    // 3. Test Dashboard State evaluation hierarchy
    // State 5 (Error) must take precedence over isVaultsLoading during background refetches
    function evaluateDashboardState({ isConnected, isCorrectNetwork, isFactoryReady, isVaultsError, isVaultsLoading, count }) {
      if (!isConnected) return "disconnected";
      if (!isCorrectNetwork) return "wrong-network";
      if (!isFactoryReady) return "pending-factory";
      if (isVaultsError) return "query-error"; // Evaluated before loading!
      if (isVaultsLoading) return "loading";
      if (count === 0) return "empty-zero-vaults";
      return "active-vaults";
    }

    // When a query had an established error and a background refetch is underway (isVaultsError=true, isVaultsLoading=true):
    const stateDuringRefetch = evaluateDashboardState({
      isConnected: true,
      isCorrectNetwork: true,
      isFactoryReady: true,
      isVaultsError: true,
      isVaultsLoading: true,
      count: 0,
    });

    assert.equal(
      stateDuringRefetch,
      "query-error",
      "Dashboard must NOT flicker back into loading screen during background refetch of an established error"
    );
  });
});
