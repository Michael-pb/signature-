import { network } from "hardhat";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { formatEther, isAddress, getAddress } from "viem";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const MIN_RECOMMENDED_BALANCE_WEI = 100_000_000_000_000n; // 0.0001 OKB (deployment cost is ~0.000043 OKB)

export interface ValidatedNetwork {
  networkName: string;
  chainId: number;
  isTestnet: boolean;
  isLocal: boolean;
}

/**
 * Validates the targeted deployment network and chain ID against strict allowlist rules.
 * Runs prior to any wallet verification or transaction dispatch.
 */
export function validateDeploymentNetwork(
  networkName: string,
  chainId: number | bigint
): ValidatedNetwork {
  const numericChainId = Number(chainId);

  // 1. Explicitly forbid X Layer Mainnet (Chain ID 196) and any production/mainnet network
  if (numericChainId === 196 || networkName.toLowerCase().includes("mainnet")) {
    throw new Error(
      `UNAUTHORIZED_NETWORK: Production network detected (name: "${networkName}", chain ID: ${numericChainId}). Deployments to X Layer Mainnet or any production network are strictly forbidden by vault policy.`
    );
  }

  // 2. Strict allowlist check
  if (networkName === "xlayerTestnet") {
    if (numericChainId !== 1952) {
      throw new Error(
        `CHAIN_ID_MISMATCH: Configured network is "xlayerTestnet" but RPC returned Chain ID ${numericChainId}. Expected 1952. Deployment halted.`
      );
    }
    return {
      networkName,
      chainId: numericChainId,
      isTestnet: true,
      isLocal: false,
    };
  }

  if (networkName === "localhost" || networkName === "default") {
    if (numericChainId !== 31337) {
      throw new Error(
        `CHAIN_ID_MISMATCH: Local simulation network "${networkName}" returned Chain ID ${numericChainId}. Expected 31337 for local Hardhat node. Deployment halted.`
      );
    }
    return {
      networkName,
      chainId: numericChainId,
      isTestnet: false,
      isLocal: true,
    };
  }

  // Any other network name or chain ID
  throw new Error(
    `UNAUTHORIZED_NETWORK: Network "${networkName}" with Chain ID ${numericChainId} is not permitted. Only "xlayerTestnet" (Chain ID 1952) and local simulation (Chain ID 31337) are allowed.`
  );
}

/**
 * Deployment variant and record separation (Milestone 7.6G, Finding 1;
 * v1 testnet closure approved after the final 7.6 review).
 *
 * - v1 testnet -> deployments/xlayer-testnet.json is the ORIGINAL v1
 *   deployment record. It is preserved, never redeployed: new v1 testnet
 *   deployments are NOT supported through this script, and
 *   DEPLOY_VARIANT=v1 on testnet fails closed before any deployment or
 *   record write, regardless of whether that record exists, is valid, or
 *   is empty/corrupted (see assertDeploymentTargetAllowed).
 * - v2 testnet -> deployments/xlayer-testnet-v2.json (separate record)
 * Local simulation always uses deployments/hardhat-simulated.json and is
 * unaffected by the v1 testnet closure.
 *
 * The variant is chosen with DEPLOY_VARIANT=v1|v2. On testnet the variant
 * is REQUIRED (no default) so an operator can never deploy v2 code into
 * the v1 record by omission. FORCE_DEPLOY only ever applies to the record
 * file resolved for the selected variant — in v2 mode it cannot touch the
 * v1 record — and it can never authorize a v1 testnet deployment or an
 * overwrite of the v1 record itself (see isForceOverwriteAllowed).
 */
export type DeployVariant = "v1" | "v2";

export interface DeploymentTarget {
  variant: DeployVariant;
  vaultVersion: 1 | 2;
  recordFilename: string;
  frontendEnvVar: string;
}

