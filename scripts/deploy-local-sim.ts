/**
 * LOCAL-ONLY deployment for Milestone 7.6F-prep integration.
 *
 * Deploys the v2 SignatureVault implementation + factory to a local Hardhat
 * node (chain 31337) and writes deployments/hardhat-simulated.json — a
 * local-only record, separate from the public deployment records
 * (deployments/xlayer-*.json), which this script never touches.
 *
 * Refuses to run against any chain other than 31337.
 */

import { createPublicClient, createWalletClient, http } from "viem";
import { hardhat } from "viem/chains";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rpcUrl = "http://127.0.0.1:8545";
const deployer = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const; // Hardhat account #0

async function artifact(name: string, sub: string) {
  const p = path.resolve(__dirname, "..", "artifacts", "contracts", sub, `${name}.json`);
  return JSON.parse(await fs.readFile(p, "utf8"));
}

async function main() {
  const publicClient = createPublicClient({ chain: hardhat, transport: http(rpcUrl) });
  const walletClient = createWalletClient({ account: deployer, chain: hardhat, transport: http(rpcUrl) });

  const chainId = await publicClient.getChainId();
  if (chainId !== 31337) {
    throw new Error(`Refusing to deploy: expected local chain 31337, got ${chainId}`);
  }

  // The factory deploys its own implementation in its constructor
  // (implementation = address(new SignatureVault())), so a single factory
  // deployment creates both.
  const factory = await artifact("SignatureVaultFactory", "SignatureVaultFactory.sol");
  const factoryHash = await walletClient.deployContract({
    abi: factory.abi,
    bytecode: factory.bytecode,
  });
  const factoryReceipt = await publicClient.waitForTransactionReceipt({ hash: factoryHash });
  const factoryAddress = factoryReceipt.contractAddress!;
  const implementationAddress = (await publicClient.readContract({
    address: factoryAddress,
    abi: factory.abi,
    functionName: "implementation",
  })) as `0x${string}`;
  console.log(`Factory deployed: ${factoryAddress} (tx ${factoryHash})`);
  console.log(`Implementation (created by factory): ${implementationAddress}`);

  const record = {
    note: "LOCAL Hardhat simulator only (Milestone 7.6F-prep). Not a public deployment record.",
    network: "hardhat-local",
    chainId: 31337,
    implementationAddress,
    factoryAddress,
    factoryTx: factoryHash,
  };
  const outPath = path.resolve(__dirname, "..", "deployments", "hardhat-simulated.json");
  await fs.writeFile(outPath, JSON.stringify(record, null, 2) + "\n");
  console.log(`Local deployment record written: ${outPath}`);
}

main().catch((err) => {
  console.error("Local deployment failed:", err);
  process.exit(1);
});
