/**
 * Milestone 7.6F-prep — keeper end-to-end demonstration against the local
 * Hardhat node (chain 31337) and the locally deployed v2 factory.
 *
 * Scenarios:
 *  A. Full lifecycle: Active → Grace → (owner check-in) → Claimable →
 *     keeper delivery of the exact balance to the beneficiary.
 *  B. Keeper offline: manual permissionless fallback by a stranger.
 *  C. Rejecting beneficiary: delivery fails safely, funds remain.
 *
 * Local simulation only. Uses the node's unlocked Hardhat test accounts.
 */

import { createPublicClient, createWalletClient, http, parseEther, formatEther, type Address } from "viem";
import { hardhat } from "viem/chains";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Keeper } from "../keeper/keeper.ts";
import { signatureVaultAbi } from "../frontend/lib/contracts/abis/signatureVaultAbi.ts";
import { signatureVaultFactoryAbi } from "../frontend/lib/contracts/abis/signatureVaultFactoryAbi.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rpcUrl = "http://127.0.0.1:8545";

const owner = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
const beneficiary = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
const stranger = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
const keeperAddr = "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc" as const; // Hardhat #7

const publicClient = createPublicClient({ chain: hardhat, transport: http(rpcUrl) });
const wallet = (account: Address) =>
  createWalletClient({ account, chain: hardhat, transport: http(rpcUrl) });

async function increaseTime(seconds: number) {
  await publicClient.request({
    // @ts-ignore - EVM debug method on the local node
    method: "evm_increaseTime",
    // @ts-ignore
    params: [seconds],
  });
  await publicClient.request({
    // @ts-ignore
    method: "evm_mine",
    // @ts-ignore
    params: [],
  });
}

async function createVault(beneficiaryAddr: Address, value: bigint): Promise<Address> {
  const record = JSON.parse(
    await fs.readFile(path.resolve(__dirname, "..", "deployments", "hardhat-simulated.json"), "utf8"),
  );
  const hash = await wallet(owner).writeContract({
    address: record.factoryAddress,
    abi: signatureVaultFactoryAbi,
    functionName: "createVault",
    args: [beneficiaryAddr, 600n, 300n],
    value,
  });
  await publicClient.waitForTransactionReceipt({ hash });
  const vaults = (await publicClient.readContract({
    address: record.factoryAddress,
    abi: signatureVaultFactoryAbi,
    functionName: "getVaults",
    args: [owner],
  })) as Address[];
  return vaults[vaults.length - 1]!;
}

async function status(vault: Address) {
  return Number(
    await publicClient.readContract({ address: vault, abi: signatureVaultAbi, functionName: "status" }),
  );
}

function makeKeeper(vaults: Address[], statePath: string) {
  return new Keeper({
    publicClient: publicClient as never,
    walletClient: wallet(keeperAddr) as never,
    vaults,
    statePath,
    expectedChainId: 31337,
  });
}

async function main() {
  if ((await publicClient.getChainId()) !== 31337) throw new Error("local chain only");

  console.log("=== Scenario A: full lifecycle with keeper delivery ===");
  const vaultA = await createVault(beneficiary, parseEther("1.0"));
  console.log(`Vault A: ${vaultA}`);
  const keeperA = makeKeeper([vaultA], "/tmp/keeper-demo-a.json");

  await keeperA.tick();
  console.log(`Active: status=${await status(vaultA)}, vault balance=${formatEther(await publicClient.getBalance({ address: vaultA }))} OKB (no delivery)`);

  await increaseTime(601);
  await keeperA.tick();
  console.log(`Grace: status=${await status(vaultA)} (keeper did not deliver)`);

  await wallet(owner).writeContract({ address: vaultA, abi: signatureVaultAbi, functionName: "checkIn" });
  console.log(`Owner checked in during Grace: status=${await status(vaultA)} (Active again)`);

  await increaseTime(500);
  await keeperA.tick();
  console.log(`Past the ORIGINAL grace deadline but Active after check-in: status=${await status(vaultA)}, balance intact=${(await publicClient.getBalance({ address: vaultA })) === parseEther("1.0")}`);

  await increaseTime(401);
  console.log(`Claimable: status=${await status(vaultA)}`);
  const benBefore = await publicClient.getBalance({ address: beneficiary });
  await keeperA.tick();
  const benAfter = await publicClient.getBalance({ address: beneficiary });
  const stA = keeperA.getState(vaultA);
  console.log(`Keeper state: phase=${stA?.phase}, tx=${stA?.txHash}`);
  console.log(`Beneficiary received exactly: ${formatEther(benAfter - benBefore)} OKB; vault balance now ${formatEther(await publicClient.getBalance({ address: vaultA }))} OKB`);

  const logs = await publicClient.getLogs({
    address: vaultA,
    event: {
      type: "event",
      name: "InheritanceDelivered",
      inputs: [
        { type: "address", name: "triggeredBy", indexed: true },
        { type: "address", name: "beneficiary", indexed: true },
        { type: "uint256", name: "amount" },
      ],
    } as never,
    fromBlock: 0n,
  });
  for (const log of logs) {
    console.log(`Event InheritanceDelivered: triggeredBy=${(log as never as { args: { triggeredBy: string } }).args.triggeredBy} beneficiary=${(log as never as { args: { beneficiary: string } }).args.beneficiary} amount=${formatEther((log as never as { args: { amount: bigint } }).args.amount)} OKB (tx ${log.transactionHash})`);
  }

  console.log("\n=== Scenario B: keeper offline — manual permissionless fallback ===");
  const vaultB = await createVault(beneficiary, parseEther("0.7"));
  await increaseTime(901);
  console.log(`Vault B: ${vaultB}, status=${await status(vaultB)} (Claimable, no keeper running)`);
  const bBefore = await publicClient.getBalance({ address: beneficiary });
  const fbHash = await wallet(stranger).writeContract({
    address: vaultB,
    abi: signatureVaultAbi,
    functionName: "executeClaim",
  });
  await publicClient.waitForTransactionReceipt({ hash: fbHash });
  const bAfter = await publicClient.getBalance({ address: beneficiary });
  console.log(`Stranger triggered delivery (tx ${fbHash}); beneficiary received ${formatEther(bAfter - bBefore)} OKB`);

  console.log("\n=== Scenario C: rejecting beneficiary — funds stay safe ===");
  const helper = JSON.parse(
    await fs.readFile(
      path.resolve(__dirname, "..", "artifacts", "contracts", "test", "SignatureVaultTestHelpers.sol", "NonPayableActor.json"),
      "utf8",
    ),
  );
  const actorHash = await wallet(owner).deployContract({ abi: helper.abi, bytecode: helper.bytecode });
  const actorReceipt = await publicClient.waitForTransactionReceipt({ hash: actorHash });
  const actor = actorReceipt.contractAddress!;
  const vaultC = await createVault(actor, parseEther("0.5"));
  await increaseTime(901);
  const keeperC = makeKeeper([vaultC], "/tmp/keeper-demo-c.json");
  await keeperC.tick();
  const stC = keeperC.getState(vaultC);
  console.log(`Vault C: ${vaultC}, status=${await status(vaultC)}, balance=${formatEther(await publicClient.getBalance({ address: vaultC }))} OKB, keeper attempts=${stC?.attempts}, lastError=${(stC?.lastError ?? "").slice(0, 80)}…`);
  console.log("Funds remain in the vault; delivery can be retried (it will keep failing safely while the beneficiary rejects OKB).");

  console.log("\nDEMO COMPLETE");
}

main().catch((err) => {
  console.error("Keeper demo failed:", err);
  process.exit(1);
});