export function resolveDeploymentTarget(
  isTestnet: boolean,
  variantEnv: string | undefined
): DeploymentTarget {
  const raw = variantEnv?.trim().toLowerCase();
  let variant: DeployVariant;
  if (raw === undefined || raw === "") {
    if (isTestnet) {
      throw new Error(
        "DEPLOY_VARIANT_REQUIRED: Set DEPLOY_VARIANT=v2 for testnet deployments. " +
          "v2 writes deployments/xlayer-testnet-v2.json. DEPLOY_VARIANT=v1 is refused on testnet: " +
          "the original v1 deployment (deployments/xlayer-testnet.json) is preserved, not redeployed."
      );
    }
    variant = "v1";
  } else if (raw === "v1" || raw === "v2") {
    variant = raw;
  } else {
    throw new Error(
      `DEPLOY_VARIANT_INVALID: DEPLOY_VARIANT must be "v1" or "v2", got "${variantEnv}".`
    );
  }

  if (!isTestnet) {
    return {
      variant,
      vaultVersion: variant === "v2" ? 2 : 1,
      recordFilename: "hardhat-simulated.json",
      frontendEnvVar:
        variant === "v2"
          ? "NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS_V2"
          : "NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS",
    };
  }

  return variant === "v2"
    ? {
        variant,
        vaultVersion: 2,
        recordFilename: "xlayer-testnet-v2.json",
        frontendEnvVar: "NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2",
      }
    : {
        variant,
        vaultVersion: 1,
        recordFilename: "xlayer-testnet.json",
        frontendEnvVar: "NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS",
      };
}

/**
 * Defense-in-depth: a v2 deployment must never resolve its output path to
 * the v1 testnet record, regardless of how the target was constructed.
 */
export function assertRecordPathSafe(target: DeploymentTarget, outputPath: string): void {
  const base = outputPath.split(/[\\/]/).pop();
  if (target.variant === "v2" && base === "xlayer-testnet.json") {
    throw new Error(
      "V2_RECORD_PATH_VIOLATION: A v2 deployment must never write to deployments/xlayer-testnet.json (the v1 record). Aborting."
    );
  }
  if (target.recordFilename !== base) {
    throw new Error(
      `DEPLOYMENT_RECORD_MISMATCH: Resolved record "${base}" does not match the target record "${target.recordFilename}". Aborting.`
    );
  }
}

/**
 * The original v1 testnet record is immutable through this script
 * (approved 7.6G Finding 1 fix): FORCE_DEPLOY is honored for the v2 record
 * and the local simulator record, but it can NEVER authorize overwriting
 * deployments/xlayer-testnet.json. There is no in-script v1 testnet
 * redeploy path at all — see assertDeploymentTargetAllowed.
 */
export function isForceOverwriteAllowed(target: DeploymentTarget): boolean {
  return target.recordFilename !== "xlayer-testnet.json";
}

/**
 * Fail-closed v1 testnet closure: a target that resolves to the original
 * v1 testnet record is refused outright. New v1 testnet deployments are
 * not supported through this script — the existing v1 deployment is
 * preserved, not redeployed. This refusal does not depend on the state of
 * deployments/xlayer-testnet.json: it applies whether that file exists,
 * is valid, is empty, or is corrupted, and FORCE_DEPLOY cannot bypass it.
 * Only the testnet v1 target resolves to "xlayer-testnet.json"; the v2
 * testnet target and every local target are unaffected.
 */
export function assertDeploymentTargetAllowed(target: DeploymentTarget): void {
  if (!isForceOverwriteAllowed(target)) {
    throw new Error(
      "V1_TESTNET_DEPLOYMENT_REFUSED: New v1 deployments on X Layer Testnet are not supported through this script. " +
        `deployments/${target.recordFilename} is the original v1 deployment record and is immutable through this script — ` +
        "FORCE_DEPLOY cannot bypass this protection. OVERWRITE_PREVENTED: the existing v1 deployment is preserved, not redeployed. " +
        "For a new testnet deployment, use DEPLOY_VARIANT=v2 (record: deployments/xlayer-testnet-v2.json)."
    );
  }
}

/**
 * Overwrite decision for an existing deployment record, extracted from
 * main() so it is unit-testable. Returns "proceed" when there is nothing
 * to protect or a forced overwrite is allowed ("proceed-forced"); throws
 * otherwise. A v1 testnet target is refused unconditionally, whatever the
 * record state (missing, valid, empty, or corrupted) — that check runs
 * before the record is even inspected.
 */
export function checkOverwriteGuard(
  target: DeploymentTarget,
  existingRecord: { factoryAddress?: unknown } | null,
  forceDeploy: boolean,
): "proceed" | "proceed-forced" {
  // Fail closed for the v1 testnet target regardless of record state.
  assertDeploymentTargetAllowed(target);

  const factoryAddress = existingRecord?.factoryAddress;
  const hasValidRecord =
    typeof factoryAddress === "string" &&
    isAddress(factoryAddress) &&
    factoryAddress !== ZERO_ADDRESS;
  if (!hasValidRecord) return "proceed";

  if (!forceDeploy) {
    throw new Error(
      `OVERWRITE_PREVENTED: Existing deployment record found at ${target.recordFilename} with Factory: ${factoryAddress}. Deployment halted to prevent accidental overwrite. Set FORCE_DEPLOY=true if re-deployment is explicitly intended.`
    );
  }
  return "proceed-forced";
}

