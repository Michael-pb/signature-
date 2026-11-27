import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { decodeEventLog, getAddress, getContractAddress, toFunctionSelector } from "viem";

const ZERO = "0x0000000000000000000000000000000000000000" as const;
const ONE = 10n ** 18n;
const INVALID_BENEFICIARY = toFunctionSelector("InvalidBeneficiary()");

function errorText(error: unknown): string {
  const seen = new Set<unknown>();
  const parts: string[] = [];
  const pending: unknown[] = [error];
  while (pending.length > 0) {
    const current = pending.pop();
    if (
      typeof current === "string" ||
      typeof current === "number" ||
      typeof current === "bigint"
    ) {
      parts.push(String(current));
      continue;
    }
    if (typeof current !== "object" || current === null || seen.has(current)) {
      continue;
    }
    seen.add(current);
    const record = current as Record<string, unknown>;
    for (const key of ["message", "details", "data", "signature", "shortMessage"]) {
      const value = record[key];
      if (typeof value === "string") parts.push(value);
    }
    if ("cause" in record) pending.push(record.cause);
    if (typeof record.data === "object") pending.push(record.data);
    if ("raw" in record) pending.push(record.raw);
  }
  return parts.join("\n");
}

describe("SignatureVaultFactory", async function () {
  const { viem, networkHelpers } = await network.create();
  const publicClient = await viem.getPublicClient();

  async function deployFactory() {
    const [owner, beneficiary, otherOwner] = await viem.getWalletClients();
    const factory = await viem.deployContract("SignatureVaultFactory");
    const implementation = await viem.getContractAt(
      "SignatureVault",
      await factory.read.implementation(),
    );
    return {
      owner: owner!,
      beneficiary: beneficiary!,
      otherOwner: otherOwner!,
      factory,
      implementation,
    };
  }

  function same(actual: string, expected: string) {
    assert.equal(getAddress(actual), getAddress(expected));
  }

  async function nextCloneAddress(factoryAddress: `0x${string}`) {
    const nonce = await publicClient.getTransactionCount({
      address: factoryAddress,
    });
    return getContractAddress({ from: factoryAddress, nonce });
  }

  it("deploys a locked implementation and exposes no admin surface", async function () {
    const { factory, implementation, owner, beneficiary } =
      await networkHelpers.loadFixture(deployFactory);

    assert.notEqual(implementation.address, ZERO);
    const code = await publicClient.getBytecode({
      address: implementation.address,
    });
    assert.ok(code && code !== "0x");
    assert.equal(await implementation.read.owner(), ZERO);

    await viem.assertions.revertWithCustomError(
      implementation.write.initialize(
        [owner.account!.address, beneficiary.account!.address, 600n, 300n],
        { account: owner.account },
      ),
      implementation,
      "InvalidInitialization",
    );

    const functions = factory.abi
      .filter((item) => item.type === "function")
      .map((item) => ("name" in item ? item.name : ""))
      .sort();
    assert.deepEqual(functions, ["createVault", "getVaults", "implementation"]);
    await assert.rejects(
      owner.sendTransaction({ to: factory.address, value: 1n }),
    );
    assert.equal(
      await publicClient.getBalance({ address: factory.address }),
      0n,
    );
  });

  it("creates an initialized clone and emits VaultCreated", async function () {
    const { factory, implementation, owner, beneficiary } =
      await networkHelpers.loadFixture(deployFactory);
    const ownerAddress = owner.account!.address;
    const beneficiaryAddress = beneficiary.account!.address;
    const predicted = await nextCloneAddress(factory.address);
    const hash = await factory.write.createVault([beneficiaryAddress, 600n, 300n], {
      account: owner.account,
      value: ONE,
    });
    const receipt = await publicClient.getTransactionReceipt({ hash });
    const created = receipt.logs.find(
      (log) => log.address.toLowerCase() === factory.address.toLowerCase(),
    );
    assert.ok(created);
    const createdEvent = decodeEventLog({
      abi: factory.abi,
      data: created.data,
      topics: created.topics,
    });
    assert.equal(createdEvent.eventName, "VaultCreated");
    same(createdEvent.args.owner, ownerAddress);
    same(createdEvent.args.vault, predicted);
    same(createdEvent.args.beneficiary, beneficiaryAddress);
    assert.equal(createdEvent.args.inactivityPeriod, 600n);
    assert.equal(createdEvent.args.gracePeriod, 300n);
    assert.equal(createdEvent.args.initialDeposit, ONE);

    const deposit = receipt.logs
      .filter((log) => log.address.toLowerCase() === predicted.toLowerCase())
      .map((log) =>
        decodeEventLog({
          abi: implementation.abi,
          data: log.data,
          topics: log.topics,
        }),
      )
      .find((event) => event.eventName === "Deposited");
    assert.ok(deposit);
    assert.equal(getAddress(deposit.args.depositor), getAddress(ownerAddress));
    assert.equal(deposit.args.amount, ONE);

    const listed = await factory.read.getVaults([ownerAddress]);
    assert.equal(listed.length, 1);
    same(listed[0], predicted);

    const vault = await viem.getContractAt("SignatureVault", predicted);
    same(await vault.read.owner(), ownerAddress);
    same(await vault.read.beneficiary(), beneficiaryAddress);
    same(await vault.read.factory(), factory.address);
    assert.equal(await vault.read.inactivityPeriod(), 600n);
    assert.equal(await vault.read.gracePeriod(), 300n);
    assert.equal(await vault.read.initialFunded(), true);
    const lastCheckIn = await vault.read.lastCheckIn();
    assert.equal(await vault.read.createdAt(), lastCheckIn);
    assert.equal(await publicClient.getBalance({ address: predicted }), ONE);
    assert.equal(
      await publicClient.getBalance({ address: factory.address }),
      0n,
    );

    const cloneCode = await publicClient.getBytecode({ address: predicted });
    assert.ok(
      cloneCode?.toLowerCase().includes(implementation.address.slice(2).toLowerCase()),
    );

    const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
    assert.equal(lastCheckIn, block.timestamp);

    await viem.assertions.revertWithCustomError(
      vault.write.initialize(
        [ownerAddress, beneficiaryAddress, 600n, 300n],
        { account: owner.account },
      ),
      vault,
      "InvalidInitialization",
    );
  });

  it("allows a zero deposit and does not call fundInitial", async function () {
    const { factory, owner, beneficiary } =
      await networkHelpers.loadFixture(deployFactory);
    const predicted = await nextCloneAddress(factory.address);

    await viem.assertions.emitWithArgs(
      factory.write.createVault(
        [beneficiary.account!.address, 315_360_000n, 315_360_000n],
        { account: owner.account },
      ),
      factory,
      "VaultCreated",
      [
        owner.account!.address,
        predicted,
        beneficiary.account!.address,
        315_360_000n,
        315_360_000n,
        0n,
      ],
    );

    const vault = await viem.getContractAt("SignatureVault", predicted);
    assert.equal(await vault.read.initialFunded(), false);
    assert.equal(await vault.read.inactivityPeriod(), 315_360_000n);
    assert.equal(await vault.read.gracePeriod(), 315_360_000n);
    assert.equal(await publicClient.getBalance({ address: predicted }), 0n);
    assert.equal(await vault.read.createdAt(), await vault.read.lastCheckIn());
    assert.equal(
      await publicClient.getBalance({ address: factory.address }),
      0n,
    );
  });

  it("rejects invalid inputs and leaves no indexed or deployed clone", async function () {
    const { factory, implementation, owner } =
      await networkHelpers.loadFixture(deployFactory);
    const ownerAddress = owner.account!.address;

    async function rejects(
      beneficiary: string,
      inactivity: bigint,
      grace: bigint,
      error: "InvalidBeneficiary" | "InactivityPeriodOutOfRange" | "GracePeriodOutOfRange",
      args?: readonly bigint[],
    ) {
      const nonce = await publicClient.getTransactionCount({
        address: factory.address,
      });
      const predicted = getContractAddress({ from: factory.address, nonce });
      const factoryBalance = await publicClient.getBalance({
        address: factory.address,
      });
      const call = factory.write.createVault([beneficiary, inactivity, grace], {
        account: owner.account,
        value: ONE,
      });
      if (args === undefined) {
        await viem.assertions.revertWithCustomError(call, implementation, error);
      } else {
        await viem.assertions.revertWithCustomErrorWithArgs(
          call,
          implementation,
          error,
          args,
        );
      }
      assert.equal(
        await publicClient.getTransactionCount({ address: factory.address }),
        nonce,
      );
      assert.equal(await publicClient.getBytecode({ address: predicted }), undefined);
      assert.deepEqual(await factory.read.getVaults([ownerAddress]), []);
      assert.equal(
        await publicClient.getBalance({ address: factory.address }),
        factoryBalance,
      );
    }

    await rejects(ZERO, 600n, 300n, "InvalidBeneficiary");
    await rejects(ownerAddress, 600n, 300n, "InvalidBeneficiary");
    const other = "0x0000000000000000000000000000000000000001";
    await rejects(other, 599n, 300n, "InactivityPeriodOutOfRange", [599n]);
    await rejects(other, 315_360_001n, 300n, "InactivityPeriodOutOfRange", [
      315_360_001n,
    ]);
    await rejects(other, 600n, 299n, "GracePeriodOutOfRange", [299n]);
    await rejects(other, 600n, 315_360_001n, "GracePeriodOutOfRange", [
      315_360_001n,
    ]);
  });

  it("indexes vaults by owner and not by beneficiary", async function () {
    const { factory, owner, beneficiary, otherOwner } =
      await networkHelpers.loadFixture(deployFactory);
    const ownerAddress = owner.account!.address;
    const beneficiaryAddress = beneficiary.account!.address;
    const otherAddress = otherOwner.account!.address;

    await factory.write.createVault([beneficiaryAddress, 600n, 300n], {
      account: owner.account,
    });
    await factory.write.createVault([otherAddress, 600n, 300n], {
      account: owner.account,
    });
    await factory.write.createVault([beneficiaryAddress, 600n, 300n], {
      account: otherOwner.account,
    });

    const ownerVaults = await factory.read.getVaults([ownerAddress]);
    const otherVaults = await factory.read.getVaults([otherAddress]);
    const beneficiaryVaults = await factory.read.getVaults([beneficiaryAddress]);
    assert.equal(ownerVaults.length, 2);
    assert.equal(otherVaults.length, 1);
    assert.deepEqual(beneficiaryVaults, []);
    assert.notEqual(ownerVaults[0].toLowerCase(), ownerVaults[1].toLowerCase());
    assert.notEqual(ownerVaults[0].toLowerCase(), otherVaults[0].toLowerCase());
    assert.notEqual(ownerVaults[1].toLowerCase(), otherVaults[0].toLowerCase());

    const first = await viem.getContractAt("SignatureVault", ownerVaults[0]);
    const second = await viem.getContractAt("SignatureVault", ownerVaults[1]);
    const third = await viem.getContractAt("SignatureVault", otherVaults[0]);
    same(await first.read.owner(), ownerAddress);
    same(await second.read.owner(), ownerAddress);
    same(await second.read.beneficiary(), otherAddress);
    same(await third.read.owner(), otherAddress);
  });

  it("keeps previously forced OKB and forwards only the current deposit", async function () {
    const { factory, owner, beneficiary } =
      await networkHelpers.loadFixture(deployFactory);
    const forced = 5n * ONE;
    await viem.deployContract("ForceFeeder", [factory.address], { value: forced });
    assert.equal(
      await publicClient.getBalance({ address: factory.address }),
      forced,
    );

    const unfunded = await nextCloneAddress(factory.address);
    await factory.write.createVault([beneficiary.account!.address, 600n, 300n], {
      account: owner.account,
    });
    assert.equal(await publicClient.getBalance({ address: unfunded }), 0n);
    assert.equal(
      await publicClient.getBalance({ address: factory.address }),
      forced,
    );

    const funded = await nextCloneAddress(factory.address);
    await factory.write.createVault([beneficiary.account!.address, 600n, 300n], {
      account: owner.account,
      value: ONE,
    });
    assert.equal(await publicClient.getBalance({ address: funded }), ONE);
    assert.equal(
      await publicClient.getBalance({ address: factory.address }),
      forced,
    );

    const vault = await viem.getContractAt("SignatureVault", funded);
    assert.equal(await vault.read.initialFunded(), true);
    assert.equal(await vault.read.createdAt(), await vault.read.lastCheckIn());
    const listed = await factory.read.getVaults([owner.account!.address]);
    assert.equal(listed.length, 2);
  });

  it("mines a reverted creation and keeps the factory index and forced balance", async function () {
    const { factory, owner, beneficiary } =
      await networkHelpers.loadFixture(deployFactory);
    const forced = 4n * ONE;
    await viem.deployContract("ForceFeeder", [factory.address], {
      value: forced,
    });
    await factory.write.createVault([beneficiary.account!.address, 600n, 300n], {
      account: owner.account,
    });

    const ownerAddress = owner.account!.address;
    const beforeVaults = await factory.read.getVaults([ownerAddress]);
    assert.equal(beforeVaults.length, 1);
    const predicted = await nextCloneAddress(factory.address);
    const factoryNonce = await publicClient.getTransactionCount({
      address: factory.address,
    });

    const beforeBlock = await publicClient.getBlockNumber();
    let submitted: `0x${string}` | undefined;
    let caught: unknown;
    try {
      submitted = await factory.write.createVault([ZERO, 600n, 300n], {
        account: owner.account,
        value: ONE,
        gas: 2_000_000n,
      });
    } catch (error) {
      caught = error;
    }

    let hash = submitted;
    if (hash === undefined) {
      const latest = await publicClient.getBlockNumber();
      assert.ok(latest > beforeBlock, "no block was mined for the invalid creation");
      for (let number = latest; number > beforeBlock; number -= 1n) {
        const block = await publicClient.getBlock({
          blockNumber: number,
          includeTransactions: true,
        });
        const mined = block.transactions.find(
          (tx) =>
            typeof tx !== "string" &&
            tx.from.toLowerCase() === ownerAddress.toLowerCase() &&
            tx.to?.toLowerCase() === factory.address.toLowerCase(),
        );
        if (mined !== undefined && typeof mined !== "string") {
          hash = mined.hash;
          break;
        }
      }
    }

    assert.ok(hash, "the invalid creation was not submitted");
    assert.ok(caught !== undefined);
    const text = errorText(caught);
    assert.ok(
      text.includes("InvalidBeneficiary") || text.includes(INVALID_BENEFICIARY.slice(2)),
    );

    const receipt = await publicClient.getTransactionReceipt({ hash });
    assert.equal(receipt.status, "reverted");
    assert.equal(receipt.transactionHash, hash);
    same(receipt.from, ownerAddress);
    assert.equal(receipt.to?.toLowerCase(), factory.address.toLowerCase());
    assert.ok(receipt.gasUsed > 0n);
    assert.ok(receipt.gasUsed < 2_000_000n);

    assert.deepEqual(await factory.read.getVaults([ownerAddress]), beforeVaults);
    assert.equal(await publicClient.getBytecode({ address: predicted }), undefined);
    assert.equal(
      await publicClient.getTransactionCount({ address: factory.address }),
      factoryNonce,
    );
    assert.equal(
      await publicClient.getBalance({ address: factory.address }),
      forced,
    );
  });

  it("still creates vaults after the factory is force-funded (7.6G Finding 8 regression)", async function () {
    const { factory, owner, beneficiary } =
      await networkHelpers.loadFixture(deployFactory);
    const ownerAddress = owner.account!.address;
    const beneficiaryAddress = beneficiary.account!.address;

    // Force 1 OKB into the factory (selfdestruct; the factory has no
    // receive). The balance invariant in createVault is RELATIVE
    // (priorBalance = balance - msg.value), so pre-existing forced funds
    // must not brick vault creation. This locks in the 7.6G correction:
    // there is no force-funding DoS.
    await viem.deployContract("ForceFeeder", [factory.address], { value: ONE });
    assert.equal(await publicClient.getBalance({ address: factory.address }), ONE);

    const hash = await factory.write.createVault(
      [beneficiaryAddress, 600n, 300n],
      { value: ONE, account: owner.account },
    );
    const receipt = await publicClient.getTransactionReceipt({ hash });
    assert.equal(receipt.status, "success");

    const vaults = await factory.read.getVaults([ownerAddress]);
    assert.equal(vaults.length, 1);
    // The deposit reached the vault; the forced funds remain in the factory.
    assert.equal(await publicClient.getBalance({ address: vaults[0]! }), ONE);
    assert.equal(await publicClient.getBalance({ address: factory.address }), ONE);
  });
});
