/**
 * SIGNATURE keeper — read-only state reconciliation (Milestone 9.2.1).
 *
 * The keeper's state file is a cache of on-chain truth, and it can drift:
 * in Milestone 9.2 the first live delivery succeeded on-chain (receipt +
 * InheritanceDelivered event verified), but a stale RPC balance read made
 * the keeper record VERIFICATION_FAILED and return the vault to
 * "watching". The chain is the authority; this tool repairs the cache.
 *
 * For every vault in the state file that is not yet marked delivered it
 * checks, using ONLY read calls:
 *   1. a recorded txHash's receipt — success + a matching delivery event
 *      in the receipt marks the vault delivered;
 *   2. otherwise, a Claimable vault with a zero balance — a chunked
 *      backward search for its InheritanceDelivered event (the X Layer
 *      testnet RPC caps eth_getLogs at 100 blocks per request) marks it
 *      delivered with the event's amount and transaction hash.
 * Anything else is reported and left untouched. The state file is
 * rewritten atomically (temp file + rename) only when an entry changed.
 *
 * This tool NEVER constructs a wallet client, never reads a private key,
 * and cannot sign or submit anything. Run from the repository root:
 *   npx hardhat run keeper/reconcile.ts
 * Env: KEEPER_RPC_URL, KEEPER_STATE_PATH, RECONCILE_SEARCH_BLOCKS.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import {
  createPublicClient,
  defineChain,
  http,
  toEventSelector,
  type Address,
  type Hash,
  type PublicClient,
} from "viem";

const XLAYER_TESTNET_CHAIN_ID = 1952;
const DELIVERY_EVENT = "InheritanceDelivered(address,address,uint256)";
const LOG_CHUNK = 100n;

const vaultReadAbi = [
  { type: "function", name: "status", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "beneficiary", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
] as const;

interface VaultStateEntry {
  phase: string;
  txHash?: Hash;
  attempts?: number;
  updatedAt?: number;
  beneficiary?: Address;
  deliveredAmount?: string;
  beneficiaryBalanceBefore?: string;
  lastError?: string;
  nextRetryAt?: number;
  [key: string]: unknown;
}

interface StateFileShape {
  version: number;
  vaults: Record<string, VaultStateEntry>;
}

interface DeliveryHit {
  triggeredBy: Address;
  beneficiary: Address;
  amount: bigint;
  txHash: Hash;
  blockNumber: bigint;
}

function unpadAddress(topic: string): Address {
  return `0x${topic.slice(-40)}` as Address;
}

function parseDeliveryLog(log: {
  address: Address;
  topics: readonly string[];
  data: string;
  transactionHash: Hash;
  blockNumber: bigint | null;
}, vault: Address): DeliveryHit | null {
  const selector = toEventSelector(DELIVERY_EVENT);
  if (log.address.toLowerCase() !== vault.toLowerCase()) return null;
  if (log.topics[0] !== selector || log.topics.length < 3) return null;
  return {
    triggeredBy: unpadAddress(log.topics[1]!),
    beneficiary: unpadAddress(log.topics[2]!),
    amount: BigInt(log.data),
    txHash: log.transactionHash,
    blockNumber: log.blockNumber ?? 0n,
  };
}

/** Backward chunked search for the vault's latest delivery event. */
async function searchDelivery(
  client: PublicClient,
  vault: Address,
  maxBlocksBack: bigint,
): Promise<DeliveryHit | null> {
  const head = await client.getBlockNumber();
  const floor = head > maxBlocksBack ? head - maxBlocksBack : 0n;
  for (let end = head; end >= floor; end -= LOG_CHUNK) {
    const from = end - LOG_CHUNK + 1n > floor ? end - LOG_CHUNK + 1n : floor;
    const logs = await client.getLogs({
      address: vault,
      topics: [toEventSelector(DELIVERY_EVENT)],
      fromBlock: from,
      toBlock: end,
    } as never);
    for (let i = (logs as unknown[]).length - 1; i >= 0; i--) {
      const hit = parseDeliveryLog((logs as never[])[i] as never, vault);
      if (hit) return hit;
    }
    if (from === floor) break;
  }
  return null;
}

