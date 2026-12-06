# SIGNATURE — Hackathon Submission

**X Layer Build X Series — submission summary**
**Deadline: 7 December 2026, 23:59 UTC**

---

## Problem

Crypto has no dead man's switch. If an owner becomes incapacitated or
loses access, assets held in a self-custodied wallet are stranded:
nobody can lawfully or technically move them, and a beneficiary has no
way to claim without the owner's keys. Existing workarounds (handing
over a seed phrase, trusted multisigs) either destroy custody security
or require the beneficiary to actively monitor and claim.

## Solution

SIGNATURE is an inactivity-triggered contingency vault for native OKB
on X Layer. The owner deposits and periodically checks in. If the
owner misses the check-in deadline **and** the grace period that
follows, the vault becomes Claimable and its full balance is delivered
to the pre-designated beneficiary **automatically**:

- Delivery is triggered by a permissionless, no-argument
  `executeClaim()` — anyone (normally an unprivileged keeper service)
  can trigger it, and the caller can never redirect the funds: the
  contract always pays the beneficiary stored in the vault.
- The beneficiary never submits a transaction, monitors anything, or
  holds any special key.
- The owner keeps full control while active: deposit, withdraw,
  check-in, and beneficiary changes (Active state only).

**Inactivity is not proof of death.** A missed check-in is not evidence
that the owner has died, and SIGNATURE makes no legal claim of death.

## Architecture

- **Contracts (X Layer Testnet, chain 1952):** `SignatureVault`
  (lifecycle state machine Active → Grace → Claimable, strict
  `block.timestamp > lastCheckIn + inactivityPeriod + gracePeriod`)
  and `SignatureVaultFactory` (EIP-1167 minimal-proxy clones). No
  owner rescue, no upgrade authority, no admin keys in the vault.
- **Keeper:** an unprivileged TypeScript service that discovers vaults
  by scanning `VaultCreated` events (checkpointed, resumable,
  budget-bounded), tracks phases persistently, simulates before
  submitting, verifies deliveries from receipts and balance deltas,
  and never submits duplicates (restart reconciliation + backoff). It
  runs **zero-cost** as a dispatch-only GitHub Actions workflow with a
  disposable, guard-checked testnet wallet; state round-trips through
  the Actions cache with an artifact backup.
- **Frontend:** Next.js + wagmi dashboard (v1/v2 vault labeling,
  creation, deposit/withdraw, check-in, status display, manual vault
  lookup) pointed only at X Layer Testnet.
- **TapeOut (advisory only):** a TypeScript verifier maps the vault's
  status to the TapeOut status byte and checks Circuit #24's netlist
  integrity against pinned hashes. TapeOut can never block or enable a
  claim — Solidity is fully authoritative for custody and delivery.

## X Layer deployment (testnet, chain 1952)

| | Address |
|---|---|
| V2 factory | `0x9C8BEF449b5a3963D7B823f17f96698BE9DCc466` |
| V2 implementation | `0x9AF72C6e5aA5f8c0912d795711734a911074A3D2` |
| V2 deploy tx | `0x1232ccc947f815b04737eb7b3b75891468bc0686d9dc377d7cbd2742ffc9442a` (block 47,317,880) |
| V1 factory (legacy, untouched) | `0x848711E2741A3bdBaCd03b8E5b759eD82494b404` |
| Demo vault (V2) | `0x0da65acC2b5877f7E5c06A8945D14C3145228607` |
| Demo beneficiary | `0xb754d46A605acBeB963A972CfE74662D9AED0323` (read from the vault on-chain) |

Records: `deployments/xlayer-testnet.json` (v1) and
`deployments/xlayer-testnet-v2.json` (v2), both verified against the
live chain (factory `implementation()` matches the records).

## TapeOut integration

Circuit #24 on Lingxi processor #419 (X Layer Mainnet,
`0xf70d324da8c1c4cb0de3ff147e53e7e9db543c4e`) is the reference circuit.
The verifier (`tapeout/verifier.ts`) pins its netlist by length
(15,799 bytes), gate count (2,257), keccak256 and SHA-256, and maps
vault status to the circuit's 2-bit status encoding, with explicit
VERIFIED / DESYNCHRONIZED / TAMPERED_NETLIST / VERIFIER_OFFLINE /
INVALID_OUTPUT states. The project has **not** published a new circuit
or spent BEM/OKB on mainnet; publication is deliberately not required
for the submission because the integration is advisory by design.

