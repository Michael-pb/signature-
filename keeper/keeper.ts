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
 *
 * Milestone 9.1 additions: L1-aware fee pre-check with safety margin,
 * low-balance warning and alert-once insufficient-funds backoff, delivery
 * verification (InheritanceDelivered event + beneficiary balance delta —
 * a successful receipt alone never marks a vault delivered), and periodic
 * chain re-verification for long-running processes.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  decodeEventLog,
  encodeFunctionData,
  type Address,
  type Hash,
  type PublicClient,
  type WalletClient,
} from "viem";
import { estimateL1Fee } from "viem/op-stack";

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
  {
    type: "event",
    name: "InheritanceDelivered",
    inputs: [
      { name: "triggeredBy", type: "address", indexed: true },
      { name: "beneficiary", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
] as const;

/** L2 + L1 fee estimate for one delivery, before the safety margin. */
export interface FeeEstimate {
  gasEstimate: bigint;
  /** L2 execution cost: gas × effective fee-per-gas. */
  l2CostWei: bigint;
  /** X Layer / OP-Stack L1 data fee; 0 when the oracle is unavailable. */
  l1FeeWei: bigint;
  /** False when the L1 oracle could not be read (non-OP chain, RPC error). */
  l1Known: boolean;
}

/** Apply the safety margin (basis points; 15_000 = 1.5×) to a raw total. */
export function combineFeeEstimate(l2Wei: bigint, l1Wei: bigint, marginBps: number): bigint {
  return ((l2Wei + l1Wei) * BigInt(marginBps)) / 10_000n;
}

export interface DeliveryVerification {
  verified: boolean;
  reason?: string;
  amount?: bigint;
}

/**
 * Verify a delivery from its transaction receipt: the vault itself must have
 * emitted `InheritanceDelivered` with the expected trigger (the keeper), the
 * expected beneficiary, and — when known — the expected amount.
 */
export function verifyDeliveryFromReceipt(
  receipt: { logs: readonly { address: Address; data: `0x${string}`; topics: readonly `0x${string}`[] }[] },
  expected: { vault: Address; triggeredBy: Address; beneficiary?: Address; amount?: bigint },
): DeliveryVerification {
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== expected.vault.toLowerCase()) continue;
    let decoded;
    try {
      decoded = decodeEventLog({
        abi: keeperVaultAbi,
        data: log.data,
        topics: log.topics as [`0x${string}`, ...`0x${string}`[]],
      });
    } catch {
      continue;
    }
    if (decoded.eventName !== "InheritanceDelivered") continue;
    const args = decoded.args as { triggeredBy: Address; beneficiary: Address; amount: bigint };
    if (args.triggeredBy.toLowerCase() !== expected.triggeredBy.toLowerCase()) {
      return { verified: false, reason: `triggeredBy ${args.triggeredBy} != keeper ${expected.triggeredBy}` };
    }
    if (expected.beneficiary && args.beneficiary.toLowerCase() !== expected.beneficiary.toLowerCase()) {
      return { verified: false, reason: `beneficiary ${args.beneficiary} != stored ${expected.beneficiary}` };
    }
    if (expected.amount !== undefined && args.amount !== expected.amount) {
      return { verified: false, reason: `amount ${args.amount} != vault balance ${expected.amount}` };
    }
    return { verified: true, amount: args.amount };
  }
  return { verified: false, reason: "no InheritanceDelivered log from the vault in the receipt" };
}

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
  /** Beneficiary balance captured just before submission (delta verification). */
  beneficiaryBalanceBefore?: string;
  /** Alert-once latch for the insufficient-funds state (reset on recovery). */
  insufficientAlerted?: boolean;
  /** Warn-once latch for the low-balance state (reset on recovery). */
  lowBalanceWarned?: boolean;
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
  /**
   * Safety margin applied to the L2+L1 fee estimate, in basis points.
   * Default 15_000 (1.5×). Milestone 9.1 / Finding 6.
   */
  feeSafetyMarginBps?: number;
  /**
   * Warn (once, until recovery) when the keeper balance falls below
   * required-fee × this multiplier while still being sufficient. Default 5.
   */
  lowBalanceWarningMultiplier?: number;
  /** Backoff after an insufficient-funds refusal. Default max(retryDelayMs, 300_000). */
  insufficientFundsRetryMs?: number;
  /**
   * How often the connected chain is re-verified after the first tick, in ms.
   * Default 60_000. Set 0 to re-verify on every tick. (Fixes the 7.6G
   * first-tick-only latch for long-running processes.)
   */
  chainRecheckMs?: number;
  /**
   * How many times the post-delivery beneficiary balance is re-read before
   * a delta mismatch is believed. Default 6. (Milestone 9.2.1: a single
   * immediate read can hit a lagging RPC view and report a stale balance
   * for a delivery that actually landed.)
   */
  balanceVerifyAttempts?: number;
  /** Delay between balance verification re-reads, in ms. Default 2_000. */
  balanceVerifyDelayMs?: number;
  /**
   * Fee estimator override (tests, alternative fee models). Default: L2 gas
   * via estimateContractGas × estimateFeesPerGas, plus the OP-Stack L1 data
   * fee via the GasPriceOracle (0 when unreadable, flagged via l1Known).
   */
  feeEstimator?: (args: { vault: Address }) => Promise<FeeEstimate>;
}

