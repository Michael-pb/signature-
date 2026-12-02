import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { network } from "hardhat";
import type { Address, PublicClient, WalletClient } from "viem";
import { Keeper } from "../keeper/keeper.js";

const ONE = 10n ** 18n;

describe("Keeper concurrency (Milestone 9.1): two keepers, one vault, one delivery", async function () {
  const { viem, networkHelpers } = await network.create();
  const publicClient = (await viem.getPublicClient()) as unknown as PublicClient;
  const all = await viem.getWalletClients();
  const owner = all[0]!;
  const beneficiary = all[1]!;
  const keeperA = all[7]!;
  const keeperB = all[8]!;

  function statePath(tag: string): string {
    return join(mkdtempSync(join(tmpdir(), `keeper-race-${tag}-`)), "state.json");
  }

  it("exactly one delivery lands even when two keepers tick simultaneously", async function () {
    const factory = await viem.deployContract("SignatureVaultFactory");
    await factory.write.createVault([beneficiary.account.address, 600n, 300n], {
      account: owner.account,
      value: ONE,
    });
    const [vaultAddr] = await factory.read.getVaults([owner.account.address]);
    const vault = vaultAddr as Address;

    // Move past inactivity + grace so the vault is Claimable.
    await networkHelpers.time.increase(901);

    const benBefore = await publicClient.getBalance({ address: beneficiary.account.address });

    const makeKeeper = (wallet: typeof keeperA, tag: string) =>
      new Keeper({
        publicClient,
        walletClient: wallet as unknown as WalletClient,
        vaults: [vault],
        statePath: statePath(tag),
        expectedChainId: 31337,
        logger: () => {},
      });

    const kA = makeKeeper(keeperA, "a");
    const kB = makeKeeper(keeperB, "b");
    await Promise.all([kA.tick(), kB.tick()]);
    // Give any second submission a chance to settle, then tick both again:
    // neither may deliver a second time.
    await Promise.all([kA.tick(), kB.tick()]);

    const benAfter = await publicClient.getBalance({ address: beneficiary.account.address });
    assert.equal(benAfter - benBefore, ONE, "beneficiary must receive the vault balance exactly once");
    assert.equal(await publicClient.getBalance({ address: vault }), 0n);

    const logs = await publicClient.getLogs({
      address: vault,
      event: {
        type: "event",
        name: "InheritanceDelivered",
        inputs: [
          { name: "triggeredBy", type: "address", indexed: true },
          { name: "beneficiary", type: "address", indexed: true },
          { name: "amount", type: "uint256", indexed: false },
        ],
      } as never,
      fromBlock: 0n,
    });
    assert.equal(logs.length, 1, "exactly one InheritanceDelivered event");
  });
});
