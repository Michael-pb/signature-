# SIGNATURE V2 — X Layer Testnet Deployment Runbook

Deployment of the automatic-delivery (v2) `SignatureVaultFactory` to X Layer
Testnet via `scripts/deploy-factory.ts`. Follow this runbook exactly.
Deployment requires explicit authorization from the project owner; this
runbook is not that authorization.

## Fixed parameters

| Item | Value |
| --- | --- |
| Network | X Layer Testnet (`xlayerTestnet`) |
| Chain ID | 1952 |
| RPC (configured in `hardhat.config.ts`) | `https://testrpc.xlayer.tech/terigon` |
| Compilation profile | Hardhat **default** build profile — solc 0.8.34, optimizer **disabled**, evmVersion osaka. This is the profile the reviewed tests ran against. The production profile (optimizer, 200 runs) must NOT be used; the deploy script rejects artifacts built with it. |
| Artifact sources | `artifacts/build-info/*.json` + `*.output.json` (the script selects the one build-info entry containing both `SignatureVaultFactory` and `SignatureVault` under the expected profile, and fails on ambiguity) |
| Deployment record (output) | `deployments/xlayer-testnet-v2.json` — the ONLY file the v2 deployment writes |
| Protected record | `deployments/xlayer-testnet.json` (original v1 deployment). Expected MD5 before and after: `3c4e56f6d35fb5f389ed9726899c2058`. The script can never write it: `DEPLOY_VARIANT=v1` on testnet is refused outright. |

## Required environment variables

| Variable | Required value | Notes |
| --- | --- | --- |
| `DEPLOY_VARIANT` | `v2` | Required on testnet; there is no default. `v1` is refused. |
| `DEPLOYER_PRIVATE_KEY` | The deployer wallet's key, `0x`-prefixed, 66 characters | Environment only — never commit it, never paste it into chat or an issue. `XLAYER_TESTNET_PRIVATE_KEY` is accepted as a fallback name. A malformed key is ignored and the script fails cleanly with "No deployer wallet client available". |
| `FORCE_DEPLOY` | **Unset** for a first v2 deployment | Only relevant if a v2 record already exists. Never set it to "fix" a failed run before completing the interrupted-run procedure below. |

## Required deployer balance

The script refuses to proceed below **0.0001 OKB** (its built-in gate;
estimated deployment cost ≈ 0.000043 OKB). Before running, confirm the
deployer wallet holds testnet OKB comfortably above that gate (check on the
X Layer Testnet explorer). The deployer has no privileged role after
deployment — the factory is permissionless and admin-free — but its address
is recorded in the deployment record.

## Preconditions (all must hold)

1. The exact commit to deploy is committed and pushed; `git status` is
   clean. The script resolves `git rev-parse HEAD` and **refuses a dirty
   tree on testnet**, re-checks HEAD and cleanliness immediately before
   the deployment transaction, and stamps that HEAD into the record as
   `gitCheckpoint`. If HEAD cannot be determined, deployment is refused.
2. The test suite passes on this commit (`npx hardhat test`).
3. `deployments/xlayer-testnet-v2.json` does not exist yet (first
   deployment), or the interrupted-run procedure below has been completed
   for the previous attempt.
4. V1 record MD5 verified: `md5sum deployments/xlayer-testnet.json` →
   `3c4e56f6d35fb5f389ed9726899c2058`.

## Deployment command

From the repository root, on the clean checkout of the commit being
deployed:

```bash
npx hardhat compile --build-profile default --force
DEPLOY_VARIANT=v2 DEPLOYER_PRIVATE_KEY=0x… \
  npx hardhat run --build-profile default --network xlayerTestnet scripts/deploy-factory.ts
```

The fresh `--force` compile guarantees the artifacts on disk come from the
default profile alone, so the script's build-info selection is unambiguous.

## What the script verifies before and after deploying

