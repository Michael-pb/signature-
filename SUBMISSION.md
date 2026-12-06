# SIGNATURE — Hackathon Submission

**X Layer Build X Series — submission summary**  
**Deadline: 7 December 2026, 23:59 UTC**

---

## Problem

Crypto has no dead man's switch. If an owner becomes incapacitated or
loses access, assets held in a self-custodied wallet can be stranded:
nobody can move them without the owner's keys, and a beneficiary has no
way to receive them through the wallet itself. Existing workarounds
(such as handing over a seed phrase or using trusted multisigs) either
weaken custody security or require the beneficiary to monitor and act.

## Solution

SIGNATURE is an inactivity-triggered contingency vault for native OKB
on X Layer. The owner deposits assets and periodically checks in. If
the owner misses the check-in deadline and the following grace period,
the vault becomes Claimable. An unprivileged keeper can then trigger
delivery of the full available balance to the beneficiary stored in
the vault.

- Delivery uses the permissionless, no-argument `executeClaim()`.
  Anyone can call it, but the caller cannot choose or redirect the
  recipient: the contract pays the beneficiary stored in the vault.
- The beneficiary does not need to monitor the vault, connect a wallet,
  submit a claim, or pay gas.
- While the vault is Active, the owner retains the contract-defined
  ability to deposit, withdraw, check in, and change the beneficiary.
- **Inactivity is not proof of death.** A missed check-in is not
  evidence that the owner has died, and SIGNATURE makes no legal claim
  of death.

## Architecture

- **Contracts (X Layer Testnet, chain 1952):** `SignatureVault`
  implements the lifecycle state machine Active → Grace → Claimable,
  with eligibility determined by the strict condition
  `block.timestamp > lastCheckIn + inactivityPeriod + gracePeriod`.
  `SignatureVaultFactory` creates EIP-1167 minimal-proxy clones. There
  is no owner rescue function, upgrade authority, or admin key in the
  vault.
- **Keeper:** an unprivileged TypeScript service discovers vaults by
  scanning `VaultCreated` events using checkpointed, resumable,
  budget-bounded discovery. It tracks phases persistently, simulates
  before submitting, verifies deliveries from receipts and balance
  deltas, and reconciles prior deliveries to prevent duplicate
  submissions. The keeper runs as a one-shot GitHub Actions workflow.
  An external API dispatcher checks the chain every five minutes and
  starts the workflow when delivery is needed. The workflow also
  retains `workflow_dispatch` for manual recovery and a native
  15-minute GitHub Actions schedule as a backup; that native schedule
  has not yet been observed firing successfully. The Actions cache
  stores checkpoints, with an artifact snapshot as backup.
- **Frontend:** Next.js + wagmi dashboard with V1/V2 vault labeling,
  vault creation, deposit/withdraw, check-in, status display, and
  manual vault lookup. The V2 interface does not expose a manual
  delivery action. The live frontend is
  https://trysignature.vercel.app.
- **TapeOut (advisory only):** a TypeScript verifier maps the vault's
  status to the TapeOut status byte and checks Circuit #24's netlist
  integrity against pinned hashes. TapeOut cannot block or enable a
  claim. Solidity remains fully authoritative for custody and delivery.

## X Layer deployment (testnet, chain 1952)

| | Address |
|---|---|
| V2 factory | `0x9C8BEF449b5a3963D7B823f17f96698BE9DCc466` |
| V2 implementation | `0x9AF72C6e5aA5f8c0912d795711734a911074A3D2` |
| V2 deploy tx | `0x1232ccc947f815b04737eb7b3b75891468bc0686d9dc377d7cbd2742ffc9442a` (block 47,317,880) |
| V1 factory (legacy, untouched) | `0x848711E2741A3bdBaCd03b8E5b759eD82494b404` |

Deployment records: `deployments/xlayer-testnet.json` (V1) and
`deployments/xlayer-testnet-v2.json` (V2), independently verified
against the live chain (`implementation()` matches the records).

## TapeOut integration

Circuit #24 on Lingxi processor #419 (X Layer Mainnet,
`0xf70d324da8c1c4cb0de3ff147e53e7e9db543c4e`) is the reference
circuit. The verifier (`tapeout/verifier.ts`) pins its netlist by
length (15,799 bytes), gate count (2,257), keccak256 and SHA-256, and
maps vault status to the circuit's 2-bit status encoding, with
explicit VERIFIED / DESYNCHRONIZED / TAMPERED_NETLIST /
VERIFIER_OFFLINE / INVALID_OUTPUT states. The project has not
published a new circuit or spent BEM/OKB on mainnet; publication is
deliberately not required because the integration is advisory by
design.

