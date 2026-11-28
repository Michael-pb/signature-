"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Address } from "viem";
import { isAddress } from "viem";
import { useAccount, useChainId } from "wagmi";

import { useVaultTransactions } from "../../lib/hooks/use-vault-contract";
import { formatDuration, shortenAddress } from "../../lib/utils";
import { xLayerTestnet } from "../../lib/xlayer-testnet";
import { VAULT_CONSTANTS, getCreationFactory, type VaultDeliveryMode } from "../../lib/contracts/config";

interface CreateVaultModalProps {
  isOpen: boolean;
  onClose: () => void;
  onVaultCreated?: () => void;
}

const INACTIVITY_PRESETS = [
  { label: "10 Minutes", seconds: BigInt(600) },
  { label: "1 Hour", seconds: BigInt(3600) },
  { label: "1 Day", seconds: BigInt(86400) },
  { label: "30 Days", seconds: BigInt(2592000) },
  { label: "1 Year", seconds: BigInt(31536000) },
];

const GRACE_PRESETS = [
  { label: "5 Minutes", seconds: BigInt(300) },
  { label: "15 Minutes", seconds: BigInt(900) },
  { label: "1 Hour", seconds: BigInt(3600) },
  { label: "1 Day", seconds: BigInt(86400) },
];

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export function CreateVaultModal({ isOpen, onClose, onVaultCreated }: CreateVaultModalProps) {
  const { address: connectedAddress } = useAccount();
  const {
    createVault,
    isWritePending,
    isConfirming,
    isConfirmed,
    txHash,
    error: txError,
    reset: resetTx,
  } = useVaultTransactions();

  const [beneficiary, setBeneficiary] = useState("");
  const [inactivityPeriod, setInactivityPeriod] = useState<bigint>(BigInt(86400)); // Default 1 day
  const [gracePeriod, setGracePeriod] = useState<bigint>(BigInt(3600)); // Default 1 hour
  const [isCustomInactivity, setIsCustomInactivity] = useState(false);
  const [customInactivityDays, setCustomInactivityDays] = useState("");
  const [isCustomGrace, setIsCustomGrace] = useState(false);
  const [customGraceHours, setCustomGraceHours] = useState("");
  const [initialDeposit, setInitialDeposit] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [createdMode, setCreatedMode] = useState<VaultDeliveryMode | null>(null);
  // SSR/prerender guard for the portal below: client components are still
  // prerendered on the server, where `document` does not exist. The modal
  // renders only after mount, when document.body is available.
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  // 7.6G Finding 3: label the kind of vault that will be created. When a v2
  // factory is configured, creation produces an automatic-delivery vault;
  // otherwise it produces a legacy v1 (manual claim) vault.
  const walletChainId = useChainId();
  const creationChainId = walletChainId === 31337 || walletChainId === 1952 ? walletChainId : xLayerTestnet.id;
  const creationMode: VaultDeliveryMode = getCreationFactory(creationChainId)?.mode ?? "legacy";

  // Reset state & manage body scroll lock when opening/closing
  useEffect(() => {
    if (isOpen) {
      const originalOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      setValidationError(null);
      resetTx();

      return () => {
        document.body.style.overflow = originalOverflow;
      };
    }
  }, [isOpen]);

  // Notify parent on success
  useEffect(() => {
    if (isConfirmed && onVaultCreated) {
      onVaultCreated();
    }
  }, [isConfirmed, onVaultCreated]);

  if (!isOpen || !mounted) return null;

  const handleCustomInactivityChange = (val: string) => {
    setCustomInactivityDays(val);
    const days = parseFloat(val);
    if (!isNaN(days) && days > 0) {
      const seconds = BigInt(Math.floor(days * 86400));
      setInactivityPeriod(seconds);
    }
  };

  const handleCustomGraceChange = (val: string) => {
    setCustomGraceHours(val);
    const hours = parseFloat(val);
    if (!isNaN(hours) && hours > 0) {
      const seconds = BigInt(Math.floor(hours * 3600));
      setGracePeriod(seconds);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    const trimmedBeneficiary = beneficiary.trim();

    // 1. Beneficiary Validation
    if (!trimmedBeneficiary) {
      setValidationError("Beneficiary address is required.");
      return;
    }
    if (!isAddress(trimmedBeneficiary)) {
      setValidationError("Invalid Ethereum/X Layer address format.");
      return;
    }
    if (trimmedBeneficiary.toLowerCase() === ZERO_ADDRESS.toLowerCase()) {
      setValidationError("Beneficiary cannot be the zero address.");
      return;
    }
    if (connectedAddress && trimmedBeneficiary.toLowerCase() === connectedAddress.toLowerCase()) {
      setValidationError("Beneficiary cannot be the owner (connected wallet).");
      return;
    }

    // 2. Inactivity Period Validation
    if (inactivityPeriod < VAULT_CONSTANTS.MIN_INACTIVITY_PERIOD || inactivityPeriod > VAULT_CONSTANTS.MAX_PERIOD) {
      setValidationError(
        `Inactivity period must be between ${formatDuration(VAULT_CONSTANTS.MIN_INACTIVITY_PERIOD)} and ${formatDuration(VAULT_CONSTANTS.MAX_PERIOD)}.`
      );
      return;
    }

    // 3. Grace Period Validation
    if (gracePeriod < VAULT_CONSTANTS.MIN_GRACE_PERIOD || gracePeriod > VAULT_CONSTANTS.MAX_PERIOD) {
      setValidationError(
        `Grace period must be between ${formatDuration(VAULT_CONSTANTS.MIN_GRACE_PERIOD)} and ${formatDuration(VAULT_CONSTANTS.MAX_PERIOD)}.`
      );
      return;
    }

    // 4. Initial Deposit Validation
    if (initialDeposit.trim() !== "") {
      const num = parseFloat(initialDeposit.trim());
      if (isNaN(num) || num < 0) {
        setValidationError("Initial deposit must be a valid non-negative number.");
        return;
      }
    }

    try {
      const result = await createVault(
        trimmedBeneficiary as Address,
        inactivityPeriod,
        gracePeriod,
        initialDeposit.trim() || undefined
      );
      setCreatedMode(result.mode);
    } catch {
      // Error handled by useVaultTransactions state
    }
  };

  const isSubmitting = isWritePending || isConfirming;
  const explorerUrl = xLayerTestnet.blockExplorers?.default?.url;

  // Render through a portal to document.body: the dashboard mounts this
  // modal inside a .sig-reveal ancestor, whose transform/will-change makes
  // it the containing block for position:fixed descendants — on mobile
  // that positioned the "fixed" backdrop relative to the page section
  // instead of the viewport, pushing the modal partly off-screen and
  // breaking its internal scrolling. The portal escapes that ancestor.
  return createPortal(
    <div
      className="sig-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-vault-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSubmitting) onClose();
      }}
    >
      <div className="sig-modal-card sig-modal-create-card">
        {/* Modal Header */}
        <div className="sig-modal-header">
          <div>
            <div className="sig-badge sig-badge-mint" style={{ marginBottom: "0.25rem" }}>
              New Contingency Mandate
            </div>
            <h3 id="create-vault-title" className="sig-modal-title">
              Create Contingency Vault
            </h3>
            <p className="sig-modal-subtitle">
              Deploys an immutable EIP-1167 clone with autonomous inactivity triggers
            </p>
          </div>
          <button
            type="button"
            className="sig-modal-close"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close modal"
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M1 1l12 12M13 1L1 13" />
            </svg>
          </button>
        </div>

        {/* Validation or Error Alert */}
        {(validationError || txError) && (
          <div className="sig-modal-error" role="alert">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ flexShrink: 0 }}>
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <span style={{ fontSize: "0.8125rem" }}>{validationError || txError}</span>
          </div>
        )}

        {/* Modal Body / Form */}
        <div className="sig-modal-body">
          {isConfirmed ? (
            /* Success State */
            <div className="sig-create-success">
              <div className="sig-success-icon" aria-hidden="true">
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="var(--sig-mint)" strokeWidth="2">
                  <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                  <polyline points="22 4 12 14.01 9 11.01" />
                </svg>
              </div>
              <h4 className="sig-success-title">Contingency Vault Created</h4>
              <p className="sig-success-text">
                Your vault clone has been initialized on X Layer Testnet. The inactivity timer is active and counting from the creation timestamp.{" "}
                {createdMode === "automatic"
                  ? "This is an automatic-delivery (v2) vault: after the grace period, delivery to your beneficiary can be triggered by anyone."
                  : createdMode === "legacy"
                    ? "This is a legacy (v1) vault: after the grace period, your beneficiary claims manually."
                    : ""}
              </p>

              {txHash && (
                <div className="sig-tx-pill">
                  <span>Transaction Hash:</span>
                  {explorerUrl ? (
                    <a
                      href={`${explorerUrl}/tx/${txHash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="sig-mono sig-tx-link"
                    >
                      {shortenAddress(txHash, 8)} ↗
                    </a>
                  ) : (
                    <span className="sig-mono">{shortenAddress(txHash, 8)}</span>
                  )}
                </div>
              )}

              <div style={{ marginTop: "1.5rem" }}>
                <button
                  type="button"
                  className="sig-btn sig-btn-primary sig-btn-sm"
                  style={{ width: "100%" }}
                  onClick={onClose}
                >
                  Return to Dashboard
                </button>
              </div>
            </div>
          ) : (
            /* Creation Form */
            <form id="create-vault-form" onSubmit={handleSubmit} className="sig-create-form">
              {/* Field 1: Beneficiary Address */}
              <div className="sig-form-group">
                <label htmlFor="beneficiary" className="sig-form-label">
                  <span>Designated Beneficiary Address</span>
                  <span className="sig-form-badge">Recipient</span>
                </label>
                <input
                  id="beneficiary"
                  type="text"
                  placeholder="0x..."
                  value={beneficiary}
                  onChange={(e) => setBeneficiary(e.target.value)}
                  disabled={isSubmitting}
                  className="sig-form-input sig-mono"
                  autoComplete="off"
                  spellCheck={false}
                  required
                />
                <span className="sig-form-help">
                  The wallet that will automatically receive the vault balance once the inactivity and grace periods elapse. Anyone can trigger the delivery; the funds always go to this wallet, and it never has to submit a transaction.
                </span>
                <span className="sig-form-help" role="note">
                  <strong>Important:</strong> delivery always goes to this exact address. It can be
                  changed only while the vault is Active, and the address must be able to receive
                  OKB — if it cannot receive funds, the vault balance cannot be recovered.
                </span>
              </div>

              {/* Field 2: Inactivity Period */}
              <div className="sig-form-group">
                <div className="sig-form-label">
                  <span>Inactivity Threshold</span>
                  <span className="sig-form-val">{formatDuration(inactivityPeriod)}</span>
                </div>
                <div className="sig-form-presets">
                  {INACTIVITY_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      disabled={isSubmitting}
                      className={`sig-preset-btn ${!isCustomInactivity && inactivityPeriod === preset.seconds ? "sig-preset-active" : ""}`}
                      onClick={() => {
                        setIsCustomInactivity(false);
                        setInactivityPeriod(preset.seconds);
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={isSubmitting}
                    className={`sig-preset-btn ${isCustomInactivity ? "sig-preset-active" : ""}`}
                    onClick={() => setIsCustomInactivity(true)}
                  >
                    Custom
                  </button>
                </div>
                {isCustomInactivity && (
                  <div style={{ marginTop: "0.5rem" }}>
                    <input
                      type="number"
                      step="any"
                      min="0.007"
                      placeholder="Duration in days (e.g. 7)"
                      value={customInactivityDays}
                      onChange={(e) => handleCustomInactivityChange(e.target.value)}
                      disabled={isSubmitting}
                      className="sig-form-input"
                    />
                    <span className="sig-form-help">Minimum: 10 minutes (600s).</span>
                  </div>
                )}
              </div>

              {/* Field 3: Grace Period */}
              <div className="sig-form-group">
                <div className="sig-form-label">
                  <span>Grace Period Window</span>
                  <span className="sig-form-val">{formatDuration(gracePeriod)}</span>
                </div>
                <div className="sig-form-presets">
                  {GRACE_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      disabled={isSubmitting}
                      className={`sig-preset-btn ${!isCustomGrace && gracePeriod === preset.seconds ? "sig-preset-active" : ""}`}
                      onClick={() => {
                        setIsCustomGrace(false);
                        setGracePeriod(preset.seconds);
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={isSubmitting}
                    className={`sig-preset-btn ${isCustomGrace ? "sig-preset-active" : ""}`}
                    onClick={() => setIsCustomGrace(true)}
                  >
                    Custom
                  </button>
                </div>
                {isCustomGrace && (
                  <div style={{ marginTop: "0.5rem" }}>
                    <input
                      type="number"
                      step="any"
                      min="0.08"
                      placeholder="Duration in hours (e.g. 24)"
                      value={customGraceHours}
                      onChange={(e) => handleCustomGraceChange(e.target.value)}
                      disabled={isSubmitting}
                      className="sig-form-input"
                    />
                    <span className="sig-form-help">Minimum: 5 minutes (300s).</span>
                  </div>
                )}
              </div>

              {/* Field 4: Optional Initial Deposit */}
              <div className="sig-form-group">
                <label htmlFor="deposit" className="sig-form-label">
                  <span>Initial Deposit (Optional)</span>
                  <span className="sig-form-badge">Native OKB</span>
                </label>
                <input
                  id="deposit"
                  type="text"
                  placeholder="0.0 OKB"
                  value={initialDeposit}
                  onChange={(e) => setInitialDeposit(e.target.value)}
                  disabled={isSubmitting}
                  className="sig-form-input sig-mono"
                  autoComplete="off"
                />
                <span className="sig-form-help">
                  Initial OKB to fund into the clone during creation. You can also deposit later.
                </span>
              </div>

              {/* Human-Readable Summary Box */}
              <div className="sig-create-summary">
                <div className="sig-summary-title">Mandate Specification Summary</div>
                <div className="sig-summary-row">
                  <span>Owner (Connected):</span>
                  <span className="sig-mono">{connectedAddress ? shortenAddress(connectedAddress) : "—"}</span>
                </div>
                <div className="sig-summary-row">
                  <span>Beneficiary:</span>
                  <span className="sig-mono">{beneficiary && isAddress(beneficiary) ? shortenAddress(beneficiary) : "Not set"}</span>
                </div>
                <div className="sig-summary-row">
                  <span>Inactivity Threshold:</span>
                  <span>{formatDuration(inactivityPeriod)}</span>
                </div>
                <div className="sig-summary-row">
                  <span>Recovery Grace Period:</span>
                  <span>{formatDuration(gracePeriod)}</span>
                </div>
                <div className="sig-summary-row">
                  <span>Initial Funding:</span>
                  <span>{initialDeposit && parseFloat(initialDeposit) > 0 ? `${initialDeposit} OKB` : "0 OKB"}</span>
                </div>
                <div className="sig-summary-row">
                  <span>Vault Type:</span>
                  <span>{creationMode === "automatic" ? "Automatic Delivery (v2)" : "Legacy (v1) — Manual Claim"}</span>
                </div>
              </div>

              <p className="sig-form-help" role="note">
                {creationMode === "automatic"
                  ? "This creates an automatic-delivery (v2) vault: once the grace period elapses, anyone can trigger delivery of the full balance to the beneficiary — the beneficiary never submits a transaction."
                  : "This creates a legacy (v1) vault: after the grace period, the beneficiary claims manually and chooses the receiving address at claim time."}
              </p>

              {/* Transaction Progress Feedback */}
              {isSubmitting && (
                <div className="sig-tx-progress">
                  <div className="sig-spinner" aria-hidden="true" />
                  <div className="sig-progress-text">
                    {isWritePending ? (
                      <span>Awaiting wallet signature in OKX Wallet…</span>
                    ) : (
                      <span>
                        Confirming transaction on-chain…{" "}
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
                        {txHash && !explorerUrl && (
                          <span className="sig-mono">({shortenAddress(txHash, 6)})</span>
                        )}
                      </span>
                    )}
                  </div>
                </div>
              )}

            </form>
          )}
        </div>

        {/* Persistent action bar: outside the scrollable body so Cancel /
            Authorize & Deploy stay reachable on small viewports. The
            submit button stays bound to the form via its form attribute. */}
        {!isConfirmed && (
          <div className="sig-modal-actions">
            <div className="sig-form-actions">
              <button
                type="button"
                className="sig-btn sig-btn-secondary sig-btn-sm"
                onClick={onClose}
                disabled={isSubmitting}
              >
                Cancel
              </button>
              <button
                type="submit"
                form="create-vault-form"
                className="sig-btn sig-btn-primary sig-btn-sm"
                disabled={isSubmitting}
              >
                {isWritePending
                  ? "Confirming in Wallet…"
                  : isConfirming
                  ? "Deploying Clone…"
                  : "Authorize & Deploy Vault"}
              </button>
            </div>
          </div>
        )}

        {/* Modal Footer */}
        <div className="sig-modal-footer">
          <div className="sig-modal-footer-info">
            <span>Deterministic EIP-1167 proxy creation. Owner and Beneficiary are locked upon initialization.</span>
            <span className="sig-modal-footer-sub">Inactivity timeout logic does not constitute legal or biological proof of death.</span>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
