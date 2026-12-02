/**
 * SIGNATURE keeper runner — X Layer TESTNET (Milestone 9.1).
 *
 * This is the testnet counterpart of keeper/run.ts (which remains the
 * local-Hardhat-only harness). It:
 * - refuses every chain except X Layer Testnet (1952) — mainnet 196 and
 *   local 31337 included (see keeper/testnet.ts),
 * - discovers ALL V2 vaults from the factory's VaultCreated events into a
 *   persistent registry (keeper/discovery.ts) instead of a hand-typed list,
 * - holds a single-instance lock for its whole lifetime,
 * - recreates the Keeper whenever discovery changes the vault set (keeper
 *   state persists on disk, so recreation loses nothing),
 * - emits a structured heartbeat line every cycle for monitoring,
 * - re-verifies the chain inside the Keeper on a periodic cadence.
 *
 * The keeper key comes from the KEEPER_PRIVATE_KEY environment variable at
 * process start. It is never written to disk, logged, or committed. See
 * keeper/TESTNET_KEEPER.md for provisioning, rotation, and hosting.
 *
 * Usage:
 *   KEEPER_PRIVATE_KEY=0x<dedicated keeper wallet key> \
 *   npx hardhat run keeper/run-testnet.ts --network xlayerTestnet
 * (or any ts runner; the process only needs the env and an RPC URL.)
 */

import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { xLayerTestnet } from "viem/chains";
import { Keeper, type LogLevel } from "./keeper.js";
import { scanForVaults, VaultRegistry } from "./discovery.js";
import {
  acquireInstanceLock,
  assertChainAllowed,
  parseTestnetEnv,
  XLAYER_TESTNET_CHAIN_ID,
} from "./testnet.js";

function log(level: LogLevel | "heartbeat", message: string) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, message }));
}

async function main() {
  const cfg = parseTestnetEnv(process.env);
  const lock = acquireInstanceLock(cfg.lockPath);
  const shutdown = () => {
    lock.release();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  try {
    const account = privateKeyToAccount(cfg.privateKey);
    const publicClient = createPublicClient({ chain: xLayerTestnet, transport: http(cfg.rpcUrl) });
    const walletClient = createWalletClient({
      account,
      chain: xLayerTestnet,
      transport: http(cfg.rpcUrl),
    });

    const chainId = await publicClient.getChainId();
    assertChainAllowed(chainId);

    const registry = VaultRegistry.load(cfg.registryPath, {
      chainId: XLAYER_TESTNET_CHAIN_ID,
      factory: cfg.factory,
    });
    if (registry.recoveredFromCorruption) {
      log("alert", `Vault registry at ${cfg.registryPath} was unreadable; rebuilding from block ${cfg.discoveryFromBlock}`);
    }

    log(
      "info",
      `Testnet keeper ${account.address} starting on chain ${chainId}; factory ${cfg.factory}; poll ${cfg.pollMs}ms`,
    );

    let keeper: Keeper | null = null;
    let watchedKey = "";

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const cycleChain = await publicClient.getChainId();
      assertChainAllowed(cycleChain);

      const scan = await scanForVaults({
        publicClient,
        factory: cfg.factory,
        registry,
        fromBlockFloor: cfg.discoveryFromBlock,
        maxBlocksPerScan: cfg.discoveryBudgetBlocks,
        onProgress: (p) => {
          log(
            "info",
            `Discovery progress: scanned to block ${p.scannedTo} of ${p.head} (${p.totalVaults} vaults so far)`,
          );
        },
      });
      for (const entry of scan.added) {
        log("info", `Discovered vault ${entry.vault} (owner ${entry.owner}, created block ${entry.createdBlock})`);
      }
      if (!scan.complete) {
        log(
          "warn",
          `Discovery incomplete: scanned to block ${scan.scannedTo} of ${scan.head}; progress saved in the registry and the scan will resume from there next cycle. Vaults in the unscanned range are not monitored yet.`,
        );
      }

      const vaults = registry.vaultAddresses();
      const key = vaults.join(",");
      if (!keeper || key !== watchedKey) {
        keeper = new Keeper({
          publicClient,
          walletClient,
          vaults,
          statePath: cfg.statePath,
          expectedChainId: XLAYER_TESTNET_CHAIN_ID,
          feeSafetyMarginBps: cfg.feeSafetyMarginBps,
          logger: (level, message) => log(level, message),
        });
        watchedKey = key;
      }

      await keeper.tick();

      const keeperBalance = await publicClient.getBalance({ address: account.address });
      log(
        "heartbeat",
        `vaults=${vaults.length} registryBlock=${registry.lastScannedBlock} keeperBalanceWei=${keeperBalance}`,
      );

      if (cfg.once) break;
      await new Promise((resolve) => setTimeout(resolve, cfg.pollMs));
    }
  } finally {
    lock.release();
  }
}

main().catch((err) => {
  console.error("Testnet keeper failed:", err);
  process.exit(1);
});
