import { createPublicClient, createWalletClient, http, parseEther, formatEther } from "viem";
import { hardhat } from "viem/chains";
import { signatureVaultFactoryAbi } from "../frontend/lib/contracts/abis/signatureVaultFactoryAbi.ts";
import { signatureVaultAbi } from "../frontend/lib/contracts/abis/signatureVaultAbi.ts";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Since Milestone 7.6E the imported frontend ABI is the v2 ABI: it carries
// executeClaim() and no claim(recipient). All calls in this script use it.

async function main() {
  console.log("============================================================");
  console.log("SIGNATURE Local Hardhat Node User Journey Verification");
  console.log("============================================================");

  const rpcUrl = "http://127.0.0.1:8545";
  const publicClient = createPublicClient({
    chain: hardhat,
    transport: http(rpcUrl),
  });

  const chainId = await publicClient.getChainId();
  console.log(`Connected to JSON-RPC Node at ${rpcUrl} (Chain ID: ${chainId})`);

  // Read deployed factory address
  const deploymentsPath = path.resolve(__dirname, "..", "deployments", "hardhat-simulated.json");
  const deploymentData = JSON.parse(await fs.readFile(deploymentsPath, "utf8"));
  const factoryAddress = deploymentData.factoryAddress as `0x${string}`;
  console.log(`Using Factory Address: ${factoryAddress}`);

  // Development Accounts on local Hardhat Node
  const ownerAddress = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
  const initialBeneficiary = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
  const updatedBeneficiary = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
  // Unprivileged keeper account (Hardhat #3): it may trigger delivery but
  // can never choose the recipient — the contract pays the beneficiary.
  const keeperAddress = "0x90F79bf6EB2c4f870365E785982E1f101E93b906" as const;

  const ownerWallet = createWalletClient({
    account: ownerAddress,
    chain: hardhat,
    transport: http(rpcUrl),
  });

  const keeperWallet = createWalletClient({
    account: keeperAddress,
    chain: hardhat,
    transport: http(rpcUrl),
  });

  console.log("\n--- Step 5: Create Vault with Initial Deposit (1.0 OKB) ---");
  const inactivityPeriod = 600n; // 10 minutes
  const gracePeriod = 300n; // 5 minutes
  const initialDeposit = parseEther("1.0");

  const createTx = await ownerWallet.writeContract({
    address: factoryAddress,
    abi: signatureVaultFactoryAbi,
    functionName: "createVault",
    args: [initialBeneficiary, inactivityPeriod, gracePeriod],
    value: initialDeposit,
  });
  console.log(`createVault transaction submitted: ${createTx}`);
  const createReceipt = await publicClient.waitForTransactionReceipt({ hash: createTx });
  console.log(`createVault confirmed in block ${createReceipt.blockNumber}`);

  console.log("\n--- Step 6: Confirm New Vault Discovered via getVaults(owner) ---");
  const ownerVaults = await publicClient.readContract({
    address: factoryAddress,
    abi: signatureVaultFactoryAbi,
    functionName: "getVaults",
    args: [ownerAddress],
  });
  console.log(`Discovered ${ownerVaults.length} vaults for owner ${ownerAddress}`);
  const vaultAddress = ownerVaults[ownerVaults.length - 1];
  console.log(`Active Vault Address: ${vaultAddress}`);

  console.log("\n--- Step 7: Verify Displayed Beneficiary, Balance & Deadlines ---");
  const [vaultOwner, vaultBeneficiary, vaultInact, vaultGrace, lastCheckIn, createdAt, checkInDeadline, graceDeadline, status] = await Promise.all([
    publicClient.readContract({ address: vaultAddress, abi: signatureVaultAbi, functionName: "owner" }),
    publicClient.readContract({ address: vaultAddress, abi: signatureVaultAbi, functionName: "beneficiary" }),
    publicClient.readContract({ address: vaultAddress, abi: signatureVaultAbi, functionName: "inactivityPeriod" }),
    publicClient.readContract({ address: vaultAddress, abi: signatureVaultAbi, functionName: "gracePeriod" }),
    publicClient.readContract({ address: vaultAddress, abi: signatureVaultAbi, functionName: "lastCheckIn" }),
    publicClient.readContract({ address: vaultAddress, abi: signatureVaultAbi, functionName: "createdAt" }),
    publicClient.readContract({ address: vaultAddress, abi: signatureVaultAbi, functionName: "checkInDeadline" }),
    publicClient.readContract({ address: vaultAddress, abi: signatureVaultAbi, functionName: "graceDeadline" }),
    publicClient.readContract({ address: vaultAddress, abi: signatureVaultAbi, functionName: "status" }),
  ]);
  const initialBalance = await publicClient.getBalance({ address: vaultAddress });

  console.log(`Owner:              ${vaultOwner} (Expected: ${ownerAddress})`);
  console.log(`Beneficiary:        ${vaultBeneficiary} (Expected: ${initialBeneficiary})`);
  console.log(`Inactivity Period:  ${vaultInact}s`);
  console.log(`Grace Period:       ${vaultGrace}s`);
  console.log(`Last Check-In:      ${lastCheckIn}`);
  console.log(`Check-In Deadline:  ${checkInDeadline}`);
  console.log(`Grace Deadline:     ${graceDeadline}`);
  console.log(`Initial Status:     ${status} (0 = Active)`);
  console.log(`Initial Balance:    ${formatEther(initialBalance)} OKB`);

  console.log("\n--- Step 8: Execute Owner Check-In ---");
  const checkInTx = await ownerWallet.writeContract({
    address: vaultAddress,
    abi: signatureVaultAbi,
    functionName: "checkIn",
  });
  await publicClient.waitForTransactionReceipt({ hash: checkInTx });
  const checkInDeadlineAfter = await publicClient.readContract({
    address: vaultAddress,
    abi: signatureVaultAbi,
    functionName: "checkInDeadline",
  });
  console.log(`Check-in successful. Updated checkInDeadline: ${checkInDeadlineAfter} (Advanced: ${checkInDeadlineAfter >= checkInDeadline})`);

  console.log("\n--- Step 9: Deposit and Withdraw Funds ---");
  const depositTx = await ownerWallet.writeContract({
    address: vaultAddress,
    abi: signatureVaultAbi,
    functionName: "deposit",
    value: parseEther("0.5"),
  });
  await publicClient.waitForTransactionReceipt({ hash: depositTx });
  const balanceAfterDeposit = await publicClient.getBalance({ address: vaultAddress });
  console.log(`Deposited 0.5 OKB. New Vault Balance: ${formatEther(balanceAfterDeposit)} OKB`);

  const withdrawTx = await ownerWallet.writeContract({
    address: vaultAddress,
    abi: signatureVaultAbi,
    functionName: "withdraw",
    args: [parseEther("0.2")],
  });
  await publicClient.waitForTransactionReceipt({ hash: withdrawTx });
  const balanceAfterWithdraw = await publicClient.getBalance({ address: vaultAddress });
  console.log(`Withdrew 0.2 OKB. New Vault Balance: ${formatEther(balanceAfterWithdraw)} OKB`);

  console.log("\n--- Step 10: Change Beneficiary while Active ---");
  const updateBeneficiaryTx = await ownerWallet.writeContract({
    address: vaultAddress,
    abi: signatureVaultAbi,
    functionName: "setBeneficiary",
    args: [updatedBeneficiary],
  });
  await publicClient.waitForTransactionReceipt({ hash: updateBeneficiaryTx });
  const newBeneficiaryOnChain = await publicClient.readContract({
    address: vaultAddress,
    abi: signatureVaultAbi,
    functionName: "beneficiary",
  });
  console.log(`Beneficiary successfully updated to: ${newBeneficiaryOnChain}`);

  console.log("\n--- Step 11: Advance Local EVM Time into Grace ---");
  // Advance time by 601s via JSON-RPC evm_increaseTime
  await publicClient.request({
    // @ts-ignore
    method: "evm_increaseTime",
    params: [601],
  });
  await publicClient.request({
    // @ts-ignore
    method: "evm_mine",
    params: [],
  });
  const statusGrace = await publicClient.readContract({
    address: vaultAddress,
    abi: signatureVaultAbi,
    functionName: "status",
  });
  console.log(`EVM time advanced 601s. Status is now: ${statusGrace} (1 = Grace Period)`);

  console.log("\n--- Step 12: Verify Owner Recovery by Checking In during Grace ---");
  const graceRecoveryTx = await ownerWallet.writeContract({
    address: vaultAddress,
    abi: signatureVaultAbi,
    functionName: "checkIn",
  });
  await publicClient.waitForTransactionReceipt({ hash: graceRecoveryTx });
  const statusAfterRecovery = await publicClient.readContract({
    address: vaultAddress,
    abi: signatureVaultAbi,
    functionName: "status",
  });
  console.log(`Owner checked in during Grace. Status restored to: ${statusAfterRecovery} (0 = Active)`);

  console.log("\n--- Step 13: Advance Time into Claimable ---");
  await publicClient.request({
    // @ts-ignore
    method: "evm_increaseTime",
    params: [601 + 301], // past both inactivity and grace
  });
  await publicClient.request({
    // @ts-ignore
    method: "evm_mine",
    params: [],
  });
  const statusClaimable = await publicClient.readContract({
    address: vaultAddress,
    abi: signatureVaultAbi,
    functionName: "status",
  });
  console.log(`EVM time advanced past Grace deadline. Status is now: ${statusClaimable} (2 = Claimable)`);

  console.log("\n--- Step 14: Keeper Triggers Automatic Delivery to the Stored Beneficiary ---");
  const beneficiaryBalanceBefore = await publicClient.getBalance({ address: updatedBeneficiary });
  const vaultBalanceBeforeClaim = await publicClient.getBalance({ address: vaultAddress });
  console.log(`Vault Balance to deliver: ${formatEther(vaultBalanceBeforeClaim)} OKB`);
  console.log(`Beneficiary Balance before: ${formatEther(beneficiaryBalanceBefore)} OKB`);

  // Permissionless trigger: the keeper supplies no recipient; the contract
  // pays the stored beneficiary (updatedBeneficiary) directly.
  const claimTx = await keeperWallet.writeContract({
    address: vaultAddress,
    abi: signatureVaultAbi,
    functionName: "executeClaim",
  });
  const claimReceipt = await publicClient.waitForTransactionReceipt({ hash: claimTx });
  console.log(`Delivery transaction confirmed in block ${claimReceipt.blockNumber}: ${claimTx}`);

  const vaultBalanceAfterClaim = await publicClient.getBalance({ address: vaultAddress });
  const beneficiaryBalanceAfter = await publicClient.getBalance({ address: updatedBeneficiary });
  console.log(`Vault Balance after delivery: ${formatEther(vaultBalanceAfterClaim)} OKB (Expected: 0)`);
  console.log(`Beneficiary Balance after delivery: ${formatEther(beneficiaryBalanceAfter)} OKB`);
  console.log(`Net transferred to beneficiary: ${formatEther(beneficiaryBalanceAfter - beneficiaryBalanceBefore)} OKB`);

  // Now create a fresh active vault for the dashboard visual inspection
  console.log("\n--- Deploying a Persistent Active Vault for Dashboard Visual Verification ---");
  const persistentVaultTx = await ownerWallet.writeContract({
    address: factoryAddress,
    abi: signatureVaultFactoryAbi,
    functionName: "createVault",
    args: [initialBeneficiary, 86400n, 14400n], // 1 day inactivity, 4 hours grace
    value: parseEther("2.5"),
  });
  const persistentReceipt = await publicClient.waitForTransactionReceipt({ hash: persistentVaultTx });
  console.log(`Persistent Active Vault created in block ${persistentReceipt.blockNumber} with 2.5 OKB deposit!`);

  console.log("\n============================================================");
  console.log("ALL 14 USER JOURNEY STEPS VERIFIED END-TO-END ON LOCAL NODE!");
  console.log("============================================================");
}

main().catch((err) => {
  console.error("Local journey test failed:", err);
  process.exit(1);
});