## Security model and limitations

- Custody and claim authorization live entirely in Solidity; the
  keeper is unprivileged and its key (a disposable testnet wallet
  holding only a small gas float) cannot redirect funds — at worst it
  can trigger deliveries that pay stored beneficiaries.
- Fixed-beneficiary trade-off (accepted, disclosed in the UI): if the
  stored beneficiary cannot receive OKB and the vault has left the
  Active state, the balance cannot be redirected — there is no rescue
  path by design.
- No third-party security audit has been performed.
- Scope is testnet-only; no mainnet vault deployment.

## Demo walkthrough

1. **Dashboard:** open the live frontend at
   https://trysignature.vercel.app (Next.js, wallet on X Layer
   Testnet 1952). The dashboard lists the legacy V1 vault (manual
   claim) and the V2 vault labeled "Automatic Delivery v2".
2. **Vault state:** the demo V2 vault shows Claimable; its 0.01 OKB
   was already delivered to the beneficiary by the keeper
   (tx `0xd8ea83ca12c528e5a827d29b368a85083e37fda3cfb4571655b0a2cd41e44662`,
   verifiable on the X Layer testnet explorer).
3. **Keeper run:** in GitHub → Actions → "SIGNATURE testnet keeper
   (one-shot)" → Run workflow. The log shows the guard verifying the
   keeper address, discovery resuming from its checkpoint (full
   historical discovery complete: exactly one V2 vault exists), the
   vault recognized as already delivered, and **no transaction
   submitted** — duplicate-delivery protection in action.
4. **TapeOut panel:** the frontend's verifier view shows the vault
   status mapped to the TapeOut status byte and the netlist integrity
   check against the pinned hashes.
5. **Live unattended delivery (completed 2026-12-06):** a fresh V2
   vault (`0x6dFd687433997E89B316ef42E94A713AF5Bc580d`, 600 s / 300 s,
   funded with 0.01 OKB) became Claimable and was delivered to its
   beneficiary (`0x9fF7497aF96dDA03743e038421c03c0F26bC2E9B`) by the
   keeper with no human involvement — tx
   `0x7514532cd32cf98278fc2a90513eeedd029657664213e18587efe27cc1bb9e82`
   (block 48,062,679): beneficiary 0 → 0.01 OKB, vault → 0,
   `InheritanceDelivered` emitted.

## Test and verification evidence

- **Root suite (Hardhat): 142 passing, 0 failing** — vault lifecycle,
  factory, keeper drills (including failure drills), discovery
  checkpoint/resume, bounded event search, fee and delivery
  verification, duplicate-trigger concurrency, TapeOut verifier.
- **Frontend: typecheck clean; 78 passing, 0 failing** across 8 test
  files (factory discovery, v1/v2 labeling, status display, mobile
  create-vault flow, automatic delivery, wallet network, TapeOut).
- **Live verification (read-only, 2026-12-04/05):** deployment records
  match the chain; an independent full-range `VaultCreated` census
  (blocks 47,317,880 → 48,036,018) found exactly one V2 vault,
  matching the keeper registry; the Actions keeper completed its
  cache checkpoint round-trip across runs and finished historical
  discovery with no transactions submitted (keeper nonce 0).
- **Live verification (2026-12-06):** the scheduled keeper workflow
  is live on main (`*/15` cron plus dispatch); a keeper cycle
  delivered the fresh acceptance vault in step 5 end-to-end and the
  result was verified from chain state and the delivery event; the
  frontend was redeployed with no manual delivery action (Delivered
  derives only from the on-chain `InheritanceDelivered` event).

## Known limitations and future improvements

- The keeper schedule (`*/15`) is live in the workflow; GitHub's
  scheduler is best-effort, so cycles are additionally fired through
  the GitHub API by an external dispatcher holding a repo-scoped,
  Actions-only token. GitHub Free cache evicts after 7 idle days,
  with the artifact snapshot as reseed.
- A professional audit and explorer source verification are future
  work, as is a mainnet deployment decision after audit.
- TapeOut circuit publication (optional, advisory layer) remains a
  separate, explicitly approved step.

## One-line summary

SIGNATURE turns "check in or your beneficiary is paid — automatically,
by contract, with no claim to file and no one able to redirect the
funds" into a working, tested, zero-cost-operated system on X Layer.
