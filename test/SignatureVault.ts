import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { getAddress, toFunctionSelector } from "viem";

const ZERO = "0x0000000000000000000000000000000000000000" as const;
const ONE = 10n ** 18n;
const REENTRANCY_GUARD_SLOT =
  "0x9b779b17422d0df92223018b32b4d1fa46e071723d6817e2486d003becc55f00" as const;
const GUARD_ERROR = toFunctionSelector("ReentrancyGuardReentrantCall()");

const Status = {
  Active: 0,
  Grace: 1,
  Claimable: 2,
} as const;

describe("SignatureVault", async function () {
  const { viem, networkHelpers } = await network.create();
  const publicClient = await viem.getPublicClient();

  async function deploySignatureVault() {
    const [owner, beneficiary, factory, stranger, payout] =
      await viem.getWalletClients();
    const implementation = await viem.deployContract("SignatureVault");
    const harness = await viem.deployContract("VaultCloneHarness");
    await harness.write.clone([implementation.address]);
    const vault = await viem.getContractAt(
      "SignatureVault",
      await harness.read.lastClone(),
    );
    await vault.write.initialize(
      [
        owner!.account!.address,
        beneficiary!.account!.address,
        600n,
        300n,
      ],
      { account: factory!.account },
    );
    return { owner: owner!, beneficiary: beneficiary!, factory: factory!, stranger: stranger!, payout: payout!, implementation, harness, vault };
  }

  async function freshClone() {
    const env = await networkHelpers.loadFixture(deploySignatureVault);
    await env.harness.write.clone([env.implementation.address]);
    const uninitialized = await viem.getContractAt(
      "SignatureVault",
      await env.harness.read.lastClone(),
    );
    return { ...env, uninitialized };
  }

  async function statusOf(vault: {
    read: { status: () => Promise<unknown> };
  }) {
    return Number(await vault.read.status());
  }

  function same(actual: string, expected: string) {
    assert.equal(getAddress(actual), getAddress(expected));
  }

  it("initializes a clone once and locks the implementation", async function () {
    const { vault, implementation, owner, beneficiary, factory } =
      await networkHelpers.loadFixture(deploySignatureVault);

    same(await vault.read.owner(), owner.account!.address);
    same(await vault.read.beneficiary(), beneficiary.account!.address);
    same(await vault.read.factory(), factory.account!.address);
    assert.equal(await vault.read.inactivityPeriod(), 600n);
    assert.equal(await vault.read.gracePeriod(), 300n);
    assert.equal(await implementation.read.MIN_INACTIVITY_PERIOD(), 600n);
    assert.equal(await implementation.read.MIN_GRACE_PERIOD(), 300n);
    assert.equal(await implementation.read.MAX_PERIOD(), 315_360_000n);

    const lastCheckIn = await vault.read.lastCheckIn();
    assert.equal(await vault.read.createdAt(), lastCheckIn);
    assert.equal(await vault.read.checkInDeadline(), lastCheckIn + 600n);
    assert.equal(await vault.read.graceDeadline(), lastCheckIn + 900n);
    assert.equal(await statusOf(vault), Status.Active);
    assert.equal(await implementation.read.owner(), ZERO);
    assert.notEqual(
      (await vault.read.owner()).toLowerCase(),
      (await implementation.read.owner()).toLowerCase(),
    );

    await viem.assertions.revertWithCustomError(
      vault.write.initialize(
        [owner.account!.address, beneficiary.account!.address, 600n, 300n],
        { account: factory.account },
      ),
      vault,
      "InvalidInitialization",
    );
    await viem.assertions.revertWithCustomError(
      implementation.write.initialize(
        [owner.account!.address, beneficiary.account!.address, 600n, 300n],
        { account: factory.account },
      ),
      implementation,
      "InvalidInitialization",
    );
  });

  it("rejects an invalid owner, beneficiary, or period", async function () {
    const { uninitialized, owner, beneficiary, factory } = await freshClone();
    const ownerAddress = owner.account!.address;
    const beneficiaryAddress = beneficiary.account!.address;

    await viem.assertions.revertWithCustomError(
      uninitialized.write.initialize(
        [ZERO, beneficiaryAddress, 600n, 300n],
        { account: factory.account },
      ),
      uninitialized,
      "InvalidOwner",
    );
    await viem.assertions.revertWithCustomError(
      uninitialized.write.initialize(
        [ownerAddress, ZERO, 600n, 300n],
        { account: factory.account },
      ),
      uninitialized,
      "InvalidBeneficiary",
    );
    await viem.assertions.revertWithCustomError(
      uninitialized.write.initialize(
        [ownerAddress, ownerAddress, 600n, 300n],
        { account: factory.account },
      ),
      uninitialized,
      "InvalidBeneficiary",
    );
    await viem.assertions.revertWithCustomErrorWithArgs(
      uninitialized.write.initialize(
        [ownerAddress, beneficiaryAddress, 599n, 300n],
        { account: factory.account },
      ),
      uninitialized,
      "InactivityPeriodOutOfRange",
      [599n],
    );
    await viem.assertions.revertWithCustomErrorWithArgs(
      uninitialized.write.initialize(
        [ownerAddress, beneficiaryAddress, 315_360_001n, 300n],
        { account: factory.account },
      ),
      uninitialized,
      "InactivityPeriodOutOfRange",
      [315_360_001n],
    );
    await viem.assertions.revertWithCustomErrorWithArgs(
      uninitialized.write.initialize(
        [ownerAddress, beneficiaryAddress, 600n, 299n],
        { account: factory.account },
      ),
      uninitialized,
      "GracePeriodOutOfRange",
      [299n],
    );
    await viem.assertions.revertWithCustomErrorWithArgs(
      uninitialized.write.initialize(
        [ownerAddress, beneficiaryAddress, 600n, 315_360_001n],
        { account: factory.account },
      ),
      uninitialized,
      "GracePeriodOutOfRange",
      [315_360_001n],
    );

    await uninitialized.write.initialize(
      [ownerAddress, beneficiaryAddress, 315_360_000n, 315_360_000n],
      { account: factory.account },
    );
    assert.equal(await uninitialized.read.inactivityPeriod(), 315_360_000n);
    assert.equal(await uninitialized.read.gracePeriod(), 315_360_000n);
  });

  it("rejects a clone that names itself as owner or beneficiary", async function () {
    const { uninitialized, owner, beneficiary, factory } = await freshClone();
    const ownerAddress = owner.account!.address;
    const beneficiaryAddress = beneficiary.account!.address;

    await viem.assertions.revertWithCustomError(
      uninitialized.write.initialize(
        [uninitialized.address, beneficiaryAddress, 600n, 300n],
        { account: factory.account },
      ),
      uninitialized,
      "InvalidOwner",
    );
    await viem.assertions.revertWithCustomError(
      uninitialized.write.initialize(
        [ownerAddress, uninitialized.address, 600n, 300n],
        { account: factory.account },
      ),
      uninitialized,
      "InvalidBeneficiary",
    );

    await uninitialized.write.initialize(
      [ownerAddress, beneficiaryAddress, 600n, 300n],
      { account: factory.account },
    );
    same(await uninitialized.read.owner(), ownerAddress);
    same(await uninitialized.read.beneficiary(), beneficiaryAddress);
    assert.equal(await statusOf(uninitialized), Status.Active);
  });

  it("reports Active, Grace, and Claimable on the exact timestamp boundaries", async function () {
    const { vault } = await networkHelpers.loadFixture(deploySignatureVault);
    const lastCheckIn = await vault.read.lastCheckIn();
    const checkInAt = lastCheckIn + 600n;
    const graceAt = checkInAt + 300n;

    await networkHelpers.time.increaseTo(checkInAt);
    assert.equal(await statusOf(vault), Status.Active);

    await networkHelpers.time.increaseTo(checkInAt + 1n);
    assert.equal(await statusOf(vault), Status.Grace);

    await networkHelpers.time.increaseTo(graceAt);
    assert.equal(await statusOf(vault), Status.Grace);

    await networkHelpers.time.increaseTo(graceAt + 1n);
    assert.equal(await statusOf(vault), Status.Claimable);
  });

  it("blocks anyone but the owner from owner actions", async function () {
    const { vault, stranger, beneficiary } =
      await networkHelpers.loadFixture(deploySignatureVault);

    await viem.assertions.revertWithCustomError(
      vault.write.deposit({ value: ONE, account: stranger!.account }),
      vault,
      "NotOwner",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.checkIn({ account: stranger!.account }),
      vault,
      "NotOwner",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.withdraw([1n], { account: stranger!.account }),
      vault,
      "NotOwner",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.setBeneficiary([stranger!.account!.address], {
        account: stranger!.account,
      }),
      vault,
      "NotOwner",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.executeClaim({ account: stranger!.account }),
      vault,
      "NotClaimable",
    );
  });

  it("rejects automatic delivery at and before the grace deadline, whoever calls", async function () {
    const { vault, owner, beneficiary, stranger } =
      await networkHelpers.loadFixture(deploySignatureVault);
    await vault.write.deposit({ value: ONE, account: owner.account });
    const lastCheckIn = await vault.read.lastCheckIn();
    const graceAt = lastCheckIn + 900n;

    await networkHelpers.time.setNextBlockTimestamp(graceAt);
    await viem.assertions.revertWithCustomError(
      vault.write.executeClaim({ account: beneficiary.account }),
      vault,
      "NotClaimable",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.executeClaim({ account: stranger.account }),
      vault,
      "NotClaimable",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.executeClaim({ account: owner.account }),
      vault,
      "NotClaimable",
    );
  });

  it("lets anyone trigger delivery after grace, always paying the stored beneficiary", async function () {
    const { vault, owner, beneficiary, stranger } =
      await networkHelpers.loadFixture(deploySignatureVault);
    await vault.write.deposit({ value: ONE, account: owner.account });
    const lastCheckIn = await vault.read.lastCheckIn();

    await networkHelpers.time.setNextBlockTimestamp(lastCheckIn + 901n);
    // A complete stranger (the keeper role) triggers; the caller cannot
    // choose the recipient — the stored beneficiary is always paid.
    await viem.assertions.emitWithArgs(
      vault.write.executeClaim({ account: stranger.account }),
      vault,
      "InheritanceDelivered",
      [stranger.account!.address, beneficiary.account!.address, ONE],
    );
    assert.equal(await publicClient.getBalance({ address: vault.address }), 0n);
  });

  it("accepts an owner deposit, rejects zero, and refreshes the check-in", async function () {
    const { vault, owner } = await networkHelpers.loadFixture(deploySignatureVault);
    const before = await vault.read.lastCheckIn();
    await networkHelpers.time.increase(50);

    await viem.assertions.revertWithCustomError(
      vault.write.deposit({ value: 0n, account: owner.account }),
      vault,
      "ZeroValue",
    );
    assert.equal(await vault.read.lastCheckIn(), before);

    await viem.assertions.emitWithArgs(
      vault.write.deposit({ value: ONE, account: owner.account }),
      vault,
      "Deposited",
      [owner.account!.address, ONE],
    );
    const after = await vault.read.lastCheckIn();
    assert.equal(after, BigInt(await networkHelpers.time.latest()));
    assert.ok(after > before);
    assert.equal(
      await publicClient.getBalance({ address: vault.address }),
      ONE,
    );
  });

  it("refreshes the timer on check-in, including during Grace", async function () {
    const { vault, owner } = await networkHelpers.loadFixture(deploySignatureVault);
    const before = await vault.read.lastCheckIn();
    await networkHelpers.time.increase(50);

    await viem.assertions.emitWithArgs(
      vault.write.checkIn({ account: owner.account }),
      vault,
      "CheckedIn",
      [owner.account!.address, (stamp: bigint) => stamp > before],
    );
    assert.equal(
      await vault.read.lastCheckIn(),
      BigInt(await networkHelpers.time.latest()),
    );
    assert.equal(
      await publicClient.getBalance({ address: vault.address }),
      0n,
    );

    const stamped = await vault.read.lastCheckIn();
    await networkHelpers.time.increaseTo(stamped + 601n);
    assert.equal(await statusOf(vault), Status.Grace);
    await vault.write.checkIn({ account: owner.account });
    assert.equal(await statusOf(vault), Status.Active);
    assert.equal(
      await vault.read.checkInDeadline(),
      (await vault.read.lastCheckIn()) + 600n,
    );
  });

  it("refreshes the timer when the owner deposits during Grace", async function () {
    const { vault, owner } = await networkHelpers.loadFixture(deploySignatureVault);
    const lastCheckIn = await vault.read.lastCheckIn();
    await networkHelpers.time.setNextBlockTimestamp(lastCheckIn + 601n);
    await vault.write.deposit({ value: ONE, account: owner.account });
    assert.equal(await vault.read.lastCheckIn(), lastCheckIn + 601n);
    assert.equal(await statusOf(vault), Status.Active);
  });

  it("rejects owner funding actions after the vault is Claimable", async function () {
    const { vault, owner } = await networkHelpers.loadFixture(deploySignatureVault);
    const lastCheckIn = await vault.read.lastCheckIn();
    const claimableAt = lastCheckIn + 901n;
    await networkHelpers.time.increaseTo(claimableAt);

    await viem.assertions.revertWithCustomError(
      vault.write.deposit({ value: ONE, account: owner.account }),
      vault,
      "NotActiveOrGrace",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.checkIn({ account: owner.account }),
      vault,
      "NotActiveOrGrace",
    );
  });

  it("withdraws the requested amount and rejects an empty or excessive withdrawal", async function () {
    const { vault, owner } = await networkHelpers.loadFixture(deploySignatureVault);
    await vault.write.deposit({ value: 2n * ONE, account: owner.account });

    await viem.assertions.revertWithCustomError(
      vault.write.withdraw([0n], { account: owner.account }),
      vault,
      "ZeroValue",
    );
    await viem.assertions.revertWithCustomErrorWithArgs(
      vault.write.withdraw([2n * ONE + 1n], { account: owner.account }),
      vault,
      "InsufficientBalance",
      [2n * ONE, 2n * ONE + 1n],
    );

    const before = await vault.read.lastCheckIn();
    await networkHelpers.time.increase(25);
    await viem.assertions.balancesHaveChanged(
      vault.write.withdraw([ONE], { account: owner.account }),
      [
        { address: vault.address, amount: -ONE },
        { address: owner.account!.address, amount: ONE },
      ],
    );
    assert.equal(
      await publicClient.getBalance({ address: vault.address }),
      ONE,
    );
    assert.ok((await vault.read.lastCheckIn()) > before);
  });

  it("refreshes the timer when the owner withdraws at the grace deadline", async function () {
    const { vault, owner } = await networkHelpers.loadFixture(deploySignatureVault);
    await vault.write.deposit({ value: ONE, account: owner.account });
    const lastCheckIn = await vault.read.lastCheckIn();
    const graceAt = lastCheckIn + 900n;

    await networkHelpers.time.setNextBlockTimestamp(graceAt);
    await viem.assertions.emitWithArgs(
      vault.write.withdraw([ONE], { account: owner.account }),
      vault,
      "Withdrawn",
      [owner.account!.address, ONE],
    );
    assert.equal(await vault.read.lastCheckIn(), graceAt);
    assert.equal(await statusOf(vault), Status.Active);
    assert.equal(await publicClient.getBalance({ address: vault.address }), 0n);
  });

  it("reverts a withdrawal whose recipient rejects OKB and keeps the balance", async function () {
    const { harness, implementation, factory, beneficiary } =
      await networkHelpers.loadFixture(deploySignatureVault);
    const actor = await viem.deployContract("NonPayableActor");
    await harness.write.clone([implementation.address]);
    const vault = await viem.getContractAt(
      "SignatureVault",
      await harness.read.lastClone(),
    );
    await vault.write.initialize(
      [actor.address, beneficiary.account!.address, 600n, 300n],
      { account: factory.account },
    );
    await actor.write.depositTo([vault.address], { value: ONE });
    const stamped = await vault.read.lastCheckIn();
    await networkHelpers.time.increase(20);

    await viem.assertions.revertWithCustomError(
      actor.write.withdrawFrom([vault.address, ONE]),
      vault,
      "TransferFailed",
    );
    assert.equal(await vault.read.lastCheckIn(), stamped);
    assert.equal(await publicClient.getBalance({ address: vault.address }), ONE);
  });

  it("rejects setting the beneficiary to the vault itself", async function () {
    const { vault, owner, beneficiary } =
      await networkHelpers.loadFixture(deploySignatureVault);

    await viem.assertions.revertWithCustomError(
      vault.write.setBeneficiary([vault.address], { account: owner.account }),
      vault,
      "InvalidBeneficiary",
    );
    // The stored beneficiary is unchanged by the rejected update.
    same(await vault.read.beneficiary(), beneficiary.account!.address);
  });

  it("changes the beneficiary only while Active, and delivery pays only the new one", async function () {
    const { vault, owner, beneficiary, payout } =
      await networkHelpers.loadFixture(deploySignatureVault);
    const before = await vault.read.lastCheckIn();
    await networkHelpers.time.increase(30);

    await viem.assertions.revertWithCustomError(
      vault.write.setBeneficiary([ZERO], { account: owner.account }),
      vault,
      "InvalidBeneficiary",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.setBeneficiary([owner.account!.address], { account: owner.account }),
      vault,
      "InvalidBeneficiary",
    );
    await viem.assertions.emitWithArgs(
      vault.write.setBeneficiary([payout!.account!.address], {
        account: owner.account,
      }),
      vault,
      "BeneficiaryUpdated",
      [beneficiary.account!.address, payout!.account!.address],
    );
    same(await vault.read.beneficiary(), payout!.account!.address);
    assert.ok((await vault.read.lastCheckIn()) > before);

    await vault.write.deposit({ value: ONE, account: owner.account });
    const fundedAt = await vault.read.lastCheckIn();

    await networkHelpers.time.increaseTo(fundedAt + 601n);
    await viem.assertions.revertWithCustomError(
      vault.write.setBeneficiary([beneficiary.account!.address], {
        account: owner.account,
      }),
      vault,
      "NotActive",
    );

    await networkHelpers.time.setNextBlockTimestamp(fundedAt + 901n);
    await viem.assertions.revertWithCustomError(
      vault.write.setBeneficiary([beneficiary.account!.address], {
        account: owner.account,
      }),
      vault,
      "NotActive",
    );
    // Even when the OLD beneficiary triggers delivery, the NEW stored
    // beneficiary is paid — the caller can never redirect the payout.
    await viem.assertions.balancesHaveChanged(
      vault.write.executeClaim({ account: beneficiary.account }),
      [
        { address: vault.address, amount: -ONE },
        { address: payout!.account!.address, amount: ONE },
      ],
    );
  });

  it("delivers only after Grace and rejects a duplicate trigger", async function () {
    const { vault, owner, beneficiary, stranger } =
      await networkHelpers.loadFixture(deploySignatureVault);

    await viem.assertions.revertWithCustomError(
      vault.write.executeClaim({ account: beneficiary.account }),
      vault,
      "NotClaimable",
    );

    await vault.write.deposit({ value: ONE, account: owner.account });
    const lastCheckIn = await vault.read.lastCheckIn();
    await networkHelpers.time.setNextBlockTimestamp(lastCheckIn + 901n);

    await viem.assertions.emitWithArgs(
      vault.write.executeClaim({ account: stranger.account }),
      vault,
      "InheritanceDelivered",
      [stranger.account!.address, beneficiary.account!.address, ONE],
    );
    assert.equal(await publicClient.getBalance({ address: vault.address }), 0n);

    // Duplicate trigger: nothing left to deliver, whoever calls.
    await viem.assertions.revertWithCustomError(
      vault.write.executeClaim({ account: beneficiary.account }),
      vault,
      "EmptyVault",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.executeClaim({ account: stranger.account }),
      vault,
      "EmptyVault",
    );
  });

  it("reverts delivery when the stored beneficiary rejects OKB and keeps the balance", async function () {
    const { uninitialized, owner, factory, stranger } = await freshClone();
    const rejecting = await viem.deployContract("NonPayableActor");
    // The stored beneficiary itself is a contract that refuses native OKB.
    await uninitialized.write.initialize(
      [owner.account!.address, rejecting.address, 600n, 300n],
      { account: factory.account },
    );
    await uninitialized.write.deposit({ value: ONE, account: owner.account });
    const lastCheckIn = await uninitialized.read.lastCheckIn();
    await networkHelpers.time.increaseTo(lastCheckIn + 901n);

    await viem.assertions.revertWithCustomError(
      uninitialized.write.executeClaim({ account: stranger.account }),
      uninitialized,
      "TransferFailed",
    );
    // Funds stay in the vault and it remains Claimable for a later retry.
    assert.equal(
      await publicClient.getBalance({ address: uninitialized.address }),
      ONE,
    );
    assert.equal(await statusOf(uninitialized), Status.Claimable);
  });

  it("documents the fixed-beneficiary lock-in after Active (7.6G Finding 2, accepted trade-off)", async function () {
    const { uninitialized, owner, factory, stranger, payout } = await freshClone();
    const rejecting = await viem.deployContract("NonPayableActor");
    const working = payout;
    await uninitialized.write.initialize(
      [owner.account!.address, rejecting.address, 600n, 300n],
      { account: factory.account },
    );
    await uninitialized.write.deposit({ value: ONE, account: owner.account });
    const lastCheckIn = await uninitialized.read.lastCheckIn();
    // Move past Active into Claimable.
    await networkHelpers.time.increaseTo(lastCheckIn + 901n);
    assert.equal(await statusOf(uninitialized), Status.Claimable);

    // The owner can no longer swap in a working beneficiary...
    await viem.assertions.revertWithCustomError(
      uninitialized.write.setBeneficiary([working.account!.address], {
        account: owner.account,
      }),
      uninitialized,
      "NotActive",
    );
    // ...and delivery to the stored, non-receiving beneficiary keeps failing.
    // This lock-in is the accepted fixed-beneficiary trade-off: no rescue path.
    await viem.assertions.revertWithCustomError(
      uninitialized.write.executeClaim({ account: stranger.account }),
      uninitialized,
      "TransferFailed",
    );
    assert.equal(
      await publicClient.getBalance({ address: uninitialized.address }),
      ONE,
    );
  });

  it("lets only the factory fund a clone once, without moving the check-in", async function () {
    const { uninitialized, factory, owner } = await freshClone();
    await viem.assertions.revertWithCustomError(
      uninitialized.write.fundInitial({ value: ONE, account: factory.account }),
      uninitialized,
      "NotFactory",
    );

    const { vault, owner: vaultOwner, factory: vaultFactory, stranger } =
      await networkHelpers.loadFixture(deploySignatureVault);
    const before = await vault.read.lastCheckIn();
    await networkHelpers.time.increase(50);

    await viem.assertions.revertWithCustomError(
      vault.write.fundInitial({ value: ONE, account: vaultOwner.account }),
      vault,
      "NotFactory",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.fundInitial({ value: ONE, account: stranger!.account }),
      vault,
      "NotFactory",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.fundInitial({ value: 0n, account: vaultFactory.account }),
      vault,
      "ZeroValue",
    );
    assert.equal(await vault.read.initialFunded(), false);

    await viem.assertions.emitWithArgs(
      vault.write.fundInitial({ value: ONE, account: vaultFactory.account }),
      vault,
      "Deposited",
      [vaultOwner.account!.address, ONE],
    );
    assert.equal(await vault.read.lastCheckIn(), before);
    assert.equal(await vault.read.initialFunded(), true);
    assert.equal(await publicClient.getBalance({ address: vault.address }), ONE);
    assert.notEqual(
      (await vault.read.factory()).toLowerCase(),
      owner.account!.address.toLowerCase(),
    );

    await viem.assertions.revertWithCustomError(
      vault.write.fundInitial({ value: ONE, account: vaultFactory.account }),
      vault,
      "AlreadyFunded",
    );
  });

  it("lets the owner withdraw forced OKB before Claimable and anyone deliver it after", async function () {
    const { vault, owner, beneficiary, stranger } =
      await networkHelpers.loadFixture(deploySignatureVault);
    const plain = owner.sendTransaction({ to: vault.address, value: 1n });
    await assert.rejects(plain);

    await viem.deployContract("ForceFeeder", [vault.address], { value: 5n * ONE });
    assert.equal(
      await publicClient.getBalance({ address: vault.address }),
      5n * ONE,
    );

    const before = await vault.read.lastCheckIn();
    await networkHelpers.time.increase(15);
    await vault.write.withdraw([5n * ONE], { account: owner.account });
    assert.equal(await publicClient.getBalance({ address: vault.address }), 0n);
    assert.ok((await vault.read.lastCheckIn()) > before);

    await viem.deployContract("ForceFeeder", [vault.address], { value: ONE });
    const stamped = await vault.read.lastCheckIn();
    await networkHelpers.time.setNextBlockTimestamp(stamped + 601n);
    await vault.write.withdraw([ONE], { account: owner.account });
    assert.equal(await vault.read.lastCheckIn(), stamped + 601n);
    assert.equal(await statusOf(vault), Status.Active);

    await viem.deployContract("ForceFeeder", [vault.address], { value: ONE });
    const fundedAt = await vault.read.lastCheckIn();
    await networkHelpers.time.setNextBlockTimestamp(fundedAt + 901n);
    await viem.assertions.revertWithCustomError(
      vault.write.withdraw([ONE], { account: owner.account }),
      vault,
      "NotActiveOrGrace",
    );
    await viem.assertions.balancesHaveChanged(
      vault.write.executeClaim({ account: stranger.account }),
      [
        { address: vault.address, amount: -ONE },
        { address: beneficiary.account!.address, amount: ONE },
      ],
    );
  });

  it("runs the first guarded call on a fresh clone whose guard slot is zero", async function () {
    const { vault, owner } = await networkHelpers.loadFixture(deploySignatureVault);
    const before = await publicClient.getStorageAt({
      address: vault.address,
      slot: REENTRANCY_GUARD_SLOT,
    });
    assert.equal(BigInt(before ?? 0), 0n);

    await vault.write.checkIn({ account: owner.account });
    const after = await publicClient.getStorageAt({
      address: vault.address,
      slot: REENTRANCY_GUARD_SLOT,
    });
    assert.equal(BigInt(after ?? 0), 1n);
    assert.equal(await statusOf(vault), Status.Active);
  });

  it("stops a recipient from reentering withdraw or delivery", async function () {
    const { harness, implementation, factory, beneficiary, owner } =
      await networkHelpers.loadFixture(deploySignatureVault);

    const withdrawer = await viem.deployContract("ReentrantActor");
    await harness.write.clone([implementation.address]);
    const withdrawVault = await viem.getContractAt(
      "SignatureVault",
      await harness.read.lastClone(),
    );
    await withdrawVault.write.initialize(
      [withdrawer.address, beneficiary.account!.address, 600n, 300n],
      { account: factory.account },
    );
    await withdrawer.write.setVault([withdrawVault.address]);
    await withdrawer.write.depositTo({ value: 2n * ONE });
    await withdrawer.write.setAttack([false, ONE]);
    await viem.assertions.balancesHaveChanged(
      withdrawer.write.withdrawFrom([ONE]),
      [
        { address: withdrawVault.address, amount: -ONE },
        { address: withdrawer.address, amount: ONE },
      ],
    );
    assert.equal(await withdrawer.read.innerSucceeded(), false);
    assert.equal(
      ((await withdrawer.read.failure()) as string).slice(0, 10),
      GUARD_ERROR,
    );
    assert.equal(
      await publicClient.getBalance({ address: withdrawVault.address }),
      ONE,
    );

    const claimer = await viem.deployContract("ReentrantActor");
    await harness.write.clone([implementation.address]);
    const claimVault = await viem.getContractAt(
      "SignatureVault",
      await harness.read.lastClone(),
    );
    await claimVault.write.initialize(
      [owner.account!.address, claimer.address, 600n, 300n],
      { account: factory.account },
    );
    await claimer.write.setVault([claimVault.address]);
    await claimVault.write.deposit({ value: ONE, account: owner.account });
    const lastCheckIn = await claimVault.read.lastCheckIn();
    await networkHelpers.time.setNextBlockTimestamp(lastCheckIn + 901n);
    await claimer.write.setAttack([true, 0n]);
    await viem.assertions.balancesHaveChanged(claimer.write.claimToSelf(), [
      { address: claimVault.address, amount: -ONE },
      { address: claimer.address, amount: ONE },
    ]);
    assert.equal(await claimer.read.innerSucceeded(), false);
    assert.equal(
      ((await claimer.read.failure()) as string).slice(0, 10),
      GUARD_ERROR,
    );
    await viem.assertions.revertWithCustomError(
      claimer.write.claimToSelf(),
      claimVault,
      "EmptyVault",
    );
  });
});
