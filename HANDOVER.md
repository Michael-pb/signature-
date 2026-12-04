# SIGNATURE Project Handover Document

---

## Status Update — 2026-12-04 (supersedes stale statements in §7, §9 and §11)

Sections 7, 9 and 11 were written before the events below and are
superseded wherever they conflict with this update.

- **7.6C–7.6F are complete and committed** on
  `feature/signature-frontend-5a-rebuild` (contract, keeper, frontend).
- **V2 is deployed** on X Layer Testnet (2026-11-27): factory
  `0x9C8BEF449b5a3963D7B823f17f96698BE9DCc466`, implementation
  `0x9AF72C6e5aA5f8c0912d795711734a911074A3D2`; record in
  `deployments/xlayer-testnet-v2.json`. The v1 factory and vault are
  untouched, and the v1 record is preserved byte-for-byte.
- **Keeper (Milestones 9.1–9.2.1) is complete.** Milestone 9.2 executed
  a real testnet delivery of 0.01 OKB to the beneficiary
  (tx `0xd8ea83ca12c528e5a827d29b368a85083e37fda3cfb4571655b0a2cd41e44662`,
  verified on-chain).
- **The GitHub Actions one-shot keeper is live** on `main`
  (dispatch-only, pinned checkout, disposable keeper wallet, guard
  step). The cache checkpoint round-trip is proven live (Runs #4/#5):
  state saves and restores across runs and discovery resumes from its
  watermark. At 2026-12-04 the watermark is block 47,817,779 with
  ~134,887 blocks left to the head — one more bounded cycle completes
  historical discovery. Full test suite: **142 passing** at commit
  `126dca5791c29c740d45e822b68a69c32a6713ac`.
- **§8 open item resolved:** the deployed V2 vault's stored beneficiary
  was read on-chain on 2026-12-04 — it is
  `0xb754d46A605acBeB963A972CfE74662D9AED0323`, as intended. The vault
  is Claimable with a 0 balance (its funds were delivered in 9.2).
- **Remaining before the 7 Dec 2026 deadline:** one dispatch to finish
  discovery; a fresh-vault end-to-end delivery proof through the
  Actions keeper; an optional keeper schedule (separate approval).
  TapeOut remains advisory only — the verifier code and tests are
  complete, and circuit publication has **not** been performed (it
  requires separate authorization and a small BEM/OKB spend).

---

## 1. Project Overview
- **What SIGNATURE does:** SIGNATURE is an inactivity‑triggered contingency vault. The vault’s owner must periodically _check‑in_. If the owner misses the required check‑in and the subsequent grace period, the vault balance is delivered to the designated **beneficiary** automatically (v2: anyone may trigger `executeClaim()`; the contract always pays the stored beneficiary — see §4). Legacy v1 vaults keep the original beneficiary-claim flow. The contract never reverts funds back to the owner automatically.
- **Target users / core problem:** Developers and researchers who need a programmable safety net for native OKB, ensuring assets can be recovered by a trusted beneficiary when the owner becomes inactive.
- **Key roles:**
  - **Owner:** `0xABa0713B64b288fF167dc10aadb242A25214efAb`
  - **Beneficiary (intended recipient of a claim):** `0xb754d46A605acBeB963A972CfE74662D9AED0323` *(this is the intended beneficiary address; the deployed vault's live beneficiary value remains unverified because RPC reads failed — see Section 8)*
- **Core mechanisms:** Owner‑only `deposit`, `withdraw`, and `checkIn`; permissionless `executeClaim()` delivery to the stored beneficiary when the vault status becomes **Claimable** (v2; legacy v1: beneficiary‑only `claim`).

---

## 2. Architecture & Core Contracts
| Contract | Repository Path | Primary Role |
|---|---|---|
| `SignatureVault` | `contracts/SignatureVault.sol` | Implements vault lifecycle, deposit/withdraw, check‑in, beneficiary update, and automatic-delivery logic (v2 `executeClaim()`). |
| `SignatureVaultFactory` | `contracts/SignatureVaultFactory.sol` | Minimal‑proxy (EIP‑1167) factory that clones the implementation and calls `initialize` in the same transaction. |
| `TapeoutVerifier` (TypeScript) | `tapeout/verifier.ts` | Provides on‑chain‑compatible verification helpers for the TapeOut circuit (status mapping, netlist integrity checks). |

**Important constants from `SignatureVault.sol`**
- `MIN_INACTIVITY_PERIOD = 600` s (10 min)
- `MIN_GRACE_PERIOD = 300` s (5 min)
- `MAX_PERIOD = 315_360_000` s (10 years)
- `owner`, `beneficiary`, `factory`, `lastCheckIn`, `createdAt` state variables.

---

## 3. Deployment Details
- **Testnet (X Layer Testnet) – Chain ID 1952**
  - Factory address: `0x848711E2741A3bdBaCd03b8E5b759eD82494b404`
  - Implementation address: `0xe7b367D69991d11E8ab0feA7C7C2927C046D123E`
  - First vault (used for milestones): `0xF8c9E1d518CaCeE37473B4A334594E565bF29E9b`
  - Owner (deployer) address recorded in deployment JSON: `0xaba0713b64b288ff167dc10aadb242a25214efab`
- **Mainnet (X Layer Mainnet) – Chain ID 196 – TapeOut ecosystem**
  - **TapeOut Factory:** `0x1f09DAeFA827f02CBb40967cc91b259763760761`
  - **Lingxi Processor #419:** `0xf70d324da8c1c4cb0de3ff147e53e7e9db543c4e`
  - **Transistor Proxy:** `0x92dfda52386386be40efd7becb545139372c713`
  - **Circuit #24** (128 in / 2 out, 2 257 gates, 15 799 byte netlist) – referenced in `tapeout/verifier.ts`.
- The vault contracts reside on **Testnet**, while the TapeOut verification contracts and processor live on **Mainnet**; they are separate systems that communicate only via off‑chain proof data.

---

## 4. Vault Lifecycle & State Machine (directly from `SignatureVault.sol`)
| Status | Condition (block.timestamp) | Who can act |
|---|---|---|
| **Active** | `≤ checkInDeadline()` | Owner may `deposit`, `withdraw`, `checkIn`, `setBeneficiary`. |
| **Grace** | `> checkInDeadline()` **and** `≤ graceDeadline()` | Owner may still `deposit`, `withdraw`, `checkIn`. |
| **Claimable** | `> graceDeadline()` | **Anyone** may call `executeClaim()`; the contract transfers the full balance to the stored beneficiary (v2). Legacy v1 vaults: the beneficiary may call `claim(recipient)`. |

- `checkInDeadline() = lastCheckIn + inactivityPeriod`
- `graceDeadline() = checkInDeadline() + gracePeriod`
- **v2 delivery (Milestone 7.6):** `executeClaim()` takes no arguments and has no caller restriction beyond `status() == Claimable` and a non-zero balance. The recipient is always the stored `beneficiary`; the caller only pays gas and can never redirect funds. A keeper service triggers delivery automatically; manual triggering by anyone is the fallback. The beneficiary submits no transaction. **Fixed-beneficiary trade-off (accepted at 7.6G):** because the recipient is fixed, a stored beneficiary that cannot receive OKB leaves the balance undeliverable once the vault is past Active — the owner can only change the beneficiary while Active, and there is no rescue path. The frontend discloses this at vault creation.
- **Legacy v1:** the deployed testnet vault/factory predate 7.6 and keep the original rule — claim authorized only for `msg.sender == beneficiary`, to a recipient the beneficiary chose.
- The contract **does not** return funds to the owner automatically; owner recovery is by explicit owner transaction (deposit/withdraw/check-in) before the grace deadline.

---

## 5. Frontend Overview (accurate repository paths)
- Built with **Next.js** (React) and **wagmi** for wallet integration.
- Core hook for vault interaction: `frontend/lib/hooks/use-vault-contract.ts` (handles `deposit()`, `withdraw()`, `checkIn()`, `setBeneficiary()`, `executeClaim()` for v2 vaults, and `claimLegacy()` for v1 vaults via `signatureVaultLegacyAbi.ts`). The dashboard labels v1 vaults "Legacy v1 (Manual Claim)" and v2 vaults "Automatic Delivery v2", and includes a manual vault-address lookup as a beneficiary fallback.
- Additional hooks:
  - `use-is-mounted.ts`
  - `use-scroll-reveal.ts`
  - `use-tapeout-verifier.ts` (wraps the TypeScript verifier utilities).
- The application reads environment variables from `.env` or `.env.local` at runtime. `.env.example` is a placeholder template only and is not loaded by Next.js as a runtime environment file. The actual `.env` and `.env.local` are ignored via `.gitignore`.
- The frontend points to the testnet RPC defined in `frontend/lib/xlayer-testnet.ts`.

---

## 6. TapeOut Integration Details
- **Circuit #24** is the canonical netlist referenced by the verifier (see `EXPECTED_NETLIST_BYTE_LENGTH`, `EXPECTED_GATE_COUNT`).
- **Processor Factory** (`0x1f09DAeFA827f02CBb40967cc91b259763760761`) creates on‑chain processors; the specific processor used for this project is **#419** (`0xf70d324da8c1c4cb0de3ff147e53e7e9db543c4e`).
- **Transistor Proxy** (`0x92dfda52386386be40efd7becb545139372c713`) forwards calls to the processor implementation.
- The **verifier** is a **TypeScript** module (`tapeout/verifier.ts`) that maps the Solidity `SignatureVault.Status` enum to the 2‑bit TapeOut status byte and checks netlist integrity; it is *not* a deployed Solidity verifier contract.
- Separation of concerns:
  - Vault custody (deposits, withdrawals) lives on **X Layer Testnet**.
  - TapeOut circuit publication and verification run on **X Layer Mainnet** (chain ID 196).
  - Interaction between the two is off‑chain: the frontend sends the circuit output to the verifier, which then checks that the Solidity status matches the expected TapeOut status.

---

## 7. Completed Milestones (5 through 7.5.6)
| Milestone | Highlights |
|---|---|
| **5.0‑5.9** | Project scaffolding, initial Hardhat configuration, basic UI components. |
| **6.4‑6.9** | Operator revocation, recovery path fixes, circuit #24 forensic investigation, netlist integrity checks. |
| **7.0‑7.0.4** | Final deployment readiness audit, network guard remediation, safety review. |
| **7.1** | Pre‑flight wallet verification (owner address ownership check). |
| **7.3** | Testnet frontend integration (hooks, wallet connection). |
| **7.4.1** | First vault creation verification (factory clone, `initialize`). |
| **7.5.0** | First check‑in verification (status transition). |
| **7.5.1** | Deposit & withdrawal preparation (ABI encoding, gas estimate). |
| **7.5.2** | Deposit transaction verification (`0xeb9d8b24…`, 0.001 OKB). |
| **7.5.3A** | Withdrawal pre‑flight simulation (owner‑only, deadline checks). |
| **7.5.3C** | Withdrawal transaction verification (`0x01bfcb21…`, vault emptied). |
| **7.5.4B** | GitHub backup safety check (git status, secret scan). |
| **7.5.6** | Authorized backup commit & push (43 files, commit `e7dac1f91de58cc994b78504ed0c9a6f35f74319`). |
| **7.5.7** | Handover documentation — completed; this document was committed as `bf74d7993f9c186407440c0393967ad78a3a7ed4` ("docs: add SIGNATURE project handover"). |
| **7.6A** | Read-only audit of beneficiary claim conditions & access controls — completed. Contract claim logic passed; fixes identified (beneficiary vault-discovery gap, `setBeneficiary()` self-address check, stale handover text). |
| **7.6B** | Automatic inheritance delivery design approved: permissionless no-argument delivery to the stored beneficiary; keeper as unprivileged trigger; notifications skipped for MVP. |
| **7.6C** | Contract implemented in an isolated working copy: `executeClaim()` + `InheritanceDelivered`, `claim(recipient)` removed, `setBeneficiary()` self-address fix. Suite: 75 passing. **Not committed or deployed.** |
| **7.6D** | Keeper service (`keeper/keeper.ts`) with simulate-first submission, persistent state, restart reconciliation, backoff, insufficient-gas alerts; 8 failure drills. Suite: 83 passing. |
| **7.6E** | Frontend updated: v2 ABI, any-wallet delivery trigger with fixed-beneficiary display, v1/v2 labeling, manual vault lookup, automatic-delivery copy. Frontend typecheck clean, production build passes, 54 frontend tests passing. |
| **7.6F-prep** | Local integration & reconciliation of 7.6C–7.6E against `bf74d79`; local-only deployment and end-to-end keeper demonstration. Public testnet deployment of the v2 factory remains **unauthorized and unstarted**. |

---

## 8. Known Issues & Open Risks
- **OKX wallet warning:** The deposit call uses `deposit()` with calldata `0xd0e30db0`. Some wallets classify it as a “suspicious receiving address” because the call is a native transfer to a contract with calldata; the exact heuristic is not yet confirmed.
- **Two‑network architecture:** Testnet vault vs. Mainnet TapeOut components must be kept in sync manually; an out‑of‑date circuit hash could cause verification failures.
- **No professional security audit:** The contract has been tested locally (Hardhat) and passed internal checks, but no third‑party audit has been performed.
- **Beneficiary handling:** The initial beneficiary is supplied to `SignatureVaultFactory.createVault()` and stored by `initialize()`. `setBeneficiary()` is optional. The deployed vault's current beneficiary remains unverified because RPC reads failed. The intended beneficiary address is not hard‑coded in Solidity.

---

## 9. Roadmap & Next Steps
- **7.6A–7.6E – Complete** (see §7): audit, automatic-delivery design, contract, keeper, and frontend — all in an isolated working copy, none committed or deployed.
- **7.6F-prep – Local integration (current):** reconcile the 7.6 changes with `bf74d79`, local-only deployment, end-to-end keeper demonstration.
- **Next decision (owner authorization required):** commit/push of the 7.6 changes and deployment of the new v2 implementation + factory to X Layer Testnet. The existing v1 testnet factory and vault remain untouched either way.
- **7.7 – Security review** (static analysis with Slither/MythX, followed by a third‑party audit).
- **7.9 – End‑to‑end testing** (CI pipeline that runs a full lifecycle on a local Hardhat node).
- **Hackathon deadline:** **December 7, 2026 23:59 UTC** – all milestones must be completed and demo‑ready by then.
- **Do not** plan a mainnet vault deployment at this stage; the current scope stays on testnet until audit passes.

---

## 10. Development Setup (based on repository structure)
```bash
# Clone (already present) – path: C:\Users\olamide\.gemini\antigravity\scratch\signature

# Install root dependencies (Hardhat, TypeScript, etc.)
npm ci

# Install frontend dependencies
cd frontend
npm ci
cd ..

# Start a local Hardhat node (daemon already running, but you can restart)
npx hardhat node

# Run the test suite (read‑only)
npx hardhat test

# Start the development server
cd frontend
npx next dev -p 3000
```
- Environment files: copy `frontend/.env.example` (which contains placeholders only) to `frontend/.env` and fill in the X Layer Testnet RPC URL (`https://rpc.xlayer.io/...`). The actual secrets remain in ignored local `.env`/`.env.local` files and are never committed.
- The repository contains `package.json` and lockfiles for both the root and `frontend`; the `contracts` directory contains Solidity sources but not a separate npm project.
- Wallet must be connected to **X Layer Testnet (chain ID 1952)**.

---

## 11. GitHub Backup & Handover Information
- **Repository URL:** `https://github.com/Michael-pb/signature-`
- **Current branch:** `feature/signature-frontend-5a-rebuild`
- **Latest commit (already pushed):** `bf74d7993f9c186407440c0393967ad78a3a7ed4` ("docs: add SIGNATURE project handover"), which committed this document on top of the 7.5.6 backup commit `e7dac1f91de58cc994b78504ed0c9a6f35f74319` (43 project files).
- **Milestone 7.6 changes (7.6C–7.6F-prep)** exist only in an isolated working copy. They have **not** been committed or pushed, and no v2 contract has been deployed to any public network. Committing them requires explicit owner authorization.
- **Exclusions:** The `.agents/skills/` directory and the local `.env.local` file are intentionally omitted from the backup.
- Before making any new changes, run `git fetch` to ensure the local view is up‑to‑date.

---

## 12. Rules for the Next Coding Agent
1. **Never** deploy contracts, modify on‑chain state, or request wallet signatures without explicit owner approval.
2. **Never** use force‑push or force‑with‑lease. Use normal `git push` and resolve any conflicts.
3. **Respect** the user‑defined `AGENTS.md` rules (no mainnet deployment, no secret exposure, no spending OKB/BEM).
4. **All new code** must pass the existing Hardhat test suite (`npx hardhat test`).
5. **When adding files**, update `.gitignore` if they are temporary or tooling artifacts.
6. `.env.example` contains placeholders only.
   - Actual secrets remain in ignored local environment files.
   - Never commit, print, or share private keys, seed phrases, or other secrets.
7. **Maintain** the current branch name and keep the backup commit intact unless the owner authorizes a new commit.
8. **Document** any architectural changes in `README.md` or a new `CHANGELOG.md`.
9. **Communicate** blockers or decisions clearly in markdown tables or bullet points.
10. **Do not assume** the contract creator is the beneficiary – on v2 vaults the delivery recipient is always the address stored in `beneficiary` (see `executeClaim`); anyone may trigger, no one may redirect. On legacy v1 vaults the only authorized claimant is the stored beneficiary (see `claim`).

---

## First Task for the Next Coding Agent
- Read this `HANDOVER.md` thoroughly.
- Inspect the repository and verify the current Git branch (`feature/signature-frontend-5a-rebuild`) and the latest commit hash (`bf74d7993f9c186407440c0393967ad78a3a7ed4`).
- Understand the milestone 7.6 state: automatic-delivery v2 (contract, keeper, frontend) is implemented and verified **locally only**, in an isolated working copy; the deployed testnet factory/vault are legacy v1.
- Await explicit owner authorization before committing the 7.6 changes or deploying the v2 implementation/factory to testnet.
- **Do not** execute any transactions, deployments, commits, or pushes without explicit owner authorization.

---

*Prepared by Antigravity agent (ID: e8a79603‑d82f‑4f3d‑84e2‑50ea80b68a25) on 2026‑11‑25.*