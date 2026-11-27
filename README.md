# SIGNATURE

Inactivity-based digital inheritance vault built on X Layer with TapeOut ecosystem integration.

SIGNATURE is a contingency vault. The owner checks in to show they are still active. If they miss the configured check-in and the grace period then ends, the deposited assets are delivered automatically to the designated beneficiary: anyone (normally a keeper service) can trigger the delivery, the contract always pays the stored beneficiary, and the beneficiary never has to submit a transaction. Vaults created by the original v1 factory keep the earlier manual claim flow and are labeled "Legacy v1" in the dashboard.

**Fixed-beneficiary risk (v2):** delivery always goes to the exact beneficiary address stored in the vault. The owner can change it only while the vault is Active, and the address must be able to receive OKB. If the stored beneficiary cannot receive funds (for example a contract wallet that rejects native transfers, or a lost key) and the vault has left the Active state, the balance cannot be recovered or redirected — there is no admin rescue.

**Inactivity is not proof of death.** A missed check-in is not evidence that the owner has died, and it is not a legal finding of death.

## What is included

- Hardhat 3, Solidity 0.8.34, OpenZeppelin Contracts 5, and TypeScript
- `contracts/SignatureVault.sol` — the vault (lifecycle, deposit/withdraw, check-in, beneficiary update, permissionless `executeClaim()` delivery) plus `SignatureVaultFactory.sol` (EIP-1167 clone factory)
- `keeper/` — an unprivileged keeper service that watches for Claimable vaults and triggers delivery (local simulation verified; see `keeper/keeper.ts`)
- Solidity and TypeScript tests for the vault, factory, lifecycle, keeper drills, and TapeOut verifier
- A Next.js frontend in `frontend/` with v1/v2 vault labeling and a manual vault-address lookup
- wagmi and viem pointed only at X Layer testnet

## X Layer testnet

Taken from the OKX network page and checked live on 2026-11-11. Both RPC URLs returned chain id `0x7a0`, which is **1952**.

| | |
|---|---|
| Network | X Layer Testnet |
| Chain id | 1952 |
| Gas token | OKB |
| RPC | `https://testrpc.xlayer.tech/terigon` |
| Backup RPC | `https://xlayertestrpc.okx.com/terigon` |
| Explorer | https://www.okx.com/web3/explorer/xlayer-test |
| Source | https://web3.okx.com/xlayer/docs/developer/build-on-xlayer/network-information |

X Layer is an OP Stack chain, so the Hardhat network uses `chainType: "op"`. No private key is configured. `accounts` is an empty list, so this repo cannot send a testnet transaction.

Mainnet (chain id 196) is not configured. Do not add it until a later milestone is explicitly approved.

viem ships a chain named `xLayerTestnet` / `x1Testnet`. Its chain id is also 1952, but the name, RPC host, and explorer still describe the older X1 testnet. This repo does not use that object. The values above follow the current OKX page.

## Setup

You need Node.js 22 or newer.

From the repository root:

```bash
npm install
npx hardhat compile
npx hardhat test
```

Frontend, from `frontend/`:

```bash
npm install
npm run build
```

`npm run build` typechecks the app and produces the production build. `npm run dev` starts Next.js locally so you can open the shell. Wallet connection uses the injected browser wallet (for example the OKX wallet) and only offers X Layer testnet. There is no WalletConnect project id and no secret to paste in.

## Safety rules for this repository

- Do not deploy a contract.
- Do not use mainnet.
- Do not spend OKB or BEM.
- Do not put a private key or seed phrase in the code, in a commit, or in a chat.
- Do not send a TapeOut transaction until that work is approved.
- `.env` files are gitignored. None are required for this milestone.

## Current status

The vault, keeper, and frontend are implemented and verified locally (Hardhat suite and frontend tests green; see `HANDOVER.md` §7 for milestone detail). The automatic-delivery v2 implementation and factory have **not** been deployed to X Layer Testnet yet — that step requires explicit owner authorization. The deployed testnet factory and vault are legacy v1 and remain untouched.
