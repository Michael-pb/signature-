import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { parseEther } from "viem";

describe("VaultLifecycleIntegration (Milestone 5C End-to-End)", async function () {
  const { viem, networkHelpers } = await network.create();
  const publicClient = await viem.getPublicClient();

  it("completes full lifecycle: deployment, clone creation, discovery, deposit, check-in, grace, claimable, and beneficiary claim", async function () {
    const [owner, beneficiary, recipient, stranger] = await viem.getWalletClients();

    // 1. Factory deployment
    const factory = await viem.deployContract("SignatureVaultFactory");
    const implementationAddress = await factory.read.implementation();
    assert.ok(
      implementationAddress && implementationAddress !== "0x0000000000000000000000000000000000000000",
      "Factory must deploy a locked implementation",
    );

    // 2. Initial discovery: 0 vaults
    const initialVaults = await factory.read.getVaults([owner.account.address]);
    assert.equal(initialVaults.length, 0, "New account should have 0 vaults");

    // 3. Vault creation with initial deposit (1 OKB)
    const inactivityPeriod = 600; // 10 minutes (minimum valid)
    const gracePeriod = 300; // 5 minutes (minimum valid)
    const initialDeposit = parseEther("1.0");

    await factory.write.createVault(
      [beneficiary.account.address, inactivityPeriod, gracePeriod],
      { account: owner.account, value: initialDeposit },
    );

    // 4. Discovery via getVaults(owner)
    const ownerVaults = await factory.read.getVaults([owner.account.address]);
    assert.equal(ownerVaults.length, 1, "Owner should now have 1 vault discovered");
    const vaultAddress = ownerVaults[0];

    // Confirm beneficiary does not own this vault
    const beneficiaryVaults = await factory.read.getVaults([beneficiary.account.address]);
    assert.equal(beneficiaryVaults.length, 0, "Beneficiary should have 0 owned vaults");

    // 5. Vault state verification
    const vault = await viem.getContractAt("SignatureVault", vaultAddress);
    const vaultOwner = await vault.read.owner();
    const vaultBeneficiary = await vault.read.beneficiary();
    const vaultInactivity = await vault.read.inactivityPeriod();
    const vaultGrace = await vault.read.gracePeriod();
    const initialStatus = await vault.read.status();
    const vaultBalance = await publicClient.getBalance({ address: vaultAddress });

    assert.equal(vaultOwner.toLowerCase(), owner.account.address.toLowerCase(), "Owner mismatch");
    assert.equal(vaultBeneficiary.toLowerCase(), beneficiary.account.address.toLowerCase(), "Beneficiary mismatch");
    assert.equal(Number(vaultInactivity), inactivityPeriod, "Inactivity period mismatch");
    assert.equal(Number(vaultGrace), gracePeriod, "Grace period mismatch");
    assert.equal(Number(initialStatus), 0, "Status must be Active (0)");
    assert.equal(vaultBalance, initialDeposit, "Vault balance must equal initial deposit (1 OKB)");

    // 6. Additional deposit by owner (+0.5 OKB)
    const topUp = parseEther("0.5");
    await vault.write.deposit({ account: owner.account, value: topUp });
    const balanceAfterTopUp = await publicClient.getBalance({ address: vaultAddress });
    assert.equal(balanceAfterTopUp, parseEther("1.5"), "Vault balance should now be 1.5 OKB");

    // 7. Time passes (200s), owner check-in refreshes the timer
    await networkHelpers.time.increase(200);
    const deadlineBeforeCheckIn = await vault.read.checkInDeadline();
    await vault.write.checkIn({ account: owner.account });
    const deadlineAfterCheckIn = await vault.read.checkInDeadline();
    assert.ok(deadlineAfterCheckIn > deadlineBeforeCheckIn, "Check-in must advance the deadline");
    assert.equal(await vault.read.status(), 0, "Status remains Active after check-in");

    // 8. Time advancement past inactivity period -> Grace state (1)
    await networkHelpers.time.increase(601);
    const graceStatus = await vault.read.status();
    assert.equal(Number(graceStatus), 1, "Status must transition to Grace (1) after inactivity deadline passes");

    // Premature claim attempt during Grace must revert with NotClaimable
    await viem.assertions.revertWithCustomError(
      vault.write.claim([recipient.account.address], { account: beneficiary.account }),
      vault,
      "NotClaimable",
    );

    // 9. Owner check-in during Grace restores Active status
    await vault.write.checkIn({ account: owner.account });
    assert.equal(Number(await vault.read.status()), 0, "Owner check-in during Grace must restore Active (0)");

    // 10. Time advancement into Grace and then past Grace -> Claimable (2)
    await networkHelpers.time.increase(601); // into Grace
    assert.equal(Number(await vault.read.status()), 1, "Vault is back in Grace");
    await networkHelpers.time.increase(301); // past Grace
    const claimableStatus = await vault.read.status();
    assert.equal(Number(claimableStatus), 2, "Status must transition to Claimable (2) after grace deadline passes");

    // 11. Owner actions are blocked in Claimable state with NotActiveOrGrace
    await viem.assertions.revertWithCustomError(
      vault.write.checkIn({ account: owner.account }),
      vault,
      "NotActiveOrGrace",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.deposit({ account: owner.account, value: parseEther("0.1") }),
      vault,
      "NotActiveOrGrace",
    );
    await viem.assertions.revertWithCustomError(
      vault.write.withdraw([parseEther("0.1")], { account: owner.account }),
      vault,
      "NotActiveOrGrace",
    );

    // Stranger cannot claim: NotBeneficiary
    await viem.assertions.revertWithCustomError(
      vault.write.claim([stranger.account.address], { account: stranger.account }),
      vault,
      "NotBeneficiary",
    );

    // 12. Beneficiary executes claim to designated recipient
    const recipientBalanceBefore = await publicClient.getBalance({ address: recipient.account.address });
    const claimTxHash = await vault.write.claim([recipient.account.address], { account: beneficiary.account });
    assert.ok(claimTxHash, "Claim transaction should return a tx hash");

    // 13. Final balance assertions
    const finalVaultBalance = await publicClient.getBalance({ address: vaultAddress });
    assert.equal(finalVaultBalance, 0n, "Vault balance must be 0 after successful claim");

    const recipientBalanceAfter = await publicClient.getBalance({ address: recipient.account.address });
    const transferred = recipientBalanceAfter - recipientBalanceBefore;
    assert.equal(transferred, parseEther("1.5"), "Recipient must receive exactly 1.5 OKB transferred from vault");
  });
});
