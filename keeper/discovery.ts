/**
 * SIGNATURE keeper — V2 vault discovery (Milestone 9.1).
 *
 * The factory offers no global vault enumeration (`getVaults` is per-owner),
 * so the authoritative registry of V2 vaults is the factory's `VaultCreated`
 * event stream. This module scans those logs incrementally, persists a
 * registry file atomically, and is safe against shallow chain reorganisations:
 *
 * - Incremental: each scan resumes from the last scanned block.
 * - Reorg-safe lookback: every scan re-reads a trailing window of blocks
 *   (`lookbackBlocks`) behind the resume point, so a vault whose creation
 *   block was reorged and re-mined is still observed.
 * - Idempotent and append-only: registry entries are keyed by vault address;
 *   re-scanning the same logs never duplicates an entry, and an entry is
 *   never removed by a scan (a reorg that *erases* a creation would surface
 *   as a vault with no code, which the keeper's per-vault reads handle by
 *   logging an error, never by acting on stale data — delivery decisions are
 *   always made from fresh `status()`/balance reads in the Keeper itself).
 * - Corruption-tolerant: an unreadable registry file starts fresh from the
 *   configured floor block; the next full scan rebuilds it.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Address, Hash, PublicClient } from "viem";

/** Minimal factory ABI: only the creation event is needed for discovery. */
export const factoryDiscoveryAbi = [
  {
    type: "event",
    name: "VaultCreated",
    inputs: [
      { name: "owner", type: "address", indexed: true },
      { name: "vault", type: "address", indexed: true },
      { name: "beneficiary", type: "address", indexed: false },
      { name: "inactivityPeriod", type: "uint256", indexed: false },
      { name: "gracePeriod", type: "uint256", indexed: false },
      { name: "initialDeposit", type: "uint256", indexed: false },
    ],
  },
] as const;

export interface RegistryEntry {
  vault: Address;
  owner: Address;
  beneficiary: Address;
  inactivityPeriod: string;
  gracePeriod: string;
  createdBlock: string;
  creationTx: Hash;
}

export interface VaultRegistryFile {
  version: 1;
  chainId: number;
  factory: Address;
  /** Highest block fully scanned (decimal string; bigint-safe). */
  lastScannedBlock: string;
  vaults: Record<string, RegistryEntry>;
}

export class VaultRegistry {
  readonly file: VaultRegistryFile;
  /** True when an existing registry file could not be read and was rebuilt. */
  readonly recoveredFromCorruption: boolean;

  private constructor(
    private readonly path: string,
    file: VaultRegistryFile,
    recovered: boolean,
  ) {
    this.file = file;
    this.recoveredFromCorruption = recovered;
  }

  static load(
    path: string,
    expected: { chainId: number; factory: Address },
  ): VaultRegistry {
    try {
      if (existsSync(path)) {
        const parsed = JSON.parse(readFileSync(path, "utf8")) as VaultRegistryFile;
        if (
          parsed.version === 1 &&
          parsed.chainId === expected.chainId &&
          parsed.factory.toLowerCase() === expected.factory.toLowerCase() &&
          parsed.vaults
        ) {
          return new VaultRegistry(path, parsed, false);
        }
      }
    } catch {
      // fall through to a fresh registry
    }
    const fresh: VaultRegistryFile = {
      version: 1,
      chainId: expected.chainId,
      factory: expected.factory,
      lastScannedBlock: "0",
      vaults: {},
    };
    return new VaultRegistry(path, fresh, existsSync(path));
  }

  get lastScannedBlock(): bigint {
    return BigInt(this.file.lastScannedBlock);
  }

  /** All discovered vault addresses, in creation order. */
  vaultAddresses(): Address[] {
    return Object.values(this.file.vaults)
      .sort((a, b) => Number(BigInt(a.createdBlock) - BigInt(b.createdBlock)))
      .map((e) => e.vault);
  }

  get size(): number {
    return Object.keys(this.file.vaults).length;
  }

