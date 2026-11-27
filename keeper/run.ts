/**
 * SIGNATURE keeper runner — Milestone 7.6D, LOCAL Hardhat node only.
 *
 * Usage (against a locally running `npx hardhat node`):
 *
 *   KEEPER_PRIVATE_KEY=0x<local test account key> \
 *   KEEPER_VAULTS=0x<vault1>,0x<vault2> \
 *   npx hardhat run keeper/run.ts --network localhost
 *
 * Or as a plain polling process:
 *   KEEPER_PRIVATE_KEY=... KEEPER_VAULTS=... node --experimental-strip-types keeper/run.ts
 *
 * Safety: this runner refuses any chain other than the local Hardhat chain
 * (31337). It is a demonstration harness for the local simulator — it is not
 * configured for testnet or mainnet, and the keeper key must be a throwaway
 * local account, never a real wallet.
 */

import { createPublicClient, createWalletClient, http, isAddress, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";
import { Keeper } from "./keeper.js";

const LOCAL_CHAIN_ID = 31337;
const rpcUrl = process.env.KEEPER_RPC_URL ?? "http://127.0.0.1:8545";
const pollMs = Number(process.env.KEEPER_POLL_MS ?? 5_000);
const statePath = process.env.KEEPER_STATE_PATH ?? "keeper/keeper-state.local.json";

async function main() {
  const key = process.env.KEEPER_PRIVATE_KEY;
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error("KEEPER_PRIVATE_KEY must be a 0x-prefixed 32-byte local test key");
  }
  const vaults = (process.env.KEEPER_VAULTS ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
  if (vaults.length === 0 || !vaults.every((v) => isAddress(v))) {
    throw new Error("KEEPER_VAULTS must be a comma-separated list of vault addresses");
  }

  const account = privateKeyToAccount(key as `0x${string}`);
  const publicClient = createPublicClient({ chain: hardhat, transport: http(rpcUrl) });
  const walletClient = createWalletClient({ account, chain: hardhat, transport: http(rpcUrl) });

  const chainId = await publicClient.getChainId();
  if (chainId !== LOCAL_CHAIN_ID) {
    throw new Error(
      `Refusing to run: expected local Hardhat chain ${LOCAL_CHAIN_ID}, got ${chainId}. This runner is local-simulation only.`,
    );
  }

  const keeper = new Keeper({
    publicClient,
    walletClient,
    vaults: vaults as Address[],
    statePath,
    expectedChainId: LOCAL_CHAIN_ID,
  });

  console.log(
    `Keeper ${account.address} watching ${vaults.length} vault(s) on local chain ${chainId}; state at ${statePath}`,
  );

  const once = process.env.KEEPER_ONCE === "1";
  // eslint-disable-next-line no-constant-condition
  while (true) {
    await keeper.tick();
    if (once) break;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

main().catch((err) => {
  console.error("Keeper runner failed:", err);
  process.exit(1);
});