async function main() {
  const rpcUrl = process.env.KEEPER_RPC_URL ?? "https://testrpc.xlayer.tech/terigon";
  const statePath = process.env.KEEPER_STATE_PATH ?? "keeper/keeper-state.testnet.json";
  const searchBlocks = BigInt(process.env.RECONCILE_SEARCH_BLOCKS ?? "100000");

  if (!existsSync(statePath)) {
    console.error(JSON.stringify({ level: "error", message: `state file not found: ${statePath}` }));
    process.exit(1);
  }
  const state = JSON.parse(readFileSync(statePath, "utf8")) as StateFileShape;

  const chain = defineChain({
    id: XLAYER_TESTNET_CHAIN_ID,
    name: "X Layer Testnet",
    nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const client = createPublicClient({ chain, transport: http(rpcUrl, { batch: false }) });
  const chainId = await client.getChainId();
  if (chainId !== XLAYER_TESTNET_CHAIN_ID) {
    console.error(JSON.stringify({ level: "error", message: `refusing to reconcile on chain ${chainId}; expected ${XLAYER_TESTNET_CHAIN_ID}` }));
    process.exit(1);
  }

  let changed = false;
  for (const [key, entry] of Object.entries(state.vaults)) {
    const vault = key as Address;
    const phaseBefore = entry.phase;
    const report = (action: string, extra: Record<string, unknown> = {}) =>
      console.log(JSON.stringify({ vault, phaseBefore, action, ...extra }));

    if (entry.phase === "delivered") {
      report("already-delivered");
      continue;
    }

    let hit: DeliveryHit | null = null;
    let via = "";

    if (entry.txHash) {
      const receipt = await client.getTransactionReceipt({ hash: entry.txHash }).catch(() => null);
      if (receipt?.status === "success") {
        for (const log of receipt.logs) {
          const parsed = parseDeliveryLog(log as never, vault);
          if (parsed && (!entry.beneficiary || parsed.beneficiary.toLowerCase() === entry.beneficiary.toLowerCase())) {
            hit = parsed;
            via = "receipt";
            break;
          }
        }
        if (!hit) {
          report("receipt-success-but-no-matching-event", { txHash: entry.txHash });
          continue;
        }
      } else if (receipt?.status === "reverted") {
        report("receipt-reverted-left-for-keeper", { txHash: entry.txHash });
        continue;
      }
    }

    if (!hit) {
      const [status, balance] = await Promise.all([
        client.readContract({ address: vault, abi: vaultReadAbi, functionName: "status" }),
        client.getBalance({ address: vault }),
      ]);
      if (status === 2 && balance === 0n) {
        hit = await searchDelivery(client, vault, searchBlocks);
        via = "event-search";
      } else {
        report("not-settled-on-chain", { status, balanceWei: balance.toString() });
        continue;
      }
    }

    if (!hit) {
      report("no-delivery-event-found");
      continue;
    }

    entry.phase = "delivered";
    entry.deliveredAmount = hit.amount.toString();
    entry.txHash = hit.txHash;
    delete entry.lastError;
    delete entry.nextRetryAt;
    delete entry.beneficiaryBalanceBefore;
    entry.updatedAt = Date.now();
    changed = true;
    report("marked-delivered", {
      via,
      txHash: hit.txHash,
      triggeredBy: hit.triggeredBy,
      beneficiary: hit.beneficiary,
      amountWei: hit.amount.toString(),
      block: hit.blockNumber.toString(),
    });
  }

  if (changed) {
    const tmp = `${statePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    renameSync(tmp, statePath);
    console.log(JSON.stringify({ level: "info", message: `state file updated: ${statePath}` }));
  } else {
    console.log(JSON.stringify({ level: "info", message: "no changes; state already consistent" }));
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ level: "error", message: err instanceof Error ? err.message : String(err) }));
  process.exit(1);
});
