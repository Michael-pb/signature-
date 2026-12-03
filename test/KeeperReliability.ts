import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encodeAbiParameters,
  toEventSelector,
  type Address,
  type Hash,
  type PublicClient,
  type WalletClient,
} from "viem";
import { Keeper, type FeeEstimate } from "../keeper/keeper.js";
import { scanForVaults, VaultRegistry } from "../keeper/discovery.js";

/**
 * Milestone 9.2.1 regression tests for the two live-environment failures
 * of the first keeper runs:
 *  1. A stale post-delivery beneficiary-balance read recorded a landed
 *     delivery as VERIFICATION_FAILED (X Layer testnet, Milestone 9.2).
 *  2. The testnet RPC rejects eth_getLogs ranges above 100 blocks;
 *     discovery and the delivery-event search must chunk / split.
 */

const VAULT = "0x1000000000000000000000000000000000000001" as Address;
const KEEPER_ADDR = "0x2000000000000000000000000000000000000002" as Address;
const BEN = "0x3000000000000000000000000000000000000003" as Address;
const FACTORY = "0x4000000000000000000000000000000000000004" as Address;
const AMOUNT = 10n ** 16n; // 0.01
const TX_HASH = `0x${"ab".repeat(32)}` as Hash;
const CHEAP_FEE: FeeEstimate = {
  gasEstimate: 80_000n,
  l2CostWei: 10n ** 12n,
  l1FeeWei: 10n ** 11n,
  l1Known: true,
};

function deliveryLog(triggeredBy: Address, beneficiary: Address, amount: bigint) {
  const pad = (a: Address) => `0x${"0".repeat(24)}${a.slice(2).toLowerCase()}` as `0x${string}`;
  return {
    address: VAULT,
    data: encodeAbiParameters([{ type: "uint256" }], [amount]),
    topics: [
      toEventSelector("InheritanceDelivered(address,address,uint256)"),
      pad(triggeredBy),
      pad(beneficiary),
    ] as `0x${string}`[],
  };
}

interface StaleOptions {
  /** Post-delivery head reads of the beneficiary that return the stale pre-delivery balance. */
  staleHeadReads?: number;
  /** Initial block-pinned balance reads that throw (node has not served the block yet). */
  pinnedFailures?: number;
  /** Balance reads never converge (pinned always throws, head always stale). */
  neverConverge?: boolean;
}

function makeStaleKeeper(opts: StaleOptions) {
  const state = {
    vaultBalance: AMOUNT,
    benBalance: 0n,
    delivered: false,
    writes: 0,
    staleLeft: opts.staleHeadReads ?? 0,
    pinnedLeft: opts.pinnedFailures ?? 0,
  };
  const publicClient = {
    getChainId: async () => 1952,
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "status" ? 2 : BEN,
    getBalance: async ({ address, blockNumber }: { address: Address; blockNumber?: bigint }) => {
      if (address === VAULT) return state.vaultBalance;
      if (address !== BEN) return 10n ** 18n; // keeper's own balance
      if (blockNumber !== undefined) {
        // Block-pinned reads are deterministic once the node serves the block.
        if (opts.neverConverge || state.pinnedLeft > 0) {
          state.pinnedLeft -= 1;
          throw new Error("block not yet available on this node");
        }
        return state.benBalance;
      }
      // Head reads can lag behind the mined delivery.
      if (state.delivered && (opts.neverConverge || state.staleLeft > 0)) {
        state.staleLeft -= 1;
        return 0n;
      }
      return state.benBalance;
    },
    simulateContract: async () => ({ request: {} }),
    getTransactionCount: async () => 0,
    waitForTransactionReceipt: async () => {
      state.delivered = true;
      state.vaultBalance = 0n;
      state.benBalance += AMOUNT;
      return { status: "success", logs: [deliveryLog(KEEPER_ADDR, BEN, AMOUNT)], blockNumber: 100n };
    },
    getLogs: async () => [],
  };
  const walletClient = {
    account: { address: KEEPER_ADDR },
    writeContract: async () => {
      state.writes += 1;
      return TX_HASH;
    },
  };
  const statePath = join(mkdtempSync(join(tmpdir(), "keeper-stale-")), "state.json");
  const keeper = new Keeper({
    publicClient: publicClient as unknown as PublicClient,
    walletClient: walletClient as unknown as WalletClient,
    vaults: [VAULT],
    statePath,
    expectedChainId: 1952,
    logger: () => {},
    feeEstimator: async () => CHEAP_FEE,
    balanceVerifyAttempts: 6,
    balanceVerifyDelayMs: 0,
  });
  return { keeper, state };
}