const DEFAULT_RETRY_DELAY_MS = 60_000;

/**
 * Backward window for the delivery-event search (Stage 1, 2026-12-03).
 * 50,000 blocks = 500 eth_getLogs requests at the 100-block RPC cap, about
 * 4 minutes at observed runner latency. The search only runs for a Claimable
 * vault with a 0 balance, which submits nothing either way, so stopping at
 * the window floor only affects the saved phase label ("empty" vs
 * "delivered") — and that phase is terminal, so later ticks skip the search.
 */
const DELIVERY_SEARCH_MAX_BLOCKS = 50_000n;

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
  private readonly feeSafetyMarginBps: number;
  private readonly lowBalanceWarningMultiplier: number;
  private readonly insufficientFundsRetryMs: number;
  private readonly chainRecheckMs: number;
  private readonly balanceVerifyAttempts: number;
  private readonly balanceVerifyDelayMs: number;
  private readonly feeEstimatorOverride?: KeeperConfig["feeEstimator"];
  private chainVerified = false;
  private lastChainCheckAt = 0;
  private l1UnknownWarned = false;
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
    this.feeSafetyMarginBps = config.feeSafetyMarginBps ?? 15_000;
    this.lowBalanceWarningMultiplier = config.lowBalanceWarningMultiplier ?? 5;
    this.insufficientFundsRetryMs =
      config.insufficientFundsRetryMs ?? Math.max(this.retryDelayMs, 300_000);
    this.chainRecheckMs = config.chainRecheckMs ?? 60_000;
    this.balanceVerifyAttempts = config.balanceVerifyAttempts ?? 6;
    this.balanceVerifyDelayMs = config.balanceVerifyDelayMs ?? 2_000;
    this.feeEstimatorOverride = config.feeEstimator;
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
    // other than the configured one, verified before any vault is touched —
    // and re-verified periodically (9.1), so an RPC that silently switches
    // networks mid-run is caught instead of latched forever.
    const due =
      !this.chainVerified ||
      this.chainRecheckMs === 0 ||
      this.now() - this.lastChainCheckAt >= this.chainRecheckMs;
    if (due) {
      const chainId = await this.publicClient.getChainId();
      if (chainId !== this.expectedChainId) {
        this.chainVerified = false;
        throw new Error(
          `Keeper chain guard: expected chain ${this.expectedChainId}, RPC reports ${chainId}; refusing to run`,
        );
      }
      this.chainVerified = true;
      this.lastChainCheckAt = this.now();
    }
    for (const vault of this.vaults) {
      try {
        await this.processVault(vault);
      } catch (err) {
        this.log("alert", `${vault}: unexpected keeper error: ${shortError(err)}`);
      }
    }
  }

  /**
   * Default fee estimator (Finding 6): L2 execution cost from
   * estimateContractGas × estimateFeesPerGas, PLUS the OP-Stack L1 data fee
   * read from the chain's GasPriceOracle via viem's estimateL1Fee. On chains
   * without the oracle (e.g. the local Hardhat network) the L1 leg resolves
   * to 0 with l1Known=false — the safety margin covers the difference there;
   * on X Layer the oracle exists and the fee is real.
   */
  private async estimateDeliveryFee(vault: Address): Promise<FeeEstimate> {
    if (this.feeEstimatorOverride) return this.feeEstimatorOverride({ vault });
    const gasEstimate = await this.publicClient.estimateContractGas({
      address: vault,
      abi: keeperVaultAbi,
      functionName: "executeClaim",
      account: this.keeperAddress,
    });
    let feePerGas: bigint;
    try {
      const fees = await this.publicClient.estimateFeesPerGas();
      feePerGas = fees.maxFeePerGas ?? fees.gasPrice ?? (await this.publicClient.getGasPrice());
    } catch {
      feePerGas = await this.publicClient.getGasPrice();
    }
    const l2CostWei = gasEstimate * feePerGas;
    let l1FeeWei = 0n;
    let l1Known = true;
    try {
      l1FeeWei = await estimateL1Fee(this.publicClient as never, {
        account: this.keeperAddress,
        to: vault,
        data: encodeFunctionData({ abi: keeperVaultAbi, functionName: "executeClaim" }),
        gas: gasEstimate,
        maxFeePerGas: feePerGas,
      } as never);
    } catch {
      l1Known = false;
      if (!this.l1UnknownWarned) {
        this.l1UnknownWarned = true;
        this.log(
          "warn",
          "L1 fee oracle unreadable on this chain; proceeding on L2 estimate + safety margin only",
        );
      }
    }
    return { gasEstimate, l2CostWei, l1FeeWei, l1Known };
  }

  /**
   * Re-read the beneficiary balance until the expected delivery delta is
   * observed or the attempt budget runs out (Milestone 9.2.1).
   *
   * Why: on the first live delivery (Milestone 9.2) the receipt and the
   * InheritanceDelivered event verified, but the single immediate
   * eth_getBalance read hit a lagging RPC view and returned the
   * pre-delivery balance — a successful delivery was recorded as
   * VERIFICATION_FAILED. A read pinned to the receipt's block is
   * deterministic (at that block the delivery has happened), so it is
   * tried first; if the node cannot serve that block yet, fall back to a
   * head read in the same attempt. A mismatch is only believed after the
   * full attempt budget is exhausted.
   */
  private async awaitBeneficiaryDelta(args: {
    vault: Address;
    beneficiary: Address;
    beforeWei: bigint;
    expectedDelta: bigint;
    receiptBlock?: bigint;
  }): Promise<{ matched: boolean; observedDelta: bigint }> {
    let observedDelta = 0n;
    for (let attempt = 1; attempt <= this.balanceVerifyAttempts; attempt++) {
      let after: bigint | undefined;
      if (args.receiptBlock !== undefined) {
        try {
          after = await this.publicClient.getBalance({
            address: args.beneficiary,
            blockNumber: args.receiptBlock,
          });
        } catch {
          after = undefined; // node has not served that block yet; try head
        }
      }
      if (after === undefined) {
        try {
          after = await this.publicClient.getBalance({ address: args.beneficiary });
        } catch {
          after = undefined;
        }
      }
      if (after !== undefined) {
        observedDelta = after - args.beforeWei;
        if (observedDelta === args.expectedDelta) {
          if (attempt > 1) {
            this.log(
              "info",
              `${args.vault}: beneficiary balance delta confirmed on read ${attempt} (earlier reads were stale)`,
            );
          }
          return { matched: true, observedDelta };
        }
      }
      if (attempt < this.balanceVerifyAttempts && this.balanceVerifyDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.balanceVerifyDelayMs));
      }
    }
    return { matched: false, observedDelta };
  }

  /** Search the vault's own logs for a delivery event (restart forensics). */
  private async searchDeliveryEvent(
    vault: Address,
  ): Promise<{ triggeredBy: Address; beneficiary: Address; amount: bigint } | null> {
    try {
      // Scan backwards in 100-block chunks and return the latest event: the
      // X Layer testnet RPC rejects eth_getLogs ranges above 100 blocks, so
      // a single from-block-0 request would always fail there. Deliveries
      // are rare, so the backward scan normally exits on a recent chunk.
      //
      // BOUNDED window (Stage 1, 2026-12-03): the scan used to run back to
      // block 0, one request per 100 blocks, and its cost grows with the
      // chain. With the delivery event ~347k blocks behind the head, the
      // search alone took ~29 min and pushed GitHub Actions runs past the
      // 30-minute timeout, cancelling the job before the state cache could
      // save — so every dispatch cold-scanned from the floor again. The bound
      // is safe: this search only runs for a Claimable vault with a 0 balance,
      // which submits nothing either way, so stopping early only labels the
      // vault "empty" instead of "delivered". That phase is terminal and
      // later ticks skip the search entirely.
      const head = await this.publicClient.getBlockNumber();
      const CHUNK = 100n;
      const floor =
        head > DELIVERY_SEARCH_MAX_BLOCKS ? head - DELIVERY_SEARCH_MAX_BLOCKS : 0n;
      for (let end = head; end > floor; end -= CHUNK) {
        const from = end - CHUNK + 1n > floor ? end - CHUNK + 1n : floor;
        const logs = (await this.publicClient.getLogs({
          address: vault,
          event: {
            type: "event",
            name: "InheritanceDelivered",
            inputs: [
              { name: "triggeredBy", type: "address", indexed: true },
              { name: "beneficiary", type: "address", indexed: true },
              { name: "amount", type: "uint256", indexed: false },
            ],
          } as never,
          fromBlock: from,
          toBlock: end,
        })) as unknown as {
          args: { triggeredBy: Address; beneficiary: Address; amount: bigint };
        }[];
        if (logs.length > 0) return logs[logs.length - 1]!.args;
        if (from === 0n) break;
      }
      return null;
    } catch {
      return null;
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
      // A Claimable, empty vault may have been delivered already (by this
      // keeper before a crash, or by anyone's trigger). Check the delivery
      // event before labelling it merely empty.
      const delivered = await this.searchDeliveryEvent(vault);
      if (delivered) {
        st.phase = "delivered";
        st.deliveredAmount = delivered.amount.toString();
        this.log(
          "info",
          `${vault}: Claimable and empty; InheritanceDelivered found (triggeredBy ${delivered.triggeredBy}, amount ${delivered.amount} wei) — marked delivered`,
        );
      } else {
        st.phase = "empty";
        this.log("info", `${vault}: Claimable but empty; nothing to deliver`);
      }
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

    // 4) Keeper fee pre-check (Finding 6, Milestone 9.1): the estimate now
    //    covers L2 execution gas AND the X Layer L1 data fee, scaled by the
    //    configured safety margin. Estimation failure means delivery would
    //    revert (e.g. a beneficiary that rejects OKB): record and back off;
    //    funds stay in the vault.
    let fee: FeeEstimate;
    try {
      fee = await this.estimateDeliveryFee(vault);
    } catch (err) {
      this.recordFailure(st, err);
      this.log(
        "alert",
        `${vault}: delivery would fail (${st.lastError}); funds remain in the vault, will retry after backoff`,
      );
      this.saveState();
      return;
    }
    const requiredWei = combineFeeEstimate(fee.l2CostWei, fee.l1FeeWei, this.feeSafetyMarginBps);

    const keeperBalance = await this.publicClient.getBalance({
      address: this.keeperAddress,
    });
    if (keeperBalance < requiredWei) {
      // Insufficient funds: alert ONCE per episode, back off on the longer
      // insufficient-funds interval, and never attempt the delivery.
      st.lastError = "INSUFFICIENT_KEEPER_FUNDS";
      st.nextRetryAt = this.now() + this.insufficientFundsRetryMs;
      st.updatedAt = this.now();
      if (!st.insufficientAlerted) {
        st.insufficientAlerted = true;
        this.log(
          "alert",
          `${vault}: INSUFFICIENT_KEEPER_FUNDS — keeper ${this.keeperAddress} holds ${keeperBalance} wei, needs ~${requiredWei} wei (L2 ${fee.l2CostWei} + L1 ${fee.l1FeeWei}, margin ${this.feeSafetyMarginBps}bps); delivery not attempted`,
        );
      }
      this.saveState();
      return;
    }
    if (st.insufficientAlerted) {
      delete st.insufficientAlerted;
      this.log("info", `${vault}: keeper funds recovered (${keeperBalance} wei); resuming delivery watch`);
    }
    if (keeperBalance < requiredWei * BigInt(this.lowBalanceWarningMultiplier)) {
      if (!st.lowBalanceWarned) {
        st.lowBalanceWarned = true;
        this.log(
          "warn",
          `${vault}: LOW_KEEPER_BALANCE — keeper holds ${keeperBalance} wei, below ${this.lowBalanceWarningMultiplier}× the per-delivery requirement (~${requiredWei} wei); top up the keeper wallet soon`,
        );
      }
    } else if (st.lowBalanceWarned) {
      delete st.lowBalanceWarned;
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

    // Capture the beneficiary balance BEFORE submitting, so the post-receipt
    // delta check compares against a true pre-delivery value (the capture
    // must not race the transaction mining).
    const beneficiaryBalanceBefore = await this.publicClient.getBalance({
      address: beneficiary,
    });

    // 6) Submit with an explicit pending nonce, and persist the submission
    //    BEFORE waiting for confirmation — a crash here is recoverable.
    let hash: Hash;
    try {
      const nonce = await this.publicClient.getTransactionCount({
        address: this.keeperAddress,
        blockTag: "pending",
      });
      // Force the wallet client's LOCAL account as the signer. The simulated
      // request carries the keeper ADDRESS (a string), which viem resolves
      // as a JSON-RPC account and submits via eth_sendTransaction — asking
      // the node to sign. Public RPCs expose no unlocked accounts ("The
      // method eth_sendTransaction does not exist / is not available"), so
      // the spread request must not be allowed to override the local signer:
      // with the account object, viem signs locally and broadcasts
      // eth_sendRawTransaction.
      hash = await this.walletClient.writeContract({
        ...request,
        account: this.walletClient.account!,
        nonce,
      });
    } catch (err) {
      this.recordFailure(st, err);
      this.log(
        "alert",
        `${vault}: submission failed (${st.lastError}); will re-sync nonce and retry after backoff`,
      );
      this.saveState();
      return;
    }

    // Persisted with the submission so verification survives a crash.
    st.beneficiaryBalanceBefore = beneficiaryBalanceBefore.toString();

    st.phase = "submitted";
    st.txHash = hash;
    st.attempts += 1;
    st.updatedAt = this.now();
    delete st.nextRetryAt;
    delete st.lastError;
    delete st.unknownTicks;
    this.saveState();
    this.log("info", `${vault}: delivery submitted as ${hash} (beneficiary ${beneficiary})`);

    // 7) Confirm AND verify (9.1): a successful receipt is necessary but not
    //    sufficient. The vault must have emitted InheritanceDelivered naming
    //    this keeper as trigger and the stored beneficiary, for exactly the
    //    pre-delivery vault balance, and the beneficiary's balance must have
    //    increased by exactly that amount. Any mismatch → NOT delivered.
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status === "success") {
      const check = verifyDeliveryFromReceipt(receipt, {
        vault,
        triggeredBy: this.keeperAddress,
        beneficiary,
        amount: balance,
      });
      let deltaFailure: string | undefined;
      if (check.verified && st.beneficiaryBalanceBefore !== undefined) {
        // 9.2.1: never trust a single immediate balance read — RPC views
        // lag. Re-read (block-pinned first) until the delta materializes
        // or the attempt budget is exhausted.
        const delta = await this.awaitBeneficiaryDelta({
          vault,
          beneficiary,
          beforeWei: BigInt(st.beneficiaryBalanceBefore),
          expectedDelta: balance,
          receiptBlock: receipt.blockNumber,
        });
        if (!delta.matched) {
          deltaFailure = `beneficiary balance delta ${delta.observedDelta} wei != delivered amount ${balance} wei (after ${this.balanceVerifyAttempts} verification reads)`;
        }
      }
      if (check.verified && !deltaFailure) {
        st.phase = "delivered";
        st.deliveredAmount = balance.toString();
        delete st.beneficiaryBalanceBefore;
        this.log(
          "info",
          `${vault}: delivered and VERIFIED ${balance} wei to beneficiary ${beneficiary} in ${hash} (event + balance delta checked)`,
        );
      } else {
        const reason = !check.verified ? check.reason : deltaFailure;
        st.phase = "watching";
        delete st.txHash;
        st.lastError = `VERIFICATION_FAILED: ${reason}`;
        st.nextRetryAt = this.now() + this.retryDelayMs;
        this.log(
          "alert",
          `${vault}: delivery tx ${hash} succeeded on-chain but VERIFICATION FAILED (${reason}); NOT marking delivered — will re-evaluate (vault state is re-read next tick)`,
        );
      }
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
    let unverifiedSuccess = false;
    let receipt;
    try {
      receipt = await this.publicClient.getTransactionReceipt({ hash });
    } catch {
      receipt = null; // not mined yet, or unknown
    }

    if (receipt?.status === "success") {
      // Verify the delivery event in the recovered receipt before trusting
      // it (9.1). Amount/beneficiary-delta cannot be re-derived after a
      // restart, so the event check (trigger + beneficiary, when known) is
      // the gate; a failed check falls through to the balance/event-search
      // reconciliation below instead of marking delivered blindly.
      const check = verifyDeliveryFromReceipt(receipt, {
        vault,
        triggeredBy: this.keeperAddress,
        beneficiary: st.beneficiary,
      });
      if (check.verified) {
        st.phase = "delivered";
        st.deliveredAmount = check.amount?.toString();
        delete st.unknownTicks;
        delete st.beneficiaryBalanceBefore;
        st.updatedAt = this.now();
        this.saveState();
        this.log(
          "info",
          `${vault}: reconciled submitted tx ${hash} as delivered after restart (event verified)`,
        );
        return true;
      }
      this.log(
        "alert",
        `${vault}: submitted tx ${hash} succeeded but its delivery event did not verify (${check.reason}); falling back to state reconciliation`,
      );
      // Fall through to the state reconciliation below, skipping the
      // "still pending" check: this tx IS mined, so waiting would wedge.
      unverifiedSuccess = true;
    }
    if (receipt?.status === "reverted") {
      this.recordFailure(st, new Error(`transaction ${hash} reverted on-chain`));
      this.saveState();
      this.log("alert", `${vault}: reconciled submitted tx ${hash} as reverted; backing off`);
      return true;
    }

    // No (usable) receipt: is the transaction still known to the node?
    let known = false;
    if (!unverifiedSuccess) {
      try {
        const tx = await this.publicClient.getTransaction({ hash });
        known = tx !== null;
      } catch {
        known = false;
      }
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
