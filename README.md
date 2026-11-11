# SIGNATURE

Inactivity-based digital inheritance vault built on X Layer with TapeOut ecosystem integration.

SIGNATURE is a contingency vault. The owner checks in to show they are still active. If they miss the configured check-in and the grace period then ends, the designated beneficiary can claim the deposited assets.

**Inactivity is not proof of death.** A missed check-in is not evidence that the owner has died, and it is not a legal finding of death.

This branch (`setup/toolchain`) is the development setup only. It does not contain the vault, it does not deploy anything, and it does not call TapeOut.

## What is included

- Hardhat 3, Solidity 0.8.34, OpenZeppelin Contracts 5, and TypeScript
- `contracts/ToolchainProbe.sol` — a throwaway contract that stores a string. It is not the vault and it holds no funds
- Solidity and TypeScript tests for that probe
- A Next.js frontend shell in `frontend/`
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

## What is not here yet

The vault itself: creating a vault, naming a beneficiary, depositing OKB, check-in, grace period, recovery, and claim. Those wait for the next approved milestone.
