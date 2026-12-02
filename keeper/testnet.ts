/**
 * SIGNATURE keeper — X Layer Testnet runner support (Milestone 9.1).
 *
 * Pure, testable helpers for the testnet runner (`run-testnet.ts`):
 * - the chain allowlist (1952 only; mainnet 196 and local 31337 refused),
 * - environment parsing (no secrets are stored anywhere — the key is read
 *   from the process environment at startup and never written to disk),
 * - a single-instance lock file so two keeper processes can never watch the
 *   same state file at once.
 */

import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { isAddress, type Address } from "viem";

/** The only chain the testnet keeper may operate on. */
export const XLAYER_TESTNET_CHAIN_ID = 1952;
/** X Layer Mainnet — explicitly refused by this runner. */
export const XLAYER_MAINNET_CHAIN_ID = 196;
/** Local Hardhat chain — served by keeper/run.ts, refused here. */
export const LOCAL_CHAIN_ID = 31337;

/** Deployed V2 factory on X Layer Testnet (Milestone 7.6 deployment). */
export const V2_FACTORY_TESTNET: Address = "0x9C8BEF449b5a3963D7B823f17f96698BE9DCc466";
/** Block the V2 factory was deployed in; discovery never scans below it. */
export const V2_FACTORY_DEPLOYMENT_BLOCK = 47_317_880n;

export function assertChainAllowed(chainId: number): void {
  if (chainId === XLAYER_TESTNET_CHAIN_ID) return;
  if (chainId === XLAYER_MAINNET_CHAIN_ID) {
    throw new Error(
      "Refusing to run: chain 196 is X Layer MAINNET. This runner is testnet-only (1952).",
    );
  }
  if (chainId === LOCAL_CHAIN_ID) {
    throw new Error(
      "Refusing to run: chain 31337 is the local Hardhat network. Use keeper/run.ts for local simulation.",
    );
  }
  throw new Error(
    `Refusing to run: chain ${chainId} is not allowlisted. This runner supports X Layer Testnet (1952) only.`,
  );
}

export interface TestnetKeeperEnv {
  privateKey: `0x${string}`;
  rpcUrl: string;
  factory: Address;
  discoveryFromBlock: bigint;
  registryPath: string;
  statePath: string;
  lockPath: string;
  pollMs: number;
  once: boolean;
  feeSafetyMarginBps: number;
  discoveryBudgetBlocks: bigint;
}

export function parseTestnetEnv(env: Record<string, string | undefined>): TestnetKeeperEnv {
  const key = env.KEEPER_PRIVATE_KEY;
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error(
      "KEEPER_PRIVATE_KEY must be set to a 0x-prefixed 32-byte key for the dedicated keeper wallet (see keeper/TESTNET_KEEPER.md; never commit it).",
    );
  }
  const factoryRaw = env.KEEPER_FACTORY ?? V2_FACTORY_TESTNET;
  if (!isAddress(factoryRaw)) {
    throw new Error(`KEEPER_FACTORY is not a valid address: ${factoryRaw}`);
  }
  const fromBlockRaw = env.KEEPER_DISCOVERY_FROM_BLOCK;
  let discoveryFromBlock = V2_FACTORY_DEPLOYMENT_BLOCK;
  if (fromBlockRaw !== undefined) {
    if (!/^\d+$/.test(fromBlockRaw)) {
      throw new Error(`KEEPER_DISCOVERY_FROM_BLOCK must be a non-negative integer, got: ${fromBlockRaw}`);
    }
    discoveryFromBlock = BigInt(fromBlockRaw);
  }
  const marginRaw = env.KEEPER_FEE_MARGIN_BPS;
  let feeSafetyMarginBps = 15_000;
  if (marginRaw !== undefined) {
    const parsed = Number(marginRaw);
    if (!Number.isInteger(parsed) || parsed < 10_000 || parsed > 100_000) {
      throw new Error(
        `KEEPER_FEE_MARGIN_BPS must be an integer between 10000 (1.0x) and 100000 (10x), got: ${marginRaw}`,
      );
    }
    feeSafetyMarginBps = parsed;
  }
  const pollRaw = env.KEEPER_POLL_MS;
  const pollMs = pollRaw === undefined ? 15_000 : Number(pollRaw);
  if (!Number.isInteger(pollMs) || pollMs < 1_000) {
    throw new Error(`KEEPER_POLL_MS must be an integer >= 1000, got: ${pollRaw}`);
  }
  const budgetRaw = env.KEEPER_DISCOVERY_BUDGET_BLOCKS;
  let discoveryBudgetBlocks = 250_000n;
  if (budgetRaw !== undefined) {
    if (!/^\d+$/.test(budgetRaw)) {
      throw new Error(`KEEPER_DISCOVERY_BUDGET_BLOCKS must be a non-negative integer, got: ${budgetRaw}`);
    }
    discoveryBudgetBlocks = BigInt(budgetRaw);
    if (discoveryBudgetBlocks < 100n) {
      throw new Error(
        `KEEPER_DISCOVERY_BUDGET_BLOCKS must be at least 100 (one discovery chunk), got: ${budgetRaw}`,
      );
    }
  }
  return {
    privateKey: key as `0x${string}`,
    rpcUrl: env.KEEPER_RPC_URL ?? "https://testrpc.xlayer.tech/terigon",
    factory: factoryRaw as Address,
    discoveryFromBlock,
    registryPath: env.KEEPER_REGISTRY_PATH ?? "keeper/vault-registry.testnet.json",
    statePath: env.KEEPER_STATE_PATH ?? "keeper/keeper-state.testnet.json",
    lockPath: env.KEEPER_LOCK_PATH ?? "keeper/keeper.testnet.lock",
    pollMs,
    once: env.KEEPER_ONCE === "1",
    feeSafetyMarginBps,
    discoveryBudgetBlocks,
  };
}

/** True when a process with this pid exists (signal 0 probe). */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export interface InstanceLock {
  release: () => void;
}

/**
 * Acquire the single-instance lock. Fails when another live process holds
 * it; a lock left by a dead process (crash, kill -9) is taken over.
 */
export function acquireInstanceLock(lockPath: string): InstanceLock {
  if (existsSync(lockPath)) {
    const raw = readFileSync(lockPath, "utf8").trim();
    const holder = Number(raw);
    if (Number.isInteger(holder) && holder > 0 && pidAlive(holder)) {
      throw new Error(
        `Another keeper instance (pid ${holder}) already holds ${lockPath}; refusing to start a second one.`,
      );
    }
    // Stale lock from a dead process: take over.
  }
  writeFileSync(lockPath, `${process.pid}\n`, { flag: "w" });
  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      try {
        // Only remove the lock if it is still ours.
        if (readFileSync(lockPath, "utf8").trim() === `${process.pid}`) {
          unlinkSync(lockPath);
        }
      } catch {
        // already gone — fine
      }
    },
  };
}
