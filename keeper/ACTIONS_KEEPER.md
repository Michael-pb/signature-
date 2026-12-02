# SIGNATURE testnet keeper — GitHub Actions operator guide

One-shot keeper runs on X Layer Testnet (chain 1952) only, via GitHub
Actions in this repository. Each run does one cycle — discovery,
monitor, deliver any Claimable V2 vault — then exits. No VPS, no
laptop needed while it runs.

Design (final, 2026-12-02): the workflow lives in this repo on `main`
(`.github/workflows/keeper-testnet.yml`), is **dispatch-only**, and
checks out the reviewed keeper commit by SHA. The keeper key is a
**repository secret** (`KEEPER_PRIVATE_KEY`) belonging to a **fresh,
disposable Actions-only testnet wallet** — never the Codespaces
keeper (`0x7c7e…d073`), whose key is not in GitHub. The expected
address is a **repository variable** (`KEEPER_ADDRESS`) that the
guard step checks on every run. GitHub Free offers no environment
secrets or protection rules for private repos, so isolation is by
disposable key + pinned code + the contract's own limits (below).

## Guarantees (in code, not just in this doc)

- **Chain 1952 only.** `keeper/testnet.ts` (`assertChainAllowed`)
  allows 1952 and refuses 196 (mainnet) and every other chain with an
  explicit error. The workflow hardcodes the testnet RPC endpoint —
  there is no dispatch input, so no run can be pointed elsewhere.
- **Automatic discovery.** Every run scans `VaultCreated` events from
  the V2 factory (floor block 47,317,880). Newly created V2 vaults
  are found with no manual address updates.
- **Beneficiary is always the stored one.** `executeClaim()` is
  permissionless and pays only the vault's stored beneficiary; the
  caller can never redirect funds. A second delivery to the same
  vault reverts (`EmptyVault`). **This is what bounds the keeper
  key's blast radius: a leaked key can only drain its own small
  testnet gas float and trigger deliveries that pay beneficiaries —
  it cannot steal or redirect vault funds.**
- **Duplicate safety does not depend on state.** The
  `signature-keeper-testnet` concurrency group allows one running job
  (never cancelled mid-run) plus at most one pending run — a newer
  trigger **replaces** an earlier pending run, so dispatches do not
  all queue; safe here because every run performs a full cycle from
  restored state. Each cycle also re-reads on-chain status and
  simulates before submitting.
- **The key is never logged.** The keeper parses it from env at
  startup and never prints it. GitHub masks secret values in logs.
  The guard step prints only the derived keeper address.
- **State round-trips.** Registry + keeper state are cached under a
  unique per-run key with a restore prefix (cache entries are
  immutable — a fixed key would freeze state at run 1), and every
  run also uploads a state snapshot artifact (30-day retention) for
  manual reseeding. Discovery checkpoints its watermark to the
  registry file every 250 chunks during a scan and scans at most
  `KEEPER_DISCOVERY_BUDGET_BLOCKS` (default 250,000) per run: a cold
  scan from the factory floor (~434k blocks) completes across two
  dispatches — each exits 0 inside the job timeout with its progress
  cached — and later runs are incremental. An incomplete scan logs
  itself as incomplete; it never claims the registry is current.

## Setup status

- Keeper code + tests: committed on
  `feature/signature-frontend-5a-rebuild` (suite: 134 passing),
  commit `c7c96df37163f8a9021ffdacf159c1efe072def0`.
- Workflow: prepared and validated, checkout pinned to that keeper
  commit — but **not yet on `main`**. Landing it needs one manual
  step by Olamide (GitHub web/app, ~2 minutes): the Muse GitHub App
  cannot write workflow files (GitHub reserves `.github/workflows/`
  changes for integrations holding the workflows permission, which
  the App does not have — its push was refused with 403). Steps:
  repo → `main` branch → Add file → Create new file → name it
  `.github/workflows/keeper-testnet.yml` → paste the exact content
  supplied by mido → commit to `main`. Updating the keeper later =
  a new reviewed commit + a one-line pin change on `main`.