describe("Keeper stale-balance verification (Milestone 9.2.1)", function () {
  it("marks delivered when head reads are stale but the block-pinned read is exact", async function () {
    const { keeper, state } = makeStaleKeeper({ staleHeadReads: 3 });
    await keeper.tick();
    assert.equal(state.writes, 1);
    const st = keeper.getState(VAULT);
    assert.equal(st?.phase, "delivered");
    assert.equal(st?.deliveredAmount, AMOUNT.toString());
    assert.doesNotMatch(st?.lastError ?? "", /VERIFICATION_FAILED/);
  });

  it("marks delivered after retries when early pinned reads fail and head reads lag", async function () {
    const { keeper, state } = makeStaleKeeper({ pinnedFailures: 2, staleHeadReads: 2 });
    await keeper.tick();
    assert.equal(state.writes, 1);
    assert.equal(keeper.getState(VAULT)?.phase, "delivered");
  });

  it("still records VERIFICATION_FAILED when the delta never materializes", async function () {
    const { keeper, state } = makeStaleKeeper({ neverConverge: true });
    await keeper.tick();
    assert.equal(state.writes, 1); // submitted once; failure is in verification, not submission
    const st = keeper.getState(VAULT);
    assert.notEqual(st?.phase, "delivered");
    assert.match(st?.lastError ?? "", /VERIFICATION_FAILED/);
  });
});