## Security model and limitations

- Custody and claim authorization live entirely in Solidity. The
  keeper is unprivileged; its disposable testnet wallet holds only a
  small gas float and cannot redirect funds. At worst, it can trigger
  a delivery that pays the beneficiary already stored in the vault.
- **Fixed-beneficiary trade-off:** if the stored beneficiary cannot
  receive OKB after the vault leaves Active state, the balance cannot
  be redirected. There is no rescue path by design; this limitation
  is disclosed in the UI.
- No third-party security audit has been performed.
- Scope is testnet-only; no mainnet vault deployment.
- The external dispatcher currently depends on a repository-scoped
  GitHub token with Actions permission. The reported token expiry is
  13 December 2026; it must be renewed or the dispatcher mechanism
  replaced before then to preserve this operating arrangement.

## Demo walkthrough

1. **Live dashboard:** open
   https://trysignature.vercel.app using a wallet browser configured
   for X Layer Testnet (chain 1952). The dashboard supports the V1
   legacy flow and V2 automatic-delivery vaults. V2 has no manual
   delivery button.
2. **Fresh acceptance vault:** V2 vault
   `0x6dFd687433997E89B316ef42E94A713AF5Bc580d` was created by owner
   `0x7bb4FaD5eE0B7bCd6c7C4521A138570D302A9b8E`, with beneficiary
   `0x9fF7497aF96dDA03743e038421c03c0F26bC2E9B`, 600-second
   inactivity and 300-second grace periods, and 0.01 OKB funding.
3. **End-to-end delivery:** after the vault became Claimable, the
   keeper called `executeClaim()`. Transaction
   `0x7514532cd32cf98278fc2a90513eeedd029657664213e18587efe27cc1bb9e82`
   (block 48,062,679) succeeded. The `InheritanceDelivered` event
   records the keeper as caller, the vault's stored beneficiary as
   recipient, and exactly 0.01 OKB delivered. The beneficiary balance
   increased from 0 to 0.01 OKB and the vault balance fell from
   0.01 OKB to 0.
4. **Duplicate-delivery protection:** verified on-chain: exactly
   one `InheritanceDelivered` event exists for this vault, and the
   keeper submitted no further transaction in Run #8.
5. **TapeOut panel:** the frontend verifier view shows the vault
   status mapped to the TapeOut status byte and the netlist integrity
   check against the pinned hashes.

## Test and verification evidence

- **Root suite (Hardhat): 142 passing, 0 failing** — vault lifecycle,
  factory, keeper drills (including failure drills), discovery
  checkpoint/resume, bounded event search, fee and delivery
  verification, duplicate-trigger concurrency, and TapeOut verifier.
- **Frontend: 63 passing, 0 failing** across 6 test files
  (re-run 2026-12-06 against the submitted branch); typecheck clean.
  An earlier figure of 78 tests across 8 files came from a local
  working copy with two uncommitted test files that are not in the
  repository.
- **Historical discovery:** an earlier independent census over blocks
  47,317,880 → 48,036,018 found one V2 vault at that time. The fresh
  acceptance vault was created later at block 48,040,438, so the
  earlier count is historical and is not the current total.
- **Live verification (2026-12-06):** the fresh acceptance vault's
  successful delivery was verified from its transaction receipt,
  `InheritanceDelivered` event, and before/after balances. The
  delivery was initiated by an API-dispatched GitHub Actions keeper
  run. The native GitHub Actions `*/15` schedule is configured but
  has not yet been observed firing successfully.
- **Frontend delivery state:** V2 Delivered status is derived from
  the on-chain `InheritanceDelivered` event, not merely from the
  vault becoming Claimable. The V2 manual delivery action has been
  removed from the live frontend.

## Known limitations and future improvements

- **Dispatcher availability:** the current five-minute API dispatcher
  is the active trigger for unattended keeper runs. Its GitHub token
  is reported to expire on 13 December 2026. Renew the token or
  replace the dispatcher before expiry. GitHub's native 15-minute
  schedule remains configured as a backup but has not yet been
  proven to fire.
- A professional security audit and explorer source verification
  are future work, as is any mainnet deployment decision after audit.
- TapeOut circuit publication (optional, advisory layer) remains a
  separate, explicitly approved step.

## One-line summary

SIGNATURE is an inactivity-triggered OKB contingency vault on X Layer:
owners check in to stay in control, and after the inactivity and grace
periods expire, an unprivileged keeper can trigger delivery of the
full available balance to the beneficiary stored in the vault —
changeable by the owner only while the vault is Active, and never
changeable by the keeper or any caller. The beneficiary does not need
to claim, and the keeper cannot redirect funds.