  /** Add an entry if the vault is not already registered. Returns true when added. */
  add(entry: RegistryEntry): boolean {
    const key = entry.vault.toLowerCase();
    if (this.file.vaults[key]) return false;
    this.file.vaults[key] = entry;
    return true;
  }

  setLastScannedBlock(block: bigint) {
    if (block > this.lastScannedBlock) {
      this.file.lastScannedBlock = block.toString();
    }
  }

  /** Atomic persist (temp file + rename), same pattern as the keeper state. */
  save() {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmpPath = `${this.path}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(this.file, null, 2));
    renameSync(tmpPath, this.path);
  }
}

export interface DiscoveryScanOptions {
  publicClient: PublicClient;
  factory: Address;
  registry: VaultRegistry;
  /** Never scan below this block (the factory deployment block). */
  fromBlockFloor: bigint;
  /** Trailing re-scan window behind the resume point. Default 100 blocks. */
  lookbackBlocks?: bigint;
  /**
   * Max blocks per eth_getLogs request. Default 100 — the X Layer testnet
   * RPC rejects ranges above 100 blocks ("block range greater than 100
   * max"). Oversized ranges are additionally split adaptively on failure
   * (see getLogsAdaptive), so a stricter cap cannot fail a scan outright.
   */
  chunkBlocks?: bigint;
  /** Chain head override for tests; defaults to the client's latest block. */
  headBlock?: bigint;
  /**
   * Persist progress (watermark + entries found so far) every N chunks
   * during the scan, not only at the end. Default 250 chunks. A process
   * killed mid-scan (e.g. a CI job timeout) then loses at most N-1 chunks
   * of progress; the next scan resumes from the persisted watermark
   * (minus the reorg lookback) and cannot miss a vault, because chunks
   * are scanned in order and the watermark only ever advances past
   * fully-fetched chunks.
   */
  checkpointEveryChunks?: number;
  /**
   * Maximum blocks to scan in this call. When the budget is exhausted
   * before reaching the head, the scan stops cleanly: progress is
   * persisted and the result reports `complete: false`. Undefined (the
   * default) scans to the head. The runner sets a budget so a cold scan
   * from the factory floor — ~434k blocks at the RPC's 100-block chunk
   * cap, ~37 min sequentially — fits inside a bounded job across
   * successive runs instead of being killed by a timeout.
   */
  maxBlocksPerScan?: bigint;
  /** Progress callback: invoked at every checkpoint and once at the end. */
  onProgress?: (info: DiscoveryProgress) => void;
}

export interface DiscoveryProgress {
  scannedFrom: bigint;
  /** Last fully scanned block at the time of the report. */
  scannedTo: bigint;
  head: bigint;
  totalVaults: number;
  /** True only when the scan reached the head. */
  complete: boolean;
}

export interface DiscoveryScanResult {
  added: RegistryEntry[];
  totalVaults: number;
  scannedFrom: bigint;
  scannedTo: bigint;
  head: bigint;
  /** True only when the scan reached the head; false on a budget stop. */
  complete: boolean;
}

/**
 * Scan `VaultCreated` logs from the resume point (minus the lookback window)
 * up to the current head, adding any new vaults to the registry and
 * persisting it. Safe to call on every keeper cycle: once caught up, a scan
 * covers only the lookback window plus new blocks.
 */
/** The log fields discovery consumes from a `VaultCreated` log. */
interface VaultCreatedLog {
  args: {
    owner: Address;
    vault: Address;
    beneficiary: Address;
    inactivityPeriod: bigint;
    gracePeriod: bigint;
  };
  blockNumber: bigint | null;
  transactionHash: Hash | null;
}

/**
 * eth_getLogs with adaptive range splitting. Some RPCs cap the block range
 * per request; on failure, halve the range and retry each half recursively.
 * A failing single-block request is rethrown, so genuine errors (auth,
 * malformed params) still surface instead of being retried forever.
 */
async function getLogsAdaptive(
  publicClient: PublicClient,
  factory: Address,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<VaultCreatedLog[]> {
  try {
    const logs = await publicClient.getLogs({
      address: factory,
      event: factoryDiscoveryAbi[0],
      fromBlock,
      toBlock,
    });
    return logs as unknown as VaultCreatedLog[];
  } catch (err) {
    if (fromBlock >= toBlock) throw err;
    const mid = fromBlock + (toBlock - fromBlock) / 2n;
    const left = await getLogsAdaptive(publicClient, factory, fromBlock, mid);
    const right = await getLogsAdaptive(publicClient, factory, mid + 1n, toBlock);
    return [...left, ...right];
  }
}

export async function scanForVaults(
  opts: DiscoveryScanOptions,
): Promise<DiscoveryScanResult> {
  const lookback = opts.lookbackBlocks ?? 100n;
  const chunk = opts.chunkBlocks ?? 100n;
  const checkpointEvery = Math.max(1, Math.floor(opts.checkpointEveryChunks ?? 250));
  const budget = opts.maxBlocksPerScan;
  const head = opts.headBlock ?? (await opts.publicClient.getBlockNumber());

  const last = opts.registry.lastScannedBlock;
  let from = last === 0n ? opts.fromBlockFloor : last - lookback + 1n;
  if (from < opts.fromBlockFloor) from = opts.fromBlockFloor;
  if (from > head) {
    return {
      added: [],
      totalVaults: opts.registry.size,
      scannedFrom: from,
      scannedTo: head,
      head,
      complete: true,
    };
  }

  const added: RegistryEntry[] = [];
  let scannedTo = from - 1n; // last fully scanned block
  let chunksThisScan = 0;
  let blocksThisScan = 0n;
  let complete = false;

  for (let start = from; start <= head; start += chunk) {
    // Budget check happens BEFORE a chunk, and never before the first
    // chunk, so every scan makes progress even with a tiny budget.
    if (budget !== undefined && blocksThisScan > 0n && blocksThisScan >= budget) {
      break;
    }
    const end = start + chunk - 1n > head ? head : start + chunk - 1n;
    const logs = await getLogsAdaptive(opts.publicClient, opts.factory, start, end);
    for (const log of logs) {
      const args = log.args as {
        owner: Address;
        vault: Address;
        beneficiary: Address;
        inactivityPeriod: bigint;
        gracePeriod: bigint;
      };
      const entry: RegistryEntry = {
        vault: args.vault,
        owner: args.owner,
        beneficiary: args.beneficiary,
        inactivityPeriod: args.inactivityPeriod.toString(),
        gracePeriod: args.gracePeriod.toString(),
        createdBlock: log.blockNumber!.toString(),
        creationTx: log.transactionHash!,
      };
      if (opts.registry.add(entry)) added.push(entry);
    }
    scannedTo = end;
    chunksThisScan += 1;
    blocksThisScan += end - start + 1n;
    if (end >= head) {
      complete = true;
      break;
    }
    // Mid-scan checkpoint: persist the watermark and everything found so
    // far, so a killed process resumes here instead of from the floor.
    if (chunksThisScan % checkpointEvery === 0) {
      opts.registry.setLastScannedBlock(scannedTo);
      opts.registry.save();
      opts.onProgress?.({
        scannedFrom: from,
        scannedTo,
        head,
        totalVaults: opts.registry.size,
        complete: false,
      });
    }
  }

  // Final persist. On a budget stop the watermark is the last fully
  // scanned chunk end — never the head — so `complete: false` is always
  // backed by a truthful on-disk resume point.
  if (complete) {
    opts.registry.setLastScannedBlock(head);
  } else if (scannedTo >= from) {
    opts.registry.setLastScannedBlock(scannedTo);
  }
  opts.registry.save();
  opts.onProgress?.({
    scannedFrom: from,
    scannedTo: complete ? head : scannedTo,
    head,
    totalVaults: opts.registry.size,
    complete,
  });
  return {
    added,
    totalVaults: opts.registry.size,
    scannedFrom: from,
    scannedTo: complete ? head : scannedTo,
    head,
    complete,
  };
}