describe("eth_getLogs 100-block cap (Milestone 9.2.1)", function () {
  const VAULT_BLOCK = 230n;

  function makeCapClient() {
    const attempted: bigint[] = [];
    const succeeded: bigint[] = [];
    const client = {
      getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
        const range = toBlock - fromBlock + 1n;
        attempted.push(range);
        if (range > 100n) {
          throw new Error("block range greater than 100 max");
        }
        succeeded.push(range);
        if (fromBlock <= VAULT_BLOCK && VAULT_BLOCK <= toBlock) {
          return [
            {
              args: {
                owner: KEEPER_ADDR,
                vault: VAULT,
                beneficiary: BEN,
                inactivityPeriod: 600n,
                gracePeriod: 300n,
              },
              blockNumber: VAULT_BLOCK,
              transactionHash: TX_HASH,
            },
          ];
        }
        return [];
      },
    };
    return { client: client as unknown as PublicClient, attempted, succeeded };
  }

  function tempRegistry() {
    const path = join(mkdtempSync(join(tmpdir(), "keeper-cap-")), "registry.json");
    return VaultRegistry.load(path, { chainId: 1952, factory: FACTORY });
  }

  it("discovery splits oversized chunks adaptively under the cap", async function () {
    const { client, succeeded } = makeCapClient();
    const result = await scanForVaults({
      publicClient: client,
      factory: FACTORY,
      registry: tempRegistry(),
      fromBlockFloor: 0n,
      headBlock: 250n,
      chunkBlocks: 10_000n, // the pre-fix default that failed live
    });
    assert.equal(result.added.length, 1);
    assert.equal(result.added[0]?.vault, VAULT);
    assert.ok(succeeded.every((r) => r <= 100n), "every successful request respects the cap");
  });

  it("discovery's default chunking never exceeds the cap", async function () {
    const { client, attempted } = makeCapClient();
    const result = await scanForVaults({
      publicClient: client,
      factory: FACTORY,
      registry: tempRegistry(),
      fromBlockFloor: 0n,
      headBlock: 250n,
    });
    assert.equal(result.added.length, 1);
    assert.ok(attempted.every((r) => r <= 100n), "no attempted request exceeds the cap");
  });

  it("delivery-event search chunks under the cap and reconciles an empty Claimable vault", async function () {
    let writes = 0;
    const publicClient = {
      getChainId: async () => 1952,
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "status" ? 2 : BEN,
      getBalance: async ({ address }: { address: Address }) =>
        address === VAULT ? 0n : 10n ** 18n,
      getBlockNumber: async () => 1000n,
      getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
        if (toBlock - fromBlock + 1n > 100n) {
          throw new Error("block range greater than 100 max");
        }
        if (fromBlock <= 995n && 995n <= toBlock) {
          return [{ args: { triggeredBy: KEEPER_ADDR, beneficiary: BEN, amount: AMOUNT } }];
        }
        return [];
      },
    };
    const walletClient = {
      account: { address: KEEPER_ADDR },
      writeContract: async () => {
        writes += 1;
        throw new Error("must not submit for an already-delivered vault");
      },
    };
    const statePath = join(mkdtempSync(join(tmpdir(), "keeper-evsearch-")), "state.json");
    const keeper = new Keeper({
      publicClient: publicClient as unknown as PublicClient,
      walletClient: walletClient as unknown as WalletClient,
      vaults: [VAULT],
      statePath,
      expectedChainId: 1952,
      logger: () => {},
    });
    await keeper.tick();
    assert.equal(writes, 0);
    const st = keeper.getState(VAULT);
    assert.equal(st?.phase, "delivered");
    assert.equal(st?.deliveredAmount, AMOUNT.toString());
  });

  it("delivery-event search stops at its backward bound and labels the vault empty (Stage 1)", async function () {
    // Live failure (Actions runs #2/#3, 2026-12-03): the search ran back to
    // block 0 — ~3,470 chunks for an event ~347k blocks behind the head —
    // and pushed the run past the 30-minute timeout. With the 50,000-block
    // bound the search must stop after 500 requests even when no event is
    // found, and the 0-balance vault is labelled "empty" (terminal) without
    // ever submitting.
    let writes = 0;
    let calls = 0;
    let minFrom = 200_000n;
    const publicClient = {
      getChainId: async () => 1952,
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "status" ? 2 : BEN,
      getBalance: async ({ address }: { address: Address }) =>
        address === VAULT ? 0n : 10n ** 18n,
      getBlockNumber: async () => 200_000n,
      getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
        if (toBlock - fromBlock + 1n > 100n) {
          throw new Error("block range greater than 100 max");
        }
        calls += 1;
        if (fromBlock < minFrom) minFrom = fromBlock;
        return []; // event sits at block 995, far below the 150,000 floor
      },
    };
    const walletClient = {
      account: { address: KEEPER_ADDR },
      writeContract: async () => {
        writes += 1;
        throw new Error("must not submit for an empty vault");
      },
    };
    const statePath = join(mkdtempSync(join(tmpdir(), "keeper-evbound-")), "state.json");
    const keeper = new Keeper({
      publicClient: publicClient as unknown as PublicClient,
      walletClient: walletClient as unknown as WalletClient,
      vaults: [VAULT],
      statePath,
      expectedChainId: 1952,
      logger: () => {},
    });
    await keeper.tick();
    assert.equal(writes, 0);
    assert.equal(calls, 500); // exactly the 50,000-block bound in 100-block chunks
    assert.equal(minFrom, 150_001n); // never scanned below head - 50,000
    const st = keeper.getState(VAULT);
    assert.equal(st?.phase, "empty");
  });

  it("delivery-event search still finds an event inside its backward bound", async function () {
    let writes = 0;
    let calls = 0;
    const publicClient = {
      getChainId: async () => 1952,
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "status" ? 2 : BEN,
      getBalance: async ({ address }: { address: Address }) =>
        address === VAULT ? 0n : 10n ** 18n,
      getBlockNumber: async () => 200_000n,
      getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
        if (toBlock - fromBlock + 1n > 100n) {
          throw new Error("block range greater than 100 max");
        }
        calls += 1;
        if (fromBlock <= 195_000n && 195_000n <= toBlock) {
          return [{ args: { triggeredBy: KEEPER_ADDR, beneficiary: BEN, amount: AMOUNT } }];
        }
        return [];
      },
    };
    const walletClient = {
      account: { address: KEEPER_ADDR },
      writeContract: async () => {
        writes += 1;
        throw new Error("must not submit for an already-delivered vault");
      },
    };
    const statePath = join(mkdtempSync(join(tmpdir(), "keeper-evinbound-")), "state.json");
    const keeper = new Keeper({
      publicClient: publicClient as unknown as PublicClient,
      walletClient: walletClient as unknown as WalletClient,
      vaults: [VAULT],
      statePath,
      expectedChainId: 1952,
      logger: () => {},
    });
    await keeper.tick();
    assert.equal(writes, 0);
    assert.equal(calls, 51); // event 5,000 blocks back, in the chunk ending at 195,000
    const st = keeper.getState(VAULT);
    assert.equal(st?.phase, "delivered");
    assert.equal(st?.deliveredAmount, AMOUNT.toString());
  });

  it("a vault labelled empty (event outside the search window) still delivers when later funded (Stage 1)", async function () {
    // Regression guard for the bounded search: labelling a Claimable,
    // empty vault "empty" must not permanently disable delivery. If funds
    // arrive later (e.g. forced OKB into an already-Claimable vault), the
    // terminal phase re-arms and the keeper delivers to the stored
    // beneficiary exactly as it would for a never-labelled vault.
    let vaultBalance = 0n;
    let benBalance = 0n;
    let writes = 0;
    const event = deliveryLog(KEEPER_ADDR, BEN, AMOUNT);
    const publicClient = {
      getChainId: async () => 1952,
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "status" ? 2 : BEN,
      getBalance: async ({ address }: { address: Address }) => {
        if (address === VAULT) return vaultBalance;
        if (address === BEN) return benBalance;
        return 10n ** 18n;
      },
      getBlockNumber: async () => 200_000n,
      getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
        if (toBlock - fromBlock + 1n > 100n) {
          throw new Error("block range greater than 100 max");
        }
        return []; // any historical delivery event is outside the window
      },
      simulateContract: async () => ({ request: {} }),
      getTransactionCount: async () => 0,
      waitForTransactionReceipt: async () => {
        vaultBalance = 0n;
        benBalance += AMOUNT;
        return { status: "success", logs: [event] };
      },
    };
    const walletClient = {
      account: { address: KEEPER_ADDR },
      writeContract: async () => {
        writes += 1;
        return TX_HASH;
      },
    };
    const statePath = join(mkdtempSync(join(tmpdir(), "keeper-rearm-")), "state.json");
    const keeper = new Keeper({
      publicClient: publicClient as unknown as PublicClient,
      walletClient: walletClient as unknown as WalletClient,
      vaults: [VAULT],
      statePath,
      expectedChainId: 1952,
      logger: () => {},
      feeEstimator: async () => CHEAP_FEE,
    });
    // Tick 1: Claimable and empty, no event inside the window -> "empty".
    await keeper.tick();
    assert.equal(writes, 0);
    assert.equal(keeper.getState(VAULT)?.phase, "empty");
    // Funds arrive later; the next tick must re-arm and deliver.
    vaultBalance = AMOUNT;
    await keeper.tick();
    assert.equal(writes, 1);
    const st = keeper.getState(VAULT);
    assert.equal(st?.phase, "delivered");
    assert.equal(st?.deliveredAmount, AMOUNT.toString());
  });
});
