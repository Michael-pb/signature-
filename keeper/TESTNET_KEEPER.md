# SIGNATURE Keeper — X Layer Testnet Operations

Milestone 9.1. The keeper is an unprivileged trigger service: it watches V2
vaults and calls the permissionless `executeClaim()` once a vault is
Claimable. The contract always pays the stored beneficiary — the keeper
cannot choose, change, or redirect the recipient, and holds no owner or
beneficiary role on any vault. Its only power is timing, and its worst-case
compromise is bounded by its own gas float (see "Security model").

## Components

| Piece | File |
|---|---|
| Keeper engine (monitor, fee pre-check, submit, verify, reconcile) | `keeper/keeper.ts` |
| Vault discovery (`VaultCreated` scan, persistent registry) | `keeper/discovery.ts` |
| Testnet runner support (chain allowlist, env, single-instance lock) | `keeper/testnet.ts` |
| Testnet runner (1952 only) | `keeper/run-testnet.ts` |
| Local simulation runner (31337 only, unchanged) | `keeper/run.ts` |

## Security model

- The keeper key controls a **dedicated, gas-only wallet**. It must never be
  the vault owner, a beneficiary, or a wallet holding user funds.
- If the key leaks, an attacker can waste the float on gas or trigger
  deliveries that are already Claimable (which is the keeper's job anyway).
  **Vault funds cannot be stolen or redirected by the keeper key.**
- The key is supplied only via the `KEEPER_PRIVATE_KEY` environment variable
  at process start. It is never written to disk by this code, never logged,
  and must never be committed (repo `AGENTS.md`: no keys or `.env` secrets).

## Key provisioning

1. Generate a fresh wallet solely for the keeper (hardware or a clean
   software wallet). Record its address.
2. Fund it with a small testnet OKB float (0.05 OKB covers hundreds of
   deliveries at observed testnet fees).
3. Inject the key into the host's environment through the host's secret
   mechanism (systemd `EnvironmentFile` with `0600` permissions owned by the
   service user, or the platform's secret store). Do not place it in the
   repository, a shell history, chat, or the keeper state/registry files.
4. Start the service and confirm the startup log line names the expected
   keeper address and chain 1952.

## Key rotation

1. Generate the replacement wallet; fund it with a fresh float.
2. Stop the keeper service.
3. Update `KEEPER_PRIVATE_KEY` in the host secret store to the new key.
4. Restart; confirm the startup log shows the new keeper address.
5. Move any remaining balance out of the old wallet and retire it. Rotation
   needs no contract interaction and no vault changes — the keeper is
   interchangeable by design.

## Configuration (environment)

| Variable | Default | Meaning |
|---|---|---|
| `KEEPER_PRIVATE_KEY` | — (required) | Dedicated keeper wallet key |
| `KEEPER_RPC_URL` | `https://testrpc.xlayer.tech/terigon` | X Layer Testnet RPC |
| `KEEPER_FACTORY` | `0x9C8BEF449b5a3963D7B823f17f96698BE9DCc466` | V2 factory |
| `KEEPER_DISCOVERY_FROM_BLOCK` | `47317880` | Discovery floor (factory deployment block) |
| `KEEPER_DISCOVERY_BUDGET_BLOCKS` | `250000` | Max blocks scanned per cycle (≥ 100); a budget-stopped scan persists its watermark, reports itself incomplete, and resumes next cycle — with checkpoint saves every 250 chunks during the scan |
| `KEEPER_REGISTRY_PATH` | `keeper/vault-registry.testnet.json` | Vault registry file |
| `KEEPER_STATE_PATH` | `keeper/keeper-state.testnet.json` | Keeper state file |
| `KEEPER_LOCK_PATH` | `keeper/keeper.testnet.lock` | Single-instance lock |
| `KEEPER_POLL_MS` | `15000` | Cycle interval (≥ 1000) |
| `KEEPER_FEE_MARGIN_BPS` | `15000` | Fee safety margin (1.5×) |
| `KEEPER_ONCE` | unset | `1` = single cycle then exit (attended runs) |

## Hosting requirements (no Codespaces — it sleeps)

- An always-on host (small VPS or always-on machine) with Node.js, outbound
  HTTPS to the RPC, and persistent disk for the registry + state files.
- A supervisor that restarts the process on crash and on boot, e.g. systemd:

```ini
[Unit]
Description=SIGNATURE testnet keeper
After=network-online.target

[Service]
WorkingDirectory=/opt/signature
EnvironmentFile=/etc/signature/keeper.env
ExecStart=/usr/bin/node --experimental-strip-types keeper/run-testnet.ts
Restart=always
RestartSec=10
User=signature

[Install]
WantedBy=multi-user.target
```

- Exactly one instance per state file — enforced by the lock file; a stale
  lock from a dead process is taken over automatically.
- Log capture with rotation (the runner emits one JSON line per event plus a
  heartbeat line per cycle).

## Monitoring

- **Heartbeat**: one JSON line per cycle with vault count, registry head
  block, and keeper balance. Silence = the keeper is down; alert on it.
- **Alerts** (log level `alert`): `INSUFFICIENT_KEEPER_FUNDS` (fires once per
  episode; the keeper backs off and never submits), delivery verification
  failures, chain-guard trips, registry corruption recovery.
- **Warnings**: `LOW_KEEPER_BALANCE` — balance below 5× one delivery's
  requirement; top up the float.
- A delivery is only ever reported after **verification**: the receipt's
  `InheritanceDelivered` event (trigger, beneficiary, amount) and the
  beneficiary's exact balance increase are both checked. A successful
  receipt alone never marks a vault delivered.

## Failure behaviour

- RPC errors and failed simulations back off (default 60s; insufficient
  funds 5min) — never a hot loop, never a blind resubmission.
- A crash between submission and confirmation is recovered on restart from
  the state file plus on-chain reconciliation (receipt + event + balances).
- If the RPC reports any chain other than 1952 at startup, per-cycle, or in
  the keeper's periodic re-verification, the process refuses to operate.