- **Remaining setup is Olamide's, from his phone (GitHub app/web):**
  1. Create a fresh testnet wallet (any wallet app), fund it with a
     small amount of testnet OKB.
  2. Repo Settings → Secrets and variables → Actions → **New
     repository secret**: name `KEEPER_PRIVATE_KEY`, value = the new
     wallet's private key.
  3. Same screen, **Variables** tab → **New repository variable**:
     name `KEEPER_ADDRESS`, value = the new wallet's address.
  Until both are set, every run fails closed at the guard step —
  by design.

## Manual trigger

Actions tab → "SIGNATURE testnet keeper (one-shot)" → **Run
workflow** (from `main`). There are no inputs: the RPC endpoint is
hardcoded to X Layer Testnet in the workflow.

## Pause

Actions tab → the workflow → ⋯ → **Disable workflow**. The workflow
is dispatch-only, so disabling stops everything.

## Reading results

Run logs + the step summary on each run. Failures surface as a failed
(red) run. No notification service is configured (out of scope).

## Cadence and minutes (private repo, Free plan: 2,000 min/month)

- Source build: ~2–3 min/run → two-hourly standing fits if a schedule
  is ever approved; hourly is borderline. 15-minute cadence does not
  fit, and GitHub can delay or occasionally drop scheduled runs.
- **Demo moments use manual dispatch**, not a schedule: the demo
  timeline is 600 s + 300 s = 900 s. Stage the vault ~15 minutes
  ahead and dispatch once it turns Claimable; delivery lands in
  ~1–2 minutes. The manual step is the operator's, never the
  beneficiary's.
- The workflow ships with **no schedule trigger**. Adding one later
  is a separate commit + approval.

## Keeper key rotation

1. Create a new wallet; fund it with a small testnet float.
2. Update the `KEEPER_PRIVATE_KEY` repository secret.
3. Update the `KEEPER_ADDRESS` repository variable.
4. Abandon the old wallet; its remaining testnet dust is written off.

No code or workflow change is needed. (The bundled variant's guard,
`keeper/guard-keeper-address.mjs`, reads the same `KEEPER_ADDRESS`
environment value.)

## Test plan (each stage separately approved)

- **Stage 1 — no-op proof (dispatch):** first take a fresh same-day
  preflight — a read-only `VaultCreated` scan of the V2 factory plus
  a status/balance read per vault found — and record the expected
  vault set. Expect: discovery finds exactly the preflighted set, no
  submission for any already-delivered/empty vault, exit 0, keeper
  address + chain 1952 in logs, state snapshotted. A second dispatch
  must restore from cache and finish fast (proves the round-trip).
- **Stage 2 — negative proof (by test suite):** the dispatch-level
  mainnet-RPC test was dropped when the RPC input was removed
  (2026-12-02). Chain refusal is covered by the committed suite
  (`test/KeeperTestnet.ts` asserts 196 and every non-1952 chain are
  refused) and the in-code guard itself.
- **Stage 3 — live delivery (dispatch):** the team creates a fresh
  demo vault (600 s / 300 s, 0.01 OKB, beneficiary `0xb754…0323`) —
  creation and funding are team-side and separately approved. After
  it turns Claimable (~15 min), dispatch. Expect one `executeClaim`;
  verify on-chain (beneficiary +0.01 OKB, vault → 0, keeper nonce +1)
  and that state records `delivered`.
- **Stage 4 — schedule soak (optional, separate approval):** add the
  schedule trigger; 48-hour soak with one vault nobody dispatches
  for; track minutes against the 2,000 budget.

## Residual risks, stated plainly

- Repository secrets are reachable by any workflow in this repo, and
  GitHub Free/private has no branch protection or approval gate.
  The compensating controls are the disposable key (gas float only),
  the pinned checkout (the keeper job executes only the reviewed
  commit), and the contract (funds can only ever go to stored
  beneficiaries). Anyone who gains write access to this repo must be
  treated as able to reach the secret — which is why the wallet is
  disposable and testnet-only.
- The guard's success path with the real key is first exercised by
  the Stage 1 dispatch (the key is never available to tests).
