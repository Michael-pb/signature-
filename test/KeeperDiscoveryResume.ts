import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Address, Hash, PublicClient } from "viem";
import { scanForVaults, VaultRegistry } from "../keeper/discovery.js";
import { parseTestnetEnv } from "../keeper/testnet.js";

/**
 * Checkpoint / budget / resume behaviour for discovery (Stage 1 fix,
 * 2026-12-02). Uses a stubbed public client over a synthetic 100-block
 * chain (head = 99) so the scan mechanics are tested without a network:
 * vault A was created at block 5, vault B at block 55.
 */
const FACTORY = "0x9C8BEF449b5a3963D7B823f17f96698BE9DCc466" as Address;
const OWNER = "0xABa0713B64b288fF167dc10aadb242A25214efAb" as Address;
const BENEFICIARY = "0xb754d46A605acBeB963A972CfE74662D9AED0323" as Address;
const VAULT_A = "0x00000000000000000000000000000000000000a1" as Address;
const VAULT_B = "0x00000000000000000000000000000000000000b2" as Address;
const HEAD = 99n;

interface StubCall {
  from: bigint;
  to: bigint;
}

function stubClient(failFromBlock?: number) {
  const calls: StubCall[] = [];
  const logsAt = [
    { block: 5, vault: VAULT_A },
    { block: 55, vault: VAULT_B },
  ];
  const client = {
    calls,
    async getBlockNumber() {
      return HEAD;
    },
    async getLogs(args: { fromBlock: bigint; toBlock: bigint }) {
      calls.push({ from: args.fromBlock, to: args.toBlock });
      if (failFromBlock !== undefined && args.fromBlock >= BigInt(failFromBlock)) {
        throw new Error("simulated process death / RPC failure");
      }
      return logsAt
        .filter((l) => BigInt(l.block) >= args.fromBlock && BigInt(l.block) <= args.toBlock)
        .map((l) => ({
          args: {
            owner: OWNER,
            vault: l.vault,
            beneficiary: BENEFICIARY,
            inactivityPeriod: 600n,
            gracePeriod: 300n,
          },
          blockNumber: BigInt(l.block),
          transactionHash: `0x${l.block.toString(16).padStart(64, "0")}` as Hash,
        }));
    },
  };
  return client as unknown as PublicClient & { calls: StubCall[] };
}

function registryPath(): string {
  return join(mkdtempSync(join(tmpdir(), "keeper-discovery-resume-")), "registry.json");
}

function loadRegistry(path: string): VaultRegistry {
  return VaultRegistry.load(path, { chainId: 1952, factory: FACTORY });
}

