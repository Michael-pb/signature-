"use client";

import { useEffect, useState } from "react";
import type { Address } from "viem";
import { isAddress } from "viem";
import { useAccount } from "wagmi";

import { useVaultDetails, useVaultTransactions, VaultStatus } from "../../lib/hooks/use-vault-contract";
import { useTapeOutVerifier } from "../../lib/hooks/use-tapeout-verifier";
import { formatDuration, formatOkb, formatTimestamp, shortenAddress } from "../../lib/utils";
import { xLayerTestnet } from "../../lib/xlayer-testnet";

interface VaultCardProps {
  vaultAddress: Address;
  onRefreshNeeded?: () => void;
  /**
   * "automatic" (v2, default): permissionless executeClaim() delivery to the
   * stored beneficiary. "legacy" (v1): the original beneficiary-only manual
   * claim(recipient) flow, kept for vaults created by the v1 factory.
   */
  deliveryMode?: "automatic" | "legacy";
}

export function VaultCard({ vaultAddress, onRefreshNeeded, deliveryMode = "automatic" }: VaultCardProps) {
  const isLegacy = deliveryMode === "legacy";
  const { address: connectedAddress } = useAccount();
  const vault = useVaultDetails(vaultAddress);
  const verifier = useTapeOutVerifier(vaultAddress);
  const {
    checkIn,
    deposit,
    withdraw,
    setBeneficiary,
    executeClaim,
    claimLegacy,
    isWritePending,
    isConfirming,
    isConfirmed,
    txHash,
    error: actionError,
    reset: resetTx,
  } = useVaultTransactions();

  // Local clock for live countdown updates every second
  const [currentSeconds, setCurrentSeconds] = useState<bigint>(BigInt(Math.floor(Date.now() / 1000)));

  // Action form state
  const [activeAction, setActiveAction] = useState<"deposit" | "withdraw" | "beneficiary" | "claim" | null>(null);
  const [depositAmount, setDepositAmount] = useState("");
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [newBeneficiary, setNewBeneficiary] = useState("");
  const [claimRecipient, setClaimRecipient] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  // Update clock every second
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentSeconds(BigInt(Math.floor(Date.now() / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // When a transaction confirms, refresh vault details and clear form
  useEffect(() => {
    if (isConfirmed) {
      vault.refetch();
      if (onRefreshNeeded) onRefreshNeeded();
      const timer = setTimeout(() => {
        resetTx();
        setActiveAction(null);
        setDepositAmount("");
        setWithdrawAmount("");
        setNewBeneficiary("");
        setClaimRecipient("");
      }, 4000);
      return () => clearTimeout(timer);
    }
  }, [isConfirmed]);

  const isOwner = Boolean(
    connectedAddress &&
    vault.owner &&
    connectedAddress.toLowerCase() === vault.owner.toLowerCase()
  );

  const isBeneficiary = Boolean(
    connectedAddress &&
    vault.beneficiary &&
    connectedAddress.toLowerCase() === vault.beneficiary.toLowerCase()
  );

  const explorerUrl = xLayerTestnet.blockExplorers?.default?.url;

  // Determine current authoritative status
  const status = vault.status ?? VaultStatus.Active;
  const isActionSubmitting = isWritePending || isConfirming;

  // Calculate live countdown based on on-chain deadlines
  let countdownLabel = "";
  let countdownBadgeClass = "";
  if (status === VaultStatus.Active && vault.checkInDeadline) {
    const diff = vault.checkInDeadline - currentSeconds;
    if (diff > BigInt(0)) {
      countdownLabel = `Check-in due in: ${formatDuration(diff)}`;
      countdownBadgeClass = "sig-badge-mint";
    } else {
      countdownLabel = "Check-in window elapsed · Entering Grace Period";
      countdownBadgeClass = "sig-badge-grace";
    }
  } else if (status === VaultStatus.Grace && vault.graceDeadline) {
    const diff = vault.graceDeadline - currentSeconds;
    if (diff > BigInt(0)) {
      countdownLabel = `Grace period ends in: ${formatDuration(diff)}`;
      countdownBadgeClass = "sig-badge-grace";
    } else {
      countdownLabel = "Grace period elapsed · Becoming Claimable";
      countdownBadgeClass = "sig-badge-claimable";
    }
  } else if (status === VaultStatus.Claimable) {
    countdownLabel = isLegacy
      ? "Deadlines elapsed · Available for Beneficiary Claim"
      : "Deadlines elapsed · Ready for automatic delivery to the beneficiary";
    countdownBadgeClass = "sig-badge-claimable";
  }

  // Action Handlers
  const handleCheckIn = async () => {
    setFormError(null);
    try {
      await checkIn(vaultAddress);
    } catch {
      // Error handled by useVaultTransactions
    }
  };

  const handleDepositSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!depositAmount || parseFloat(depositAmount) <= 0) {
      setFormError("Enter a valid deposit amount greater than 0 OKB.");
      return;
    }
    try {
      await deposit(vaultAddress, depositAmount);
    } catch {
      // Error in state
    }
  };

  const handleWithdrawSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!withdrawAmount || parseFloat(withdrawAmount) <= 0) {
      setFormError("Enter a valid withdrawal amount greater than 0 OKB.");
      return;
    }
    try {
      await withdraw(vaultAddress, withdrawAmount);
    } catch {
      // Error in state
    }
  };

  const handleSetBeneficiarySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const addr = newBeneficiary.trim();
    if (!isAddress(addr)) {
      setFormError("Enter a valid Ethereum/X Layer address.");
      return;
    }
    if (connectedAddress && addr.toLowerCase() === connectedAddress.toLowerCase()) {
      setFormError("Beneficiary cannot be the owner.");
      return;
    }
    try {
      await setBeneficiary(vaultAddress, addr as Address);
    } catch {
      // Error in state
    }
  };

  // Legacy v1 only: beneficiary claims to a chosen recipient.
  const handleClaimSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const recipient = claimRecipient.trim() || connectedAddress;
    if (!recipient || !isAddress(recipient)) {
      setFormError("Enter a valid recipient address.");
      return;
    }
    try {
      await claimLegacy(vaultAddress, recipient as Address);
    } catch {
      // Error in state
    }
  };

  // v2: permissionless delivery trigger. No recipient is ever supplied —
  // the contract pays the stored beneficiary; the caller only pays gas.
  const handleExecuteClaimSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    try {
      await executeClaim(vaultAddress);
    } catch {
      // Error in state
    }
  };

  return (
    <div className="sig-vault-card">
      {/* Header Row: Vault Address & Status Badge */}
      <div className="sig-vault-card-header">
        <div className="sig-vault-id-col">
          <span className="sig-vault-tag">Contingency Vault</span>
          <span className="sig-vault-tag">
            {isLegacy ? "Legacy v1 · Manual Claim" : "Automatic Delivery · v2"}
          </span>
          {explorerUrl ? (
            <a
              href={`${explorerUrl}/address/${vaultAddress}`}
              target="_blank"
              rel="noopener noreferrer"
              className="sig-mono sig-vault-address-link"
              title={vaultAddress}
            >
              {shortenAddress(vaultAddress, 6)} ↗
            </a>
          ) : (
            <span className="sig-mono sig-vault-address-link" title={vaultAddress}>
              {shortenAddress(vaultAddress, 6)}
            </span>
          )}
        </div>

        <div className="sig-vault-status-wrap">
          {status === VaultStatus.Active && (
            <span className="sig-badge sig-badge-active">
              <span className="dot dot-active" aria-hidden="true" />
              Active
            </span>
          )}
          {status === VaultStatus.Grace && (
            <span className="sig-badge sig-badge-grace">
              <span className="dot dot-grace" aria-hidden="true" />
              Grace Period
            </span>
          )}
          {status === VaultStatus.Claimable && (
            <span className="sig-badge sig-badge-claimable">
              <span className="dot dot-claimable" aria-hidden="true" />
              Claimable
            </span>
          )}
        </div>
      </div>

      {/* Primary Balance Section */}
      <div className="sig-vault-balance-section">
        <span className="sig-vault-balance-label">Secured Balance</span>
        <div className="sig-vault-balance-val">
          {vault.balance !== undefined ? formatOkb(vault.balance) : "— OKB"}
        </div>
      </div>

      {/* Countdown Timer Banner */}
      {countdownLabel && (
        <div className={`sig-vault-countdown-banner ${countdownBadgeClass}`}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
          <span>{countdownLabel}</span>
        </div>
      )}

      {/* Vault Parameter Metrics Grid */}
      <div className="sig-vault-metrics-grid">
        <div className="sig-vault-metric-item">
          <span className="sig-metric-label">Designated Beneficiary</span>
          <span className="sig-mono sig-metric-value" title={vault.beneficiary}>
            {vault.beneficiary ? shortenAddress(vault.beneficiary, 5) : "—"}
            {isBeneficiary && <span className="sig-role-tag">You</span>}
          </span>
        </div>

        <div className="sig-vault-metric-item">
          <span className="sig-metric-label">Last Check-In</span>
          <span className="sig-metric-value">{formatTimestamp(vault.lastCheckIn)}</span>
        </div>

        <div className="sig-vault-metric-item">
          <span className="sig-metric-label">Inactivity Threshold</span>
          <span className="sig-metric-value">
            {vault.inactivityPeriod !== undefined ? formatDuration(vault.inactivityPeriod) : "—"}
          </span>
        </div>

        <div className="sig-vault-metric-item">
          <span className="sig-metric-label">Grace Recovery Window</span>
          <span className="sig-metric-value">
            {vault.gracePeriod !== undefined ? formatDuration(vault.gracePeriod) : "—"}
          </span>
        </div>
      </div>

      {/* TapeOut Verification Observer Section */}
      <div className="sig-vault-verifier-box">
        <div className="sig-vault-verifier-header">
          <div className="sig-vault-verifier-title-wrap">
            <span className="sig-vault-verifier-title">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="4" y="4" width="16" height="16" rx="2" />
                <path d="M9 9h6v6H9z" />
                <path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3" />
              </svg>
              TapeOut Logic Engine (TAP-02)
            </span>
            <span className="sig-vault-verifier-sub">2,257 NAND Gates · Pure Combinational Circuit</span>
          </div>

          <div className={`sig-verifier-badge sig-verifier-${verifier.state.toLowerCase()}`}>
            <span className={`verifier-dot verifier-dot-${verifier.state.toLowerCase()}`} />
            <span>{verifier.statusBadgeText}</span>
          </div>
        </div>

        <div className="sig-vault-verifier-body">
          <div className="sig-verifier-meta-row">
            <span className="sig-verifier-meta-label">Canonical Netlist Hash (Keccak-256)</span>
            <span className="sig-mono sig-verifier-meta-val" title={verifier.netlistHashKeccak}>
              {shortenAddress(verifier.netlistHashKeccak as Address, 8)}
            </span>
          </div>

          <div className="sig-verifier-meta-row">
            <span className="sig-verifier-meta-label">Block-Pinned Verification</span>
            <span className="sig-mono sig-verifier-meta-val">
              {verifier.pinnedBlockNumber !== undefined ? (
                `Block #${verifier.pinnedBlockNumber.toString()} (${formatTimestamp(verifier.pinnedTimestamp)})`
              ) : (
                "Evaluating…"
              )}
            </span>
          </div>

          <div className="sig-verifier-meta-row">
            <span className="sig-verifier-meta-label">Hardware Circuit State</span>
            <span className="sig-mono sig-verifier-meta-val">
              {verifier.tapeoutStatusLabel}{" "}
              {verifier.tapeoutStatusByte !== undefined ? `(0x0${verifier.tapeoutStatusByte.toString(16)})` : ""}
              {" · "}
              Solidity Authoritative: {status === VaultStatus.Active ? "Active" : status === VaultStatus.Grace ? "Grace" : "Claimable"} ({status})
            </span>
          </div>

          <span className="sig-verifier-notice">
            Solidity remains 100% authoritative for balance custody and deliveries. TapeOut is an independent observer.
          </span>
        </div>
      </div>

      {/* Transaction Feedback Notification */}
      {(actionError || formError) && (
        <div className="sig-card-alert sig-card-alert-error" role="alert">
          <span>{formError || actionError}</span>
        </div>
      )}

      {isConfirmed && (
        <div className="sig-card-alert sig-card-alert-success" role="status">
          <span>Transaction confirmed on-chain! Vault updated.</span>
          {txHash && explorerUrl && (
            <a
              href={`${explorerUrl}/tx/${txHash}`}
              target="_blank"
              rel="noopener noreferrer"
              className="sig-tx-link"
            >
              View TX ↗
            </a>
          )}
        </div>
      )}

      {isActionSubmitting && (
        <div className="sig-card-alert sig-card-alert-pending" role="status">
          <div className="sig-spinner-sm" aria-hidden="true" />
          <span>
            {isWritePending
              ? "Awaiting wallet signature…"
              : `Confirming transaction on-chain… ${txHash ? `(${shortenAddress(txHash)})` : ""}`}
          </span>
        </div>
      )}

      {/* Interactive Action Drawer for Sub-Actions */}
      {activeAction === "deposit" && (
        <form onSubmit={handleDepositSubmit} className="sig-vault-action-drawer">
          <div className="sig-drawer-header">
            <span className="sig-drawer-title">Deposit Native OKB</span>
            <button type="button" className="sig-drawer-close" onClick={() => setActiveAction(null)}>✕</button>
          </div>
          <div className="sig-drawer-body">
            <input
              type="text"
              placeholder="Amount in OKB (e.g. 0.1)"
              value={depositAmount}
              onChange={(e) => setDepositAmount(e.target.value)}
              disabled={isActionSubmitting}
              className="sig-form-input sig-mono"
              autoFocus
            />
            <div className="sig-drawer-actions">
              <button
                type="submit"
                disabled={isActionSubmitting}
                className="sig-btn sig-btn-primary sig-btn-sm"
              >
                Confirm Deposit
              </button>
            </div>
          </div>
        </form>
      )}

      {activeAction === "withdraw" && (
        <form onSubmit={handleWithdrawSubmit} className="sig-vault-action-drawer">
          <div className="sig-drawer-header">
            <span className="sig-drawer-title">Withdraw OKB</span>
            <button type="button" className="sig-drawer-close" onClick={() => setActiveAction(null)}>✕</button>
          </div>
          <div className="sig-drawer-body">
            <input
              type="text"
              placeholder="Amount in OKB to withdraw"
              value={withdrawAmount}
              onChange={(e) => setWithdrawAmount(e.target.value)}
              disabled={isActionSubmitting}
              className="sig-form-input sig-mono"
              autoFocus
            />
            <span className="sig-form-help">Available: {vault.balance !== undefined ? formatOkb(vault.balance) : "0 OKB"}</span>
            <div className="sig-drawer-actions">
              <button
                type="submit"
                disabled={isActionSubmitting}
                className="sig-btn sig-btn-primary sig-btn-sm"
              >
                Confirm Withdrawal
              </button>
            </div>
          </div>
        </form>
      )}

      {activeAction === "beneficiary" && (
        <form onSubmit={handleSetBeneficiarySubmit} className="sig-vault-action-drawer">
          <div className="sig-drawer-header">
            <span className="sig-drawer-title">Update Designated Beneficiary</span>
            <button type="button" className="sig-drawer-close" onClick={() => setActiveAction(null)}>✕</button>
          </div>
          <div className="sig-drawer-body">
            <input
              type="text"
              placeholder="New beneficiary address (0x...)"
              value={newBeneficiary}
              onChange={(e) => setNewBeneficiary(e.target.value)}
              disabled={isActionSubmitting}
              className="sig-form-input sig-mono"
              autoFocus
            />
            <span className="sig-form-help">Can only be updated while the vault is in the Active state.</span>
            <div className="sig-drawer-actions">
              <button
                type="submit"
                disabled={isActionSubmitting}
                className="sig-btn sig-btn-primary sig-btn-sm"
              >
                Save Beneficiary
              </button>
            </div>
          </div>
        </form>
      )}

      {!isLegacy && activeAction === "claim" && (
        <form onSubmit={handleExecuteClaimSubmit} className="sig-vault-action-drawer">
          <div className="sig-drawer-header">
            <span className="sig-drawer-title">Automatic Delivery to Beneficiary</span>
            <button type="button" className="sig-drawer-close" onClick={() => setActiveAction(null)}>✕</button>
          </div>
          <div className="sig-drawer-body">
            <span className="sig-form-help" style={{ marginBottom: "0.5rem", display: "block" }}>
              This vault pays its full balance ({vault.balance !== undefined ? formatOkb(vault.balance) : "0 OKB"}) to the
              stored beneficiary below. The recipient is fixed by the contract and cannot be changed by the caller.
              Anyone may trigger the delivery — you only pay the transaction gas. The beneficiary receives the funds
              without submitting a transaction or paying gas.
            </span>
            <span className="sig-form-help" style={{ marginBottom: "0.5rem", display: "block" }}>
              Beneficiary: <span className="sig-mono">{vault.beneficiary ?? "—"}</span>
              {isBeneficiary && <span className="sig-role-tag">You</span>}
            </span>
            <span className="sig-form-help" style={{ marginBottom: "0.5rem", display: "block" }}>
              Delivery goes to this exact address and cannot be redirected. If this address cannot
              receive OKB, the delivery will fail and the balance stays in the vault.
            </span>
            <div className="sig-drawer-actions">
              <button
                type="submit"
                disabled={isActionSubmitting}
                className="sig-btn sig-btn-claim sig-btn-sm"
              >
                Trigger Delivery
              </button>
            </div>
          </div>
        </form>
      )}

      {isLegacy && activeAction === "claim" && (
        <form onSubmit={handleClaimSubmit} className="sig-vault-action-drawer">
          <div className="sig-drawer-header">
            <span className="sig-drawer-title">Claim Vault Balance (Beneficiary Payout) — Legacy v1</span>
            <button type="button" className="sig-drawer-close" onClick={() => setActiveAction(null)}>✕</button>
          </div>
          <div className="sig-drawer-body">
            <span className="sig-form-help" style={{ marginBottom: "0.5rem", display: "block" }}>
              As the designated beneficiary, you are authorized to claim the entire secured balance ({vault.balance !== undefined ? formatOkb(vault.balance) : "0 OKB"}). You may receive the payout in your connected wallet or specify a separate recipient address below.
            </span>
            <input
              type="text"
              placeholder="Recipient address (leave empty for your wallet)"
              value={claimRecipient}
              onChange={(e) => setClaimRecipient(e.target.value)}
              disabled={isActionSubmitting}
              className="sig-form-input sig-mono"
            />
            <div className="sig-drawer-actions">
              <button
                type="submit"
                disabled={isActionSubmitting}
                className="sig-btn sig-btn-claim sig-btn-sm"
              >
                Execute Payout Claim
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Action Button Bar */}
      <div className="sig-vault-card-actions">
        {isOwner && (
          <>
            <button
              type="button"
              className="sig-btn sig-btn-primary sig-btn-sm"
              disabled={isActionSubmitting || status === VaultStatus.Claimable}
              onClick={handleCheckIn}
              title="Reset the inactivity timer by submitting an on-chain check-in"
            >
              Check In
            </button>

            <button
              type="button"
              className={`sig-btn sig-btn-secondary sig-btn-sm ${activeAction === "deposit" ? "sig-btn-active" : ""}`}
              disabled={isActionSubmitting || status === VaultStatus.Claimable}
              onClick={() => setActiveAction(activeAction === "deposit" ? null : "deposit")}
            >
              Deposit
            </button>

            <button
              type="button"
              className={`sig-btn sig-btn-secondary sig-btn-sm ${activeAction === "withdraw" ? "sig-btn-active" : ""}`}
              disabled={isActionSubmitting || status === VaultStatus.Claimable || (vault.balance ?? BigInt(0)) <= BigInt(0)}
              onClick={() => setActiveAction(activeAction === "withdraw" ? null : "withdraw")}
            >
              Withdraw
            </button>

            {status === VaultStatus.Active && (
              <button
                type="button"
                className={`sig-btn sig-btn-secondary sig-btn-sm ${activeAction === "beneficiary" ? "sig-btn-active" : ""}`}
                disabled={isActionSubmitting}
                onClick={() => setActiveAction(activeAction === "beneficiary" ? null : "beneficiary")}
              >
                Change Beneficiary
              </button>
            )}
          </>
        )}

        {isLegacy && isBeneficiary && status === VaultStatus.Claimable && (
          <button
            type="button"
            className="sig-btn sig-btn-claim sig-btn-sm"
            disabled={isActionSubmitting || (vault.balance ?? BigInt(0)) <= BigInt(0)}
            onClick={() => setActiveAction(activeAction === "claim" ? null : "claim")}
          >
            Claim Funds ({vault.balance !== undefined ? formatOkb(vault.balance) : "0 OKB"})
          </button>
        )}

        {!isLegacy && status === VaultStatus.Claimable && (
          connectedAddress ? (
            <button
              type="button"
              className="sig-btn sig-btn-claim sig-btn-sm"
              disabled={isActionSubmitting || (vault.balance ?? BigInt(0)) <= BigInt(0)}
              onClick={() => setActiveAction(activeAction === "claim" ? null : "claim")}
              title="Trigger delivery of the full balance to the stored beneficiary. You pay only the gas; the recipient is fixed by the contract."
            >
              Trigger Delivery ({vault.balance !== undefined ? formatOkb(vault.balance) : "0 OKB"})
            </button>
          ) : (
            <span className="sig-observer-note">Connect any wallet to trigger delivery to the beneficiary</span>
          )
        )}

        {!isOwner && !isBeneficiary && (isLegacy || status !== VaultStatus.Claimable) && (
          <span className="sig-observer-note">Viewing as observer (read-only)</span>
        )}
      </div>
    </div>
  );
}
