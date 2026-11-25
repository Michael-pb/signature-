"use client";

import { useState } from "react";
import { useAccount, useSwitchChain } from "wagmi";

import { CreateVaultModal } from "./create-vault-modal";
import { VaultCard } from "./vault-card";
import { WalletModal } from "./wallet-modal";
import { useOwnerVaults } from "../../lib/hooks/use-vault-contract";
import { useIsMounted } from "../../lib/hooks/use-is-mounted";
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
              Inspect your contingency vaults, trigger check-ins, or deploy new mandates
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
                {count} {count === 1 ? "Vault" : "Vaults"} Managed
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
                  onRefreshNeeded={() => refetchVaults()}
                />
              ))}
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
