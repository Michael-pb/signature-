# SIGNATURE

Inactivity-based contingency vault for the X Layer TapeOut hackathon.

This repository is toolchain-only until the vault milestone is approved.

- Do not deploy contracts.
- Do not use mainnet.
- Do not add private keys, seed phrases, or `.env` secrets.
- Do not spend OKB or BEM.
- Do not send TapeOut transactions.
- `contracts/ToolchainProbe.sol` is a compile probe, not the vault.
- Inactivity is not proof of death.

Hardhat 3 tests use `node:test` and viem. Run `npx hardhat test` from the repository root.
The frontend lives in `frontend/` and is a separate npm project.