export async function main() {
  console.log("============================================================");
  console.log("SIGNATURE Factory Deployment Script (Hardhat 3 + viem)");
  console.log("============================================================");

  const connection = await network.create();
  const { viem, networkName } = connection;
  const publicClient = await viem.getPublicClient();

  const chainId = await publicClient.getChainId();

  console.log(`Configured Network:  ${networkName}`);
  console.log(`Target Chain ID:     ${chainId}`);

  // 1. Strict Network Guard (runs before deployer check and before any transaction)
  const { isTestnet, isLocal } = validateDeploymentNetwork(networkName, chainId);

  const [deployer] = await viem.getWalletClients();

  if (!deployer) {
    throw new Error(
      "No deployer wallet client available. For X Layer Testnet, set DEPLOYER_PRIVATE_KEY in your environment."
    );
  }

  const deployerAddress = deployer.account.address;
  const initialBalance = await publicClient.getBalance({ address: deployerAddress });

  console.log(`Deployer Address:    ${deployerAddress}`);
  console.log(`Deployer Balance:    ${formatEther(initialBalance)} OKB/ETH (${initialBalance.toString()} wei)`);

  // 2. Balance Sufficiency Check
  if (isTestnet && initialBalance < MIN_RECOMMENDED_BALANCE_WEI) {
    throw new Error(
      `INSUFFICIENT_FUNDS: Deployer balance is ${formatEther(initialBalance)} OKB. Minimum required for deployment is 0.0001 OKB. Please fund ${deployerAddress} from the X Layer Testnet faucet.`
    );
  }

  // 3. Existing Deployment Record Overwrite Safeguard
  const deploymentsDir = path.resolve(__dirname, "..", "deployments");
  await fs.mkdir(deploymentsDir, { recursive: true });

  // Variant-scoped record (7.6G Finding 1): v2 testnet deployments write
  // ONLY deployments/xlayer-testnet-v2.json; the v1 record is never opened
  // for writing in v2 mode, and FORCE_DEPLOY below applies solely to the
  // record resolved here.
  const target = resolveDeploymentTarget(isTestnet, process.env.DEPLOY_VARIANT);
  const targetFilename = target.recordFilename;
  const outputPath = path.join(deploymentsDir, targetFilename);
  assertRecordPathSafe(target, outputPath);
  // Fail closed for v1 on testnet BEFORE the record is read, before any
  // deployment transaction, and before any record write — regardless of
  // whether the v1 record exists or what state it is in.
  assertDeploymentTargetAllowed(target);
  console.log(`Deployment Variant:  v${target.vaultVersion} (record: ${targetFilename})`);

  let existingRecord: any = null;
  try {
    const rawExisting = await fs.readFile(outputPath, "utf8");
    existingRecord = JSON.parse(rawExisting);
  } catch {
    // File does not exist yet; safe to proceed
  }

  // Defense in depth: checkOverwriteGuard also refuses the v1 testnet
  // target unconditionally (any record state, FORCE_DEPLOY or not).
  const overwriteDecision = checkOverwriteGuard(
    target,
    existingRecord,
    process.env.FORCE_DEPLOY === "true",
  );
  if (overwriteDecision === "proceed-forced") {
    console.warn(`[WARNING] FORCE_DEPLOY=true detected. Overwriting previous deployment at ${targetFilename}.`);
  }

  console.log("\nDeploying SignatureVaultFactory (zero constructor arguments)...");

  // 4. Deploy Factory with Zero Constructor Arguments
  const { contract: factory, deploymentTransaction } = await viem.sendDeploymentTransaction("SignatureVaultFactory");
  const factoryAddress = getAddress(factory.address);
  const txHash = deploymentTransaction.hash;

  // 5. Await Deployment Receipt & Block Confirmation
  const receipt = await publicClient.waitForTransactionReceipt({
    hash: txHash,
    confirmations: 1,
  });

  if (receipt.status !== "success") {
    throw new Error(`DEPLOYMENT_FAILED: Factory deployment transaction ${txHash} reverted on-chain.`);
  }

  const currentBlock = receipt.blockNumber;
  const block = await publicClient.getBlock({ blockNumber: currentBlock });
  const implementationAddress = getAddress(await factory.read.implementation());

  console.log(`[PASS] SignatureVaultFactory deployed at:       ${factoryAddress}`);
  console.log(`[PASS] Master SignatureVault implementation at: ${implementationAddress}`);
  console.log(`[PASS] Deployment Transaction Hash:             ${txHash}`);
  console.log(`[PASS] Gas Used:                                ${receipt.gasUsed.toString()}`);
  console.log(`[PASS] Mined in Block:                          ${currentBlock}`);

  // 6. On-Chain Bytecode Verification
  const factoryBytecode = await publicClient.getBytecode({ address: factoryAddress });
  if (!factoryBytecode || factoryBytecode.length <= 2) {
    throw new Error("POST_DEPLOY_CHECK_FAILED: Factory contract has no deployed bytecode on-chain.");
  }

  const implBytecode = await publicClient.getBytecode({ address: implementationAddress });
  if (!implBytecode || implBytecode.length <= 2) {
    throw new Error("POST_DEPLOY_CHECK_FAILED: Master implementation contract has no deployed bytecode on-chain.");
  }
  console.log("[PASS] Deployed runtime bytecode confirmed on-chain for both Factory and Implementation.");

  // 7. Master Implementation Security & Initializer Lock Verification
  const implContract = await viem.getContractAt("SignatureVault", implementationAddress);
  const implOwner = await implContract.read.owner();
  if (implOwner !== ZERO_ADDRESS) {
    throw new Error(`SECURITY_BREACH: Master implementation has non-zero owner: ${implOwner}. Expected address(0).`);
  }

  const minInactivity = await implContract.read.MIN_INACTIVITY_PERIOD();
  if (minInactivity !== 600n) {
    throw new Error(`CONFIG_ERROR: Master implementation MIN_INACTIVITY_PERIOD is ${minInactivity}. Expected 600.`);
  }

  // Verify Initializer Lock: Simulation of initialize() MUST revert with InvalidInitialization
  let initializerLocked = false;
  try {
    await implContract.simulate.initialize([
      deployerAddress,
      "0x0000000000000000000000000000000000000001",
      600n,
      300n,
    ]);
  } catch (initErr: any) {
    // Expected: Reverts with InvalidInitialization()
    initializerLocked = true;
  }

  if (!initializerLocked) {
    throw new Error("SECURITY_BREACH: Master implementation initialize() did NOT revert! Initializer is not locked.");
  }
  console.log("[PASS] Master implementation initializer is permanently locked (simulated initialize reverted).");

  // 8. Factory Registry Getter Check
  const initialVaults = await factory.read.getVaults([deployerAddress]);
  if (!Array.isArray(initialVaults) || initialVaults.length !== 0) {
    throw new Error("STATE_CHECK_FAILED: Fresh factory returned non-empty initial vaults for deployer.");
  }
  console.log("[PASS] Factory getVaults(deployer) returned empty array [].");

  // 9. Write Deployment Metadata (No Secrets)
  const deploymentData = {
    network: isTestnet ? "xlayerTestnet" : "hardhat-simulated",
    vaultVersion: target.vaultVersion,
    deployVariant: target.variant,
    chainId: Number(chainId),
    factoryAddress: factoryAddress,
    implementationAddress: implementationAddress,
    deployerAddress: deployerAddress,
    transactionHash: txHash,
    gasUsed: receipt.gasUsed.toString(),
    blockNumber: Number(currentBlock),
    timestamp: Number(block.timestamp),
    deployedAt: new Date().toISOString(),
    gitCheckpoint: "4848b36aeb8ca323ec4ae245b7e52472fefbc475",
    notes: isTestnet
      ? "Deployed on X Layer Testnet"
      : "Simulated local deployment for verification and testing",
  };

  await fs.writeFile(outputPath, JSON.stringify(deploymentData, null, 2), "utf8");
  console.log(`[PASS] Deployment metadata securely written to: ${path.relative(process.cwd(), outputPath)}`);

  console.log("============================================================");
  console.log("NEXT STEPS FOR FRONTEND INTEGRATION:");
  console.log(`1. In frontend/.env.local, set the v${target.vaultVersion} factory address:`);
  console.log(`   ${target.frontendEnvVar}=${factoryAddress}`);
  console.log("2. View contract on Explorer: https://www.okx.com/web3/explorer/xlayer-test/address/" + factoryAddress);
  console.log("============================================================");

  return deploymentData;
}

const isDirectRun = process.argv.some((arg) => /deploy-factory(\.ts|\.js)?$/i.test(arg));
if (isDirectRun) {
  main().catch((error) => {
    console.error("Deployment failed:", error);
    process.exitCode = 1;
  });
}
