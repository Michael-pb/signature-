"use client";

import { useEffect, useState } from "react";
import type { Address } from "viem";
import { isAddress } from "viem";
import { useAccount, usePublicClient, useSwitchChain } from "wagmi";

import { CreateVaultModal } from "./create-vault-modal";
import { VaultCard } from "./vault-card";
import { WalletModal } from "./wallet-modal";
import { useOwnerVaults } from "../../lib/hooks/use-vault-contract";
import { useIsMounted } from "../../lib/hooks/use-is-mounted";
import { getV2FactoryAddress } from "../../lib/contracts/config";
import { probeVaultVersion, type VaultVersionGuess } from "../../lib/contracts/vault-version";
import { shortenAddress } from "../../lib/utils";
import { targetChain, supportedChains, isSupportedChainId } from "../../lib/xlayer-testnet";

export function VaultDashboard() {
  const mounted = useIsMounted();
  const { address, isConnected, chainId } = useAccount();
  const { switchChain, isPending: isSwitching, error: switchError } = useSwitchChain();
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [createVaultModalOpen, setCreateVaultModalOpen] = useState(false);

  const isCorrectNetwork = isSupportedChainId(chainId);
  const connectedChain = supportedChains.find((c) => c.id === chainId) ?? targetChain;
  const activeChainName = connectedChain.name;
  const activeChainIdDisplay = chainId ?? targetChain.id;

  // On-chain vault discovery via factory.getVaults(address)
  const {
    vaults,
    count,
    isLoading: isVaultsLoading,
    isError: isVaultsError,
    error: vaultsError,
    factoryAddress,
    isFactoryConfigured: isFactoryReady,
    refetch: refetchVaults,
  } = useOwnerVaults(address);

  // Automatic-delivery (v2) vaults: discovered via the dedicated v2 factory
  // once it is deployed and configured. Until then this query stays disabled
  // and the dashboard shows legacy v1 vaults only — no address is invented.
  const v2FactoryAddress = getV2FactoryAddress(activeChainIdDisplay);
  const {
    vaults: v2Vaults,
    count: v2Count,
    isLoading: isV2Loading,
  } = useOwnerVaults(address, { factoryAddress: v2FactoryAddress ?? null });
  const isV2Ready = v2FactoryAddress !== undefined;

  // Manual vault lookup (beneficiary fallback access): anyone can paste a
  // vault address to view its status, beneficiary, and balance, and — for a
  // Claimable v2 vault — trigger delivery from the card.
  const [lookupInput, setLookupInput] = useState("");
  const [lookupAddress, setLookupAddress] = useState<Address | undefined>(undefined);
  const [lookupMode, setLookupMode] = useState<"automatic" | "legacy">("automatic");
  const [lookupError, setLookupError] = useState<string | null>(null);

  // 7.6G Finding 7: version probe for looked-up vaults. A read-only
  // executeClaim() simulation reveals whether the vault is v2 (function
  // exists) or v1 (function absent). On mismatch with the selected mode we
  // suggest switching — never auto-switch, never block.
  const lookupPublicClient = usePublicClient({ chainId: activeChainIdDisplay });
  const [probeGuess, setProbeGuess] = useState<{ address: Address; guess: VaultVersionGuess } | null>(null);

  useEffect(() => {
    if (!lookupAddress || !lookupPublicClient) {
      setProbeGuess(null);
      return;
    }
    let cancelled = false;
    probeVaultVersion(lookupPublicClient, lookupAddress)
      .then((guess) => {
        if (!cancelled) setProbeGuess({ address: lookupAddress, guess });
      })
      .catch(() => {
        if (!cancelled) setProbeGuess({ address: lookupAddress, guess: "unknown" });
      });
    return () => {
      cancelled = true;
    };
  }, [lookupAddress, lookupPublicClient]);

  const detectedLookupMode: "automatic" | "legacy" | null =
    probeGuess && lookupAddress && probeGuess.address === lookupAddress
      ? probeGuess.guess === "v2"
        ? "automatic"
        : probeGuess.guess === "v1"
          ? "legacy"
          : null
      : null;
  const lookupModeMismatch = detectedLookupMode !== null && detectedLookupMode !== lookupMode;

  const handleLookupSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const addr = lookupInput.trim();
    if (!isAddress(addr)) {
      setLookupError("Enter a valid vault address.");
      setLookupAddress(undefined);
      return;
    }
    setLookupError(null);
    setLookupAddress(addr as Address);
  };

  return (
    <>
      <section id="dashboard" className="sig-section" aria-labelledby="dashboard-heading">
        <div className="sig-section-header sig-dashboard-header">
          <div>
            <div className="sig-badge sig-badge-mint" style={{ marginBottom: "0.5rem" }}>
              Operational Protocol
            </div>
            <h2 id="dashboard-heading" className="sig-section-title">
              Vault Dashboard
            </h2>
            <p className="sig-section-subtitle">
              Inspect your contingency vaults and check-ins. On automatic-delivery (v2) vaults, a Claimable balance is delivered automatically to the stored beneficiary by the keeper service — the beneficiary never submits a transaction.
            </p>
          </div>

          {mounted && isConnected && address && (
            <div className="sig-dashboard-controls">
              <div className="sig-dashboard-account-pill">
                <span className={isCorrectNetwork ? "dot dot-active" : "dot dot-wrong"} aria-hidden="true" />
                <span className="sig-mono">{shortenAddress(address)}</span>
              </div>

              {isCorrectNetwork && isFactoryReady && (
                <button
                  type="button"
                  className="sig-btn sig-btn-primary sig-btn-sm"
                  onClick={() => setCreateVaultModalOpen(true)}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                  Create Vault
                </button>
              )}
            </div>
          )}
        </div>

        {/* Factory Status Banner */}
        {mounted && isConnected && isCorrectNetwork && !isFactoryReady && (
          <div className="sig-notice-banner" role="status">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
              className="sig-notice-icon"
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <div>
              <p className="sig-notice-title">Factory Deployment Pending</p>
              <p className="sig-notice-text">
                Connected on {activeChainName} (Chain ID {activeChainIdDisplay}). The SIGNATURE factory contract has not yet been deployed on this network.
                Per hackathon safety rules, contracts remain undeployed until authorized.
                Vault creation and indexing will activate once the factory address is configured.
              </p>
            </div>
          </div>
        )}

        {/* Dashboard Content Container */}
        {!mounted ? (
          <div className="sig-empty" style={{ minHeight: 240 }}>
            <span className="sig-mono" style={{ color: "var(--sig-text-slate)" }}>
              Loading protocol interface…
            </span>
          </div>
        ) : !isConnected ? (
          /* State 1: Disconnected */
          <div className="sig-empty">
            <div className="sig-empty-icon" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="2" y="6" width="20" height="12" rx="2" />
                <circle cx="12" cy="12" r="2" />
                <path d="M6 12h.01M18 12h.01" />
              </svg>
            </div>
            <h3 className="sig-empty-title">Connect Wallet to Access Vaults</h3>
            <p className="sig-empty-text">
              Connect a compatible EIP-6963 provider (e.g. OKX Wallet, Rabby, or MetaMask) on {targetChain.name} to view or manage your contingency vaults.
            </p>
            <div style={{ marginTop: "0.5rem" }}>
              <button
                type="button"
                className="sig-btn sig-btn-primary sig-btn-sm"
                onClick={() => setWalletModalOpen(true)}
              >
                Connect Wallet
              </button>
            </div>
          </div>
        ) : !isCorrectNetwork ? (
          /* State 2: Connected, Wrong Network */
          <div className="sig-empty">
            <div className="sig-empty-icon" aria-hidden="true" style={{ color: "var(--sig-grace)" }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
            </div>
            <h3 className="sig-empty-title">Wrong Network Connected</h3>
            <p className="sig-empty-text">
              Connected as <span className="sig-mono">{shortenAddress(address || "")}</span> on Chain ID{" "}
              <span className="sig-mono">{chainId !== undefined ? chainId : "Unknown"}</span>.
              SIGNATURE operates on {targetChain.name} ({targetChain.id}). Switch your wallet network to view or manage your contingency vaults.
            </p>

            {switchError && (
              <div style={{ margin: "0.75rem auto 0", maxWidth: 440 }} role="alert">
                <div className="sig-switch-error">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" style={{ flexShrink: 0 }}>
                    <path fillRule="evenodd" d="M8 15A7 7 0 108 1a7 7 0 000 14zm-.75-10a.75.75 0 011.5 0v4.5a.75.75 0 01-1.5 0V5zm.75 8a1 1 0 100-2 1 1 0 000 2z" clipRule="evenodd" />
                  </svg>
                  <span>Network Switch: {switchError.message || "Switch request was rejected or failed."}</span>
                </div>
              </div>
            )}

            <div style={{ marginTop: "0.75rem" }}>
              <button
                type="button"
                className="sig-btn sig-btn-switch sig-btn-sm"
                disabled={isSwitching}
                onClick={() => switchChain({ chainId: targetChain.id })}
                title={`Switch wallet to ${targetChain.name} (${targetChain.id})`}
              >
                {isSwitching ? "Switching…" : `Switch to ${targetChain.name}`}
              </button>
            </div>
          </div>
        ) : !isFactoryReady ? (
          /* State 3: Connected, Factory Not Configured on Connected Chain */
          <div className="sig-empty">
            <div className="sig-empty-icon" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              </svg>
            </div>
            <h3 className="sig-empty-title">Factory Deployment Pending</h3>
            <p className="sig-empty-text">
              Connected as <span className="sig-mono">{shortenAddress(address || "")}</span> on {activeChainName} (Chain ID {activeChainIdDisplay}).
              The factory contract has not yet been deployed on this network.
              Vault deployment and indexing require an authorized factory address.
            </p>
            <div style={{ marginTop: "0.5rem" }}>
              <button
                type="button"
                className="sig-btn sig-btn-secondary sig-btn-sm"
                disabled
                title={`Factory contract is not deployed on ${activeChainName}`}
              >
                Create Vault (Pending Factory)
              </button>
            </div>
          </div>
        ) : isVaultsError ? (
          /* State 5: Genuine Factory Query Failure (Evaluated before loading to preserve error state during background refetches) */
          <div className="sig-empty">
            <div className="sig-empty-icon" aria-hidden="true" style={{ color: "var(--sig-claimable)" }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
            </div>
            <h3 className="sig-empty-title">Failed to Query Vault Index</h3>
            <p className="sig-empty-text">
              {vaultsError?.message || "An RPC error occurred while retrieving your vaults from the factory."}
            </p>
            <div style={{ marginTop: "0.5rem" }}>
              <button
                type="button"
                className="sig-btn sig-btn-secondary sig-btn-sm"
                onClick={() => refetchVaults()}
              >
                Retry Query
              </button>
            </div>
          </div>
        ) : isVaultsLoading ? (
          /* State 4: Initial Vault Discovery in Progress */
          <div className="sig-empty" style={{ minHeight: 240 }}>
            <div className="sig-spinner" aria-hidden="true" style={{ margin: "0 auto 1rem" }} />
            <h3 className="sig-empty-title">Discovering On-Chain Vaults…</h3>
            <p className="sig-empty-text">
              Querying factory index at <span className="sig-mono">{shortenAddress(factoryAddress || "")}</span> for vaults owned by{" "}
              <span className="sig-mono">{shortenAddress(address!)}</span>.
            </p>
          </div>
        ) : count === 0 ? (
          /* State 6: Zero Vaults Found (Empty State with Active CTA) */
          <div className="sig-empty">
            <div className="sig-empty-icon" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              </svg>
            </div>
            <h3 className="sig-empty-title">No Contingency Vaults Found</h3>
            <p className="sig-empty-text">
              Connected as <span className="sig-mono">{shortenAddress(address!)}</span> on {activeChainName}.
              You have not created any contingency vaults with this wallet yet. Deploy an automated mandate to secure your digital assets for your designated beneficiary.
            </p>
            <div style={{ marginTop: "0.75rem" }}>
              <button
                type="button"
                className="sig-btn sig-btn-primary sig-btn-sm"
                onClick={() => setCreateVaultModalOpen(true)}
              >
                Create Your First Vault
              </button>
            </div>
          </div>
        ) : (
          /* State 7: Active Vaults List */
          <div className="sig-vaults-container">
            <div className="sig-vaults-toolbar">
              <span className="sig-vaults-count-badge">
                {count} {count === 1 ? "Vault" : "Vaults"} · Legacy v1 (Manual Claim)
              </span>
              <button
                type="button"
                className="sig-btn sig-btn-secondary sig-btn-sm"
                onClick={() => refetchVaults()}
                title="Refresh on-chain vault list"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M23 4v6h-6M1 20v-6h6" />
                  <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                </svg>
                Refresh
              </button>
            </div>

            <div className="sig-vault-list">
              {vaults.map((vaultAddr) => (
                <VaultCard
                  key={vaultAddr}
                  vaultAddress={vaultAddr}
                  deliveryMode="legacy"
                  onRefreshNeeded={() => refetchVaults()}
                />
              ))}
            </div>
          </div>
        )}

        {/* Automatic-delivery (v2) vaults + manual lookup. Visible whenever
            the wallet is connected on a supported network. */}
        {mounted && isConnected && isCorrectNetwork && (
          <div style={{ marginTop: "2rem" }}>
            {isV2Ready ? (
              <div className="sig-dashboard-content">
                <div className="sig-vaults-header">
                  <span className="sig-vaults-count-badge">
                    {v2Count} {v2Count === 1 ? "Vault" : "Vaults"} · Automatic Delivery v2
                  </span>
                </div>
                {isV2Loading ? (
                  <span className="sig-form-help">Loading v2 vaults…</span>
                ) : v2Count === 0 ? (
                  <span className="sig-form-help">No automatic-delivery vaults found for this wallet yet.</span>
                ) : (
                  <div className="sig-vaults-grid">
                    {v2Vaults.map((vaultAddr) => (
                      <VaultCard
                        key={vaultAddr}
                        vaultAddress={vaultAddr}
                        deliveryMode="automatic"
                      />
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <p className="sig-form-help" style={{ marginBottom: "1rem" }}>
                Automatic delivery (v2) activates once the v2 factory is deployed and configured.
                The vaults above are legacy v1 vaults with the original manual claim flow.
              </p>
            )}

            {/* Beneficiary fallback: look up any vault by address */}
            <div className="sig-dashboard-content">
              <h3 style={{ marginBottom: "0.5rem" }}>Find a Vault by Address</h3>
              <p className="sig-form-help" style={{ marginBottom: "0.75rem", display: "block" }}>
                Beneficiaries are not required to find a vault to get paid on v2 — delivery is automatic.
                If you want to check a vault, paste its address to view its status, beneficiary, and balance,
                and to trigger delivery when it is Claimable.
              </p>
              <form onSubmit={handleLookupSubmit} className="sig-inline-form" style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                <input
                  type="text"
                  value={lookupInput}
                  onChange={(e) => setLookupInput(e.target.value)}
                  placeholder="0x… vault address"
                  className="sig-input sig-mono"
                  style={{ flex: "1 1 320px" }}
                />
                <select
                  value={lookupMode}
                  onChange={(e) => setLookupMode(e.target.value as "automatic" | "legacy")}
                  className="sig-input"
                  aria-label="Vault version"
                >
                  <option value="automatic">Automatic delivery (v2)</option>
                  <option value="legacy">Legacy (v1)</option>
                </select>
                <button type="submit" className="sig-btn sig-btn-secondary">Look Up</button>
              </form>
              {lookupError && (
                <span className="sig-form-error" style={{ display: "block", marginTop: "0.5rem" }}>{lookupError}</span>
              )}
              {lookupAddress && lookupModeMismatch && detectedLookupMode && (
                <div className="sig-form-help" role="alert" style={{ display: "block", marginTop: "0.5rem" }}>
                  This vault looks like a{" "}
                  {detectedLookupMode === "automatic" ? "automatic-delivery (v2)" : "legacy (v1)"} vault,
                  but you are viewing it as{" "}
                  {lookupMode === "automatic" ? "automatic delivery (v2)" : "legacy (v1)"}. Actions for the
                  wrong version fail on-chain and waste gas.{" "}
                  <button
                    type="button"
                    className="sig-btn sig-btn-secondary sig-btn-sm"
                    onClick={() => setLookupMode(detectedLookupMode)}
                  >
                    Switch to {detectedLookupMode === "automatic" ? "Automatic delivery (v2)" : "Legacy (v1)"} view
                  </button>
                </div>
              )}
              {lookupAddress && (
                <div className="sig-vaults-grid" style={{ marginTop: "1rem" }}>
                  <VaultCard
                    key={`${lookupAddress}-${lookupMode}`}
                    vaultAddress={lookupAddress}
                    deliveryMode={lookupMode}
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Creation Modal */}
      <CreateVaultModal
        isOpen={createVaultModalOpen}
        onClose={() => setCreateVaultModalOpen(false)}
        onVaultCreated={() => refetchVaults()}
      />

      {/* Wallet Connection Modal */}
      <WalletModal
        isOpen={walletModalOpen}
        onClose={() => setWalletModalOpen(false)}
      />
    </>
  );
}