Before the deployment transaction: network/chain allowlist (1952 only;
mainnet 196 refused), git checkpoint (clean tree, HEAD resolved),
deployer present and funded above the gate, deployment variant and record
path safety (v2 → `xlayer-testnet-v2.json` only; v1 testnet refused),
build-profile/artifact selection (strict: solc 0.8.34, optimizer disabled,
EVM version verifiably `osaka` — missing metadata fails), source-to-artifact
provenance (every source embedded in the selected build-info is compared
byte-for-byte against disk: project sources tie to the git checkpoint,
dependency sources to the installed, lockfile-pinned files), immutable
layout (factory slots at byte offsets 226 and 820, 32 bytes each;
implementation none), and a second git checkpoint check immediately
before the transaction.

After the transaction (any failure aborts with an error):

- Deployment receipt succeeded (1 confirmation).
- **Exact bytecode equality**: on-chain runtime bytecode equals the
  selected build's artifact bytecode for both factory and implementation.
  The factory's two immutable slots are verified to contain the
  implementation address and masked out; every other byte must match.
- Master implementation `owner()` is the zero address and
  `MIN_INACTIVITY_PERIOD` reads 600.
- **Initializer lock**: a simulated `initialize()` on the master
  implementation must revert with a decoded `InvalidInitialization`
  error from that exact call on that exact implementation address
  (viem `ContractFunctionRevertedError` for `initialize`, raw selector
  `0xf92ee8a9` when available). Any other outcome — success, an unrelated
  error, or an inconclusive RPC/transport error — fails the deployment
  verification. Retry only when the RPC is healthy.
- Fresh factory `getVaults(deployer)` returns an empty array.
- The deployment record is written to `deployments/xlayer-testnet-v2.json`
  including factory/implementation addresses, transaction hash, gas used,
  block number, `gitCheckpoint` (the deployed HEAD), `buildProfile`
  (`default`), and the compiler settings.

## Independent post-deployment checks (do not skip)

Do these separately from the script's own PASS output, ideally using the
explorer (https://www.okx.com/web3/explorer/xlayer-test) as a second
source rather than trusting the deployment RPC alone:

1. `md5sum deployments/xlayer-testnet.json` still returns
   `3c4e56f6d35fb5f389ed9726899c2058` — the v1 record is untouched.
2. `deployments/xlayer-testnet-v2.json` exists; its `gitCheckpoint` equals
   the commit you intended to deploy; its `buildProfile` is `default`.
3. On the explorer, the factory address from the record exists, its
   transaction matches the record's `transactionHash`, and calling
   `implementation()` on the factory returns the record's
   `implementationAddress`.
4. The implementation address holds runtime bytecode and cannot be
   initialized (it is the locked master copy; all vaults are clones).
5. Record the outcome (addresses, tx hash, block) in the project
   handover notes.

## Interrupted-run recovery procedure

If the deployment run fails, is interrupted, or its outcome is unclear,
**do not simply re-run it**. A deployment transaction may have succeeded
even if the script died before writing the record; re-running would then
deploy a second, duplicate factory (the missing v2 record would let it
proceed).

1. Check whether `deployments/xlayer-testnet-v2.json` was written. If it
   exists and its transaction hash is confirmed on the explorer, the
   deployment succeeded — go to the independent checks above; do not
   re-run.
2. If no record exists, search the deployer address on the X Layer
   Testnet explorer for a successful `SignatureVaultFactory` deployment
   transaction after the run started.
   - Found: recover the factory address from that transaction, read
     `implementation()` from it, and reconstruct the record manually from
     the explorer data (mark it as manually recovered). Do not re-run.
   - Not found (no deployment transaction from the deployer): the
     deployment did not happen on-chain. It is safe to run the deployment
     command again, after fixing whatever caused the failure.
3. Only if a v2 record exists, is fully understood, and a replacement
   deployment is a deliberate decision, may `FORCE_DEPLOY=true` be used —
   that overwrites the v2 record only; it can never touch the v1 record.

## After deployment (separate, separately authorized steps)

- Set `NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2` to the new factory address
  wherever the frontend is hosted, and rebuild/redeploy the frontend.
- Create the demo vault (600 s inactivity / 300 s grace) through the
  frontend with the chosen owner and beneficiary.
- Do NOT run the keeper unattended against a real network; production
  keeper fee accounting (Finding 6) is a separate, later milestone.