describe("Keeper discovery checkpointing, budget and resume (Stage 1 fix)", function () {
  it("checkpointing: progress is persisted during the scan, so a mid-scan death loses only un-checkpointed chunks", async function () {
    const path = registryPath();
    const registry = loadRegistry(path);
    const client = stubClient(40); // every request from block 40 on fails
    await assert.rejects(
      scanForVaults({
        publicClient: client,
        factory: FACTORY,
        registry,
        fromBlockFloor: 0n,
        chunkBlocks: 10n,
        checkpointEveryChunks: 2,
        headBlock: HEAD,
      }),
      /simulated process death/,
    );
    // Chunks [0-9],[10-19] checkpointed at block 19; [20-29],[30-39]
    // checkpointed at block 39; the chunk starting at 40 died.
    const reloaded = loadRegistry(path);
    assert.equal(reloaded.lastScannedBlock, 39n);
    assert.equal(reloaded.size, 1);
    assert.deepEqual(
      reloaded.vaultAddresses().map((a) => a.toLowerCase()),
      [VAULT_A.toLowerCase()],
    );
  });

  it("budget exhaustion: stops cleanly, persists a truthful watermark, and reports complete: false", async function () {
    const path = registryPath();
    const registry = loadRegistry(path);
    const progress: { scannedTo: bigint; complete: boolean }[] = [];
    const result = await scanForVaults({
      publicClient: stubClient(),
      factory: FACTORY,
      registry,
      fromBlockFloor: 0n,
      chunkBlocks: 10n,
      maxBlocksPerScan: 35n,
      headBlock: HEAD,
      onProgress: (p) => progress.push({ scannedTo: p.scannedTo, complete: p.complete }),
    });
    assert.equal(result.complete, false);
    // Budget 35: chunks of 10 are scanned while the running total is
    // below the budget at chunk start -> 4 chunks, blocks 0..39.
    assert.equal(result.scannedTo, 39n);
    assert.equal(result.head, HEAD);
    assert.equal(registry.lastScannedBlock, 39n);
    assert.equal(result.totalVaults, 1); // vault A only; B is out of range
    // The persisted file tells the same story.
    const reloaded = loadRegistry(path);
    assert.equal(reloaded.lastScannedBlock, 39n);
    assert.equal(reloaded.size, 1);
    // Progress was reported and never claimed completion.
    assert.ok(progress.length >= 1);
    assert.equal(progress[progress.length - 1].complete, false);
  });

  it("resume: the next scan continues from the watermark minus the lookback and misses nothing", async function () {
    const path = registryPath();
    const registry = loadRegistry(path);
    await scanForVaults({
      publicClient: stubClient(),
      factory: FACTORY,
      registry,
      fromBlockFloor: 0n,
      chunkBlocks: 10n,
      maxBlocksPerScan: 35n,
      headBlock: HEAD,
    });
    assert.equal(registry.lastScannedBlock, 39n);

    const client = stubClient();
    const reloaded = loadRegistry(path);
    const result = await scanForVaults({
      publicClient: client,
      factory: FACTORY,
      registry: reloaded,
      fromBlockFloor: 0n,
      chunkBlocks: 10n,
      lookbackBlocks: 10n,
      headBlock: HEAD,
    });
    // Resume point = watermark 39 - lookback 10 + 1 = block 30.
    assert.equal(client.calls[0].from, 30n);
    assert.equal(result.complete, true);
    assert.equal(result.scannedTo, HEAD);
    assert.equal(reloaded.lastScannedBlock, HEAD);
    // Vault B (block 55) is now found; vault A is not duplicated.
    assert.equal(reloaded.size, 2);
    assert.equal(result.added.length, 1);
    assert.equal(result.added[0].vault.toLowerCase(), VAULT_B.toLowerCase());
  });

  it("completion: an unbounded scan reaches the head and reports complete: true", async function () {
    const path = registryPath();
    const registry = loadRegistry(path);
    const progress: { scannedTo: bigint; complete: boolean }[] = [];
    const result = await scanForVaults({
      publicClient: stubClient(),
      factory: FACTORY,
      registry,
      fromBlockFloor: 0n,
      chunkBlocks: 10n,
      headBlock: HEAD,
      onProgress: (p) => progress.push({ scannedTo: p.scannedTo, complete: p.complete }),
    });
    assert.equal(result.complete, true);
    assert.equal(result.scannedTo, HEAD);
    assert.equal(registry.lastScannedBlock, HEAD);
    assert.equal(result.totalVaults, 2);
    assert.equal(progress[progress.length - 1].complete, true);
    assert.equal(progress[progress.length - 1].scannedTo, HEAD);
  });

  it("env: the discovery budget defaults to 250k blocks and is validated", function () {
    const KEY = `0x${"11".repeat(32)}`;
    assert.equal(parseTestnetEnv({ KEEPER_PRIVATE_KEY: KEY }).discoveryBudgetBlocks, 250_000n);
    assert.equal(
      parseTestnetEnv({ KEEPER_PRIVATE_KEY: KEY, KEEPER_DISCOVERY_BUDGET_BLOCKS: "120000" })
        .discoveryBudgetBlocks,
      120_000n,
    );
    assert.throws(
      () => parseTestnetEnv({ KEEPER_PRIVATE_KEY: KEY, KEEPER_DISCOVERY_BUDGET_BLOCKS: "50" }),
      /KEEPER_DISCOVERY_BUDGET_BLOCKS/,
    );
    assert.throws(
      () => parseTestnetEnv({ KEEPER_PRIVATE_KEY: KEY, KEEPER_DISCOVERY_BUDGET_BLOCKS: "abc" }),
      /KEEPER_DISCOVERY_BUDGET_BLOCKS/,
    );
  });
});
