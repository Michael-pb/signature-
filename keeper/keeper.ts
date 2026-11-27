/**
 * SIGNATURE keeper — Milestone 7.6D (local simulation only).
 *
 * A deliberately unprivileged trigger service for automatic inheritance
 * delivery. The keeper watches vaults and, once a vault is Claimable, calls
 * the vault's permissionless `executeClaim()`. The contract always pays the
 * stored beneficiary; the keeper cannot choose or redirect the recipient,
 * holds no owner/beneficiary role, and its only power is timing.
 *
 * Safety properties:
 * - On-chain truth wins: status, beneficiary, and balance are re-read from
 *   the chain on every tick. Local schedules/deadlines are hints only.
 * - Simulate before submitting: a delivery is only sent after a successful
 *   `simulateContract`, so known reverts (too early, rejecting beneficiary)
 *   never burn keeper gas on-chain.
 * - Restart-safe: a submission is written to the on-disk state file BEFORE
 *   waiting for its receipt. After a restart, a `submitted` entry is
 *   reconciled against the chain (confirmed / reverted / dropped) instead
 *   of being blindly re-sent.
 * - Terminal states: `delivered` and `empty` vaults are never re-triggered
 *   (unless new funds arrive in a Claimable vault, e.g. forced OKB).
 * - Failures back off: simulation/transfer failures and submission errors
 *   record the error and schedule the next attempt after `retryDelayMs`
 *   instead of hot-looping.
 * - The keeper pays gas and checks its own balance before submitting; the
 *   beneficiary pays nothing.
 *
 * No notifications and no contact data are handled here (out of scope by
 * the 7.6B sign-off).
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Address, Hash, PublicClient, WalletClient } from "viem";

/** Minimal ABI: the keeper never references the removed claim(recipient). */
export const keeperVaultAbi = [
  {
    type: "function",
    name: "status",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "beneficiary",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "graceDeadline",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "executeClaim",
    inputs: [],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const;

export const VaultStatus = { Active: 0, Grace: 1, Claimable: 2 } as const;

export type LogLevel = "info" | "warn" | "alert";
export type LogFn = (level: LogLevel, message: string) => void;

export interface VaultState {
  phase: "watching" | "submitted" | "delivered" | "empty";
  beneficiary?: Address;
  txHash?: Hash;
  /** Consecutive ticks on which a submitted tx was invisible to the node. */
  unknownTicks?: number;
  attempts: number;
  lastError?: string;
  nextRetryAt?: number;
  deliveredAmount?: string;
  updatedAt: number;
}

interface StateFile {
  version: 1;
  vaults: Record<string, VaultState>;
}

export interface KeeperConfig {
  publicClient: PublicClient;
  walletClient: WalletClient;
  vaults: Address[];
  statePath: string;
  /**
   * Chain the keeper is allowed to run on (7.6G Finding 5). Verified inside
   * the Keeper itself on the first tick — a runner that forgets its own
   * check cannot operate the keeper on the wrong network.
   */
  expectedChainId: number;
  /** Delay before retrying a failed delivery attempt. Default 60_000 ms. */
  retryDelayMs?: number;
  logger?: LogFn;
  /** Injectable clock (ms epoch) for tests. Default Date.now. */
  now?: () => number;
}

const DEFAULT_RETRY_DELAY_MS = 60_000;

function shortError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  // viem errors are verbose; keep the first meaningful line for the state file.
  const line = msg.split("\n").find((l) => l.trim().length > 0) ?? "unknown error";
  return line.slice(0, 300);
}

export class Keeper {
  readonly entries: { level: LogLevel; message: string }[] = [];

  private readonly publicClient: PublicClient;
  private readonly walletClient: WalletClient;
  private readonly vaults: Address[];
  private readonly statePath: string;
  private readonly retryDelayMs: number;
  private readonly logger: LogFn;
  private readonly now: () => number;
  private readonly expectedChainId: number;
  private chainVerified = false;
  private state: StateFile;

  constructor(config: KeeperConfig) {
    if (!config.walletClient.account) {
      throw new Error("Keeper wallet client must carry an account");
    }
    this.publicClient = config.publicClient;
    this.walletClient = config.walletClient;
    this.vaults = config.vaults;
    this.statePath = config.statePath;
    this.retryDelayMs = config.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.expectedChainId = config.expectedChainId;
    this.now = config.now ?? Date.now;
    this.logger =
      config.logger ??
      ((level, message) => {
        console.log(`[keeper:${level}] ${message}`);
      });
    this.state = this.loadState();
  }

  get keeperAddress(): Address {
    return this.walletClient.account!.address;
  }

  getState(vault: Address): VaultState | undefined {
    return this.state.vaults[vault.toLowerCase()];
  }

  private log(level: LogLevel, message: string) {
    this.entries.push({ level, message });
    this.logger(level, message);
  }

  private loadState(): StateFile {
    try {
      if (existsSync(this.statePath)) {
        const parsed = JSON.parse(readFileSync(this.statePath, "utf8")) as StateFile;
        if (parsed.version === 1 && parsed.vaults) return parsed;
      }
    } catch {
      // A corrupt state file must not wedge the keeper; start fresh and let
      // on-chain reconciliation sort out any in-flight delivery.
      this.entries.push({
        level: "alert",
        message: `State file ${this.statePath} unreadable; starting fresh`,
      });
    }
    return { version: 1, vaults: {} };
  }

  private saveState() {
    // Atomic write (7.6G Finding 4): a crash mid-write must not corrupt the
    // only record of an in-flight submission. Write to a temp file in the
    // same directory, then rename over the target.
    mkdirSync(dirname(this.statePath), { recursive: true });
    const tmpPath = `${this.statePath}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(this.state, null, 2));
    renameSync(tmpPath, this.statePath);
  }

  private vaultState(vault: Address): VaultState {
    const key = vault.toLowerCase();
    if (!this.state.vaults[key]) {
      this.state.vaults[key] = { phase: "watching", attempts: 0, updatedAt: this.now() };
    }
    return this.state.vaults[key];
  }

  /** One monitoring pass over every configured vault. */
  async tick(): Promise<void> {
    // In-class chain guard (7.6G Finding 5): refuse to operate on any chain
    // other than the configured one, verified before any vault is touched.
    if (!this.chainVerified) {
      const chainId = await this.publicClient.getChainId();
      if (chainId !== this.expectedChainId) {
        throw new Error(
          `Keeper chain guard: expected chain ${this.expectedChainId}, RPC reports ${chainId}; refusing to run`,
        );
      }
      this.chainVerified = true;
    }
    for (const vault of this.vaults) {
      try {
        await this.processVault(vault);
      } catch (err) {
        this.log("alert", `${vault}: unexpected keeper error: ${shortError(err)}`);
      }
    }
  }

  private async processVault(vault: Address): Promise<void> {
    const st = this.vaultState(vault);

    // 1) Reconcile an in-flight submission before doing anything new.
    //    This is what makes restarts safe: never re-send blindly.
    if (st.phase === "submitted" && st.txHash) {
      const settled = await this.reconcileSubmission(vault, st);
      if (settled) return;
      // Not settled (still pending): wait for the next tick.
      return;
    }

    // 2) Read the on-chain truth. Local hints never authorize a delivery.
    const [status, beneficiary, balance] = await Promise.all([
      this.publicClient.readContract({
        address: vault,
        abi: keeperVaultAbi,
        functionName: "status",
      }),
      this.publicClient.readContract({
        address: vault,
        abi: keeperVaultAbi,
        functionName: "beneficiary",
      }),
      this.publicClient.getBalance({ address: vault }),
    ]);
    st.beneficiary = beneficiary;
    st.updatedAt = this.now();

    // Terminal phases stay terminal unless new funds arrive in a Claimable
    // vault (e.g. forced OKB after a first delivery).
    if (st.phase === "delivered" || st.phase === "empty") {
      if (status === VaultStatus.Claimable && balance > 0n) {
        this.log("info", `${vault}: new balance in a Claimable vault; resuming delivery watch`);
        st.phase = "watching";
        st.attempts = 0;
        delete st.nextRetryAt;
        this.saveState();
      } else {
        this.saveState();
        return;
      }
    }

    if (status !== VaultStatus.Claimable) {
      this.log(
        "info",
        `${vault}: status=${status} (0=Active, 1=Grace, 2=Claimable); no delivery`,
      );
      this.saveState();
      return;
    }

    if (balance === 0n) {
      st.phase = "empty";
      this.log("info", `${vault}: Claimable but empty; nothing to deliver`);
      this.saveState();
      return;
    }

    // 3) Backoff after a previous failure — no endless retries.
    if (st.nextRetryAt && this.now() < st.nextRetryAt) {
      this.log(
        "info",
        `${vault}: backing off after failure (${st.lastError ?? "unknown"}); next retry at ${st.nextRetryAt}`,
      );
      return;
    }

    // 4) Keeper gas pre-check. Gas for this call is sender-independent, so it
    //    is estimated from the beneficiary address to keep estimation apart
    //    from the keeper's own funds check.
    const gasPrice = await this.publicClient.getGasPrice();
    let gasEstimate: bigint;
    try {
      gasEstimate = await this.publicClient.estimateContractGas({
        address: vault,
        abi: keeperVaultAbi,
        functionName: "executeClaim",
        account: beneficiary,
      });
    } catch (err) {
      // Estimation reverts when delivery would revert (e.g. the beneficiary
      // rejects OKB). Record and back off; funds stay in the vault.
      this.recordFailure(st, err);
      this.log(
        "alert",
        `${vault}: delivery would fail (${st.lastError}); funds remain in the vault, will retry after backoff`,
      );
      this.saveState();
      return;
    }

    const keeperBalance = await this.publicClient.getBalance({
      address: this.keeperAddress,
    });
    const estimatedCost = gasEstimate * gasPrice;
    if (keeperBalance < estimatedCost) {
      st.lastError = "INSUFFICIENT_KEEPER_FUNDS";
      st.updatedAt = this.now();
      this.saveState();
      this.log(
        "alert",
        `${vault}: INSUFFICIENT_KEEPER_FUNDS — keeper ${this.keeperAddress} holds ${keeperBalance} wei, needs ~${estimatedCost} wei; delivery not attempted`,
      );
      return;
    }

    // 5) Simulate from the keeper account before submitting anything.
    let request;
    try {
      const sim = await this.publicClient.simulateContract({
        address: vault,
        abi: keeperVaultAbi,
        functionName: "executeClaim",
        account: this.keeperAddress,
      });
      request = sim.request;
    } catch (err) {
      this.recordFailure(st, err);
      this.log(
        "alert",
        `${vault}: simulation reverted (${st.lastError}); delivery not submitted, will retry after backoff`,
      );
      this.saveState();
      return;
    }

    // 6) Submit with an explicit pending nonce, and persist the submission
    //    BEFORE waiting for confirmation — a crash here is recoverable.
    let hash: Hash;
    try {
      const nonce = await this.publicClient.getTransactionCount({
        address: this.keeperAddress,
        blockTag: "pending",
      });
      hash = await this.walletClient.writeContract({ ...request, nonce });
    } catch (err) {
      this.recordFailure(st, err);
      this.log(
        "alert",
        `${vault}: submission failed (${st.lastError}); will re-sync nonce and retry after backoff`,
      );
      this.saveState();
      return;
    }

    st.phase = "submitted";
    st.txHash = hash;
    st.attempts += 1;
    st.updatedAt = this.now();
    delete st.nextRetryAt;
    delete st.lastError;
    delete st.unknownTicks;
    this.saveState();
    this.log("info", `${vault}: delivery submitted as ${hash} (beneficiary ${beneficiary})`);

    // 7) Confirm.
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status === "success") {
      st.phase = "delivered";
      st.deliveredAmount = balance.toString();
      this.log(
        "info",
        `${vault}: delivered ${balance} wei to beneficiary ${beneficiary} in ${hash}`,
      );
    } else {
      this.recordFailure(st, new Error(`transaction ${hash} reverted on-chain`));
      this.log(
        "alert",
        `${vault}: delivery transaction reverted on-chain; funds remain, will retry after backoff`,
      );
    }
    st.updatedAt = this.now();
    this.saveState();
  }

  /**
   * Resolve a `submitted` state against the chain.
   * Returns true when the vault needs no further work this tick because the
   * submission reached a final state (delivered / failed-and-backed-off).
   * Returns false when the transaction is still pending or was dropped and
   * the vault should simply be re-evaluated next tick.
   */
  private async reconcileSubmission(vault: Address, st: VaultState): Promise<boolean> {
    const hash = st.txHash!;
    let receipt;
    try {
      receipt = await this.publicClient.getTransactionReceipt({ hash });
    } catch {
      receipt = null; // not mined yet, or unknown
    }

    if (receipt?.status === "success") {
      st.phase = "delivered";
      delete st.unknownTicks;
      st.updatedAt = this.now();
      this.saveState();
      this.log("info", `${vault}: reconciled submitted tx ${hash} as delivered after restart`);
      return true;
    }
    if (receipt?.status === "reverted") {
      this.recordFailure(st, new Error(`transaction ${hash} reverted on-chain`));
      this.saveState();
      this.log("alert", `${vault}: reconciled submitted tx ${hash} as reverted; backing off`);
      return true;
    }

    // No receipt: is the transaction still known to the node?
    let known = false;
    try {
      const tx = await this.publicClient.getTransaction({ hash });
      known = tx !== null;
    } catch {
      known = false;
    }
    if (known) {
      delete st.unknownTicks;
      this.log("info", `${vault}: submitted tx ${hash} still pending; waiting`);
      return false;
    }

    // No receipt and the node does not know the tx. That can mean dropped —
    // or a transient RPC/mempool view while the tx is actually in flight.
    // (7.6G Finding 4) First check whether the delivery already landed:
    // a Claimable vault whose balance is now zero was delivered (by this
    // keeper's tx or by anyone else's trigger).
    const [statusNow, balanceNow] = await Promise.all([
      this.publicClient.readContract({
        address: vault,
        abi: keeperVaultAbi,
        functionName: "status",
      }),
      this.publicClient.getBalance({ address: vault }),
    ]);
    if (statusNow === VaultStatus.Claimable && balanceNow === 0n) {
      st.phase = "delivered";
      delete st.unknownTicks;
      st.updatedAt = this.now();
      this.saveState();
      this.log(
        "info",
        `${vault}: vault empty while Claimable; reconciled submitted tx ${hash} as delivered`,
      );
      return true;
    }

    // Otherwise require TWO consecutive unknown observations before
    // clearing the submission, so a single flaky read can never cause a
    // duplicate submission while the original tx is still in flight.
    st.unknownTicks = (st.unknownTicks ?? 0) + 1;
    st.updatedAt = this.now();
    if (st.unknownTicks < 2) {
      this.saveState();
      this.log(
        "info",
        `${vault}: submitted tx ${hash} not visible (observation ${st.unknownTicks}/2); waiting before concluding it was dropped`,
      );
      return false;
    }

    this.log(
      "alert",
      `${vault}: submitted tx ${hash} not found on-chain after 2 observations (dropped?); clearing submission for re-evaluation`,
    );
    st.phase = "watching";
    delete st.txHash;
    delete st.unknownTicks;
    this.saveState();
    return false;
  }

  private recordFailure(st: VaultState, err: unknown) {
    st.attempts += 1;
    st.lastError = shortError(err);
    st.nextRetryAt = this.now() + this.retryDelayMs;
    if (st.phase === "submitted") st.phase = "watching";
    delete st.txHash;
    delete st.unknownTicks;
  }
}
