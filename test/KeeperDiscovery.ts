import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { network } from "hardhat";
import type { Address, PublicClient } from "viem";
import { scanForVaults, VaultRegistry } from "../keeper/discovery.js";

describe("Keeper vault discovery (Milestone 9.1)", async function () {
  const { viem } = await network.create();
  const publicClient = (await viem.getPublicClient()) as unknown as PublicClient;
  const [owner, beneficiary, other] = await viem.getWalletClients();

  function registryPath(): string {
    return join(mkdtempSync(join(tmpdir(), "keeper-discovery-")), "registry.json");
  }

  async function deployFactory() {
    return viem.deployContract("SignatureVaultFactory");
  }

  it("discovers vaults from VaultCreated events and persists the registry", async function () {
    const factory = await deployFactory();
    await factory.write.createVault([beneficiary.account.address, 600n, 300n], {
      account: owner.account,
      value: 10n ** 16n,
    });
    await factory.write.createVault([other.account.address, 600n, 300n], {
      account: owner.account,
    });
    const path = registryPath();
    const registry = VaultRegistry.load(path, { chainId: 31337, factory: factory.address });
    const result = await scanForVaults({
      publicClient,
      factory: factory.address,
      registry,
      fromBlockFloor: 0n,
      chunkBlocks: 2n, // force multi-chunk scanning
    });
    assert.equal(result.added.length, 2);
    assert.equal(result.totalVaults, 2);
    const onChain = await factory.read.getVaults([owner.account.address]);
    assert.deepEqual(
      registry.vaultAddresses().map((a) => a.toLowerCase()),
      onChain.map((a: Address) => a.toLowerCase()),
    );
    // Registry survived a reload from disk.
    const reloaded = VaultRegistry.load(path, { chainId: 31337, factory: factory.address });
    assert.equal(reloaded.size, 2);
    assert.equal(reloaded.recoveredFromCorruption, false);
  });

  it("is idempotent and incremental: rescans add nothing, new vaults add one", async function () {
    const factory = await deployFactory();
    await factory.write.createVault([beneficiary.account.address, 600n, 300n], {
      account: owner.account,
    });
    const registry = VaultRegistry.load(registryPath(), {
      chainId: 31337,
      factory: factory.address,
    });
    const opts = {
      publicClient,
      factory: factory.address,
      registry,
      fromBlockFloor: 0n,
    };
    const first = await scanForVaults(opts);
    assert.equal(first.added.length, 1);
    const second = await scanForVaults(opts);
    assert.equal(second.added.length, 0);
    assert.equal(second.totalVaults, 1);

    await factory.write.createVault([other.account.address, 900n, 300n], {
      account: owner.account,
    });
    const third = await scanForVaults(opts);
    assert.equal(third.added.length, 1);
    assert.equal(third.totalVaults, 2);
  });

  it("reorg-safe lookback: rewinding the resume point re-scans without duplicates", async function () {
    const factory = await deployFactory();
    await factory.write.createVault([beneficiary.account.address, 600n, 300n], {
      account: owner.account,
    });
    const registry = VaultRegistry.load(registryPath(), {
      chainId: 31337,
      factory: factory.address,
    });
    await scanForVaults({
      publicClient,
      factory: factory.address,
      registry,
      fromBlockFloor: 0n,
    });
    assert.equal(registry.size, 1);
    // Simulate a reorg/restart that rewinds the scan cursor far behind the
    // vault's creation block: the lookback re-reads those blocks and the
    // registry must stay at exactly one entry for the vault.
    registry.file.lastScannedBlock = "0";
    const rescan = await scanForVaults({
      publicClient,
      factory: factory.address,
      registry,
      fromBlockFloor: 0n,
      lookbackBlocks: 500n,
    });
    assert.equal(rescan.added.length, 0);
    assert.equal(registry.size, 1);
  });

  it("recovers from a corrupt registry file by rebuilding fresh", async function () {
    const path = registryPath();
    writeFileSync(path, "{ this is not json");
    const registry = VaultRegistry.load(path, {
      chainId: 31337,
      factory: "0x9C8BEF449b5a3963D7B823f17f96698BE9DCc466",
    });
    assert.equal(registry.recoveredFromCorruption, true);
    assert.equal(registry.size, 0);
  });

  it("refuses a registry written for a different chain or factory", async function () {
    const factory = await deployFactory();
    const path = registryPath();
    const registry = VaultRegistry.load(path, { chainId: 31337, factory: factory.address });
    await scanForVaults({
      publicClient,
      factory: factory.address,
      registry,
      fromBlockFloor: 0n,
    });
    const mismatched = VaultRegistry.load(path, { chainId: 1952, factory: factory.address });
    assert.equal(mismatched.size, 0); // treated as fresh, not trusted
  });
});
