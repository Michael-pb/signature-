"use client";

import { useState } from "react";
import { useAccount, useSwitchChain } from "wagmi";

import { WalletModal } from "./wallet-modal";
import { FACTORY_ADDRESS, isFactoryConfigured } from "../../lib/contracts/config";
import { useIsMounted } from "../../lib/hooks/use-is-mounted";
import { shortenAddress } from "../../lib/utils";
import { xLayerTestnet } from "../../lib/xlayer-testnet";

export function VaultDashboard() {
  const mounted = useIsMounted();
  const { address, isConnected, chainId } = useAccount();
  const { switchChain, isPending: isSwitching, error: switchError } = useSwitchChain();
  const [walletModalOpen, setWalletModalOpen] = useState(false);

  const isCorrectNetwork = chainId === xLayerTestnet.id;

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
              Inspect your contingency vaults and review operational status
            </p>
          </div>

          {mounted && isConnected && address && (
            <div className="sig-dashboard-account-pill">
              <span className={isCorrectNetwork ? "dot dot-active" : "dot dot-wrong"} aria-hidden="true" />
              <span className="sig-mono">{shortenAddress(address)}</span>
            </div>
          )}
        </div>

        {/* Factory Status Banner */}
        {mounted && !isFactoryConfigured && (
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
              <p className="sig-notice-title">Factory Configuration Pending</p>
              <p className="sig-notice-text">
                The SIGNATURE factory contract address is not configured in this environment.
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
              Connect a compatible EIP-6963 provider (e.g. OKX Wallet, Rabby, or MetaMask) on {xLayerTestnet.name} to view or manage your contingency vaults.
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
              SIGNATURE operates exclusively on {xLayerTestnet.name} ({xLayerTestnet.id}). Switch your wallet network to view or manage your contingency vaults.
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
                onClick={() => switchChain({ chainId: xLayerTestnet.id })}
                title={`Switch wallet to ${xLayerTestnet.name} (${xLayerTestnet.id})`}
              >
                {isSwitching ? "Switching…" : "Switch to X Layer Testnet"}
              </button>
            </div>
          </div>
        ) : !isFactoryConfigured ? (
          /* State 3: Connected, Factory Not Configured */
          <div className="sig-empty">
            <div className="sig-empty-icon" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              </svg>
            </div>
            <h3 className="sig-empty-title">Factory Deployment Pending</h3>
            <p className="sig-empty-text">
              Connected as <span className="sig-mono">{shortenAddress(address || "")}</span> on {xLayerTestnet.name}.
              The factory contract address has not yet been configured in the environment.
              Vault deployment and indexing require an authorized factory address.
            </p>
            <div style={{ marginTop: "0.5rem" }}>
              <button
                type="button"
                className="sig-btn sig-btn-secondary sig-btn-sm"
                disabled
                title="Factory contract address is not configured"
              >
                Create Vault (Pending Factory)
              </button>
            </div>
          </div>
        ) : (
          /* State 4: Connected, Factory Configured, Discovery Not Yet Implemented */
          <div className="sig-empty">
            <div className="sig-empty-icon" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              </svg>
            </div>
            <h3 className="sig-empty-title">Vault Discovery Coming Next</h3>
            <p className="sig-empty-text">
              Connected as <span className="sig-mono">{shortenAddress(address || "")}</span> on {xLayerTestnet.name}.
              The factory contract is configured at <span className="sig-mono">{FACTORY_ADDRESS ? shortenAddress(FACTORY_ADDRESS) : ""}</span>,
              but on-chain vault indexing and query logic have not yet been implemented.
              Vault discovery and creation will be introduced in the upcoming milestone.
            </p>
            <div style={{ marginTop: "0.5rem" }}>
              <button
                type="button"
                className="sig-btn sig-btn-secondary sig-btn-sm"
                disabled
                title="Vault discovery and query integration scheduled for Milestone 5C"
              >
                Vault Discovery Coming Next
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Wallet Connection Modal */}
      <WalletModal
        isOpen={walletModalOpen}
        onClose={() => setWalletModalOpen(false)}
      />
    </>
  );
}
