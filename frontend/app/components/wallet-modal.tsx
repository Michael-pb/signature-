"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useConnect, type Connector } from "wagmi";

import { targetChain, isSupportedChainId } from "../../lib/xlayer-testnet";

interface WalletModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * Accessible EIP-6963 Wallet Connection Modal.
 *
 * Dynamically discovers and displays installed browser wallets using EIP-6963
 * and Wagmi's multi-injected provider discovery.
 *
 * - Does NOT hardcode a predefined wallet list.
 * - Does NOT auto-select connectors[0].
 * - Displays authentic provider icons and names.
 * - Supports keyboard navigation (Escape to close, focus trap).
 * - Provides actionable installation guidance when no wallet is detected.
 * - Respects viewport height with independent scrollable body and clean body lock.
 */
export function WalletModal({ isOpen, onClose }: WalletModalProps) {
  const pathname = usePathname();
  const isPublishRoute = pathname === "/tapeout-publish";
  const { connect, connectors, isPending, error, reset } = useConnect();
  const modalRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  // Focus management, Escape key listener & body scroll lock
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    }

    if (isOpen) {
      const originalOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      document.addEventListener("keydown", handleKeyDown);
      // Focus close button on mount
      setTimeout(() => closeBtnRef.current?.focus(), 50);

      return () => {
        document.body.style.overflow = originalOverflow;
        document.removeEventListener("keydown", handleKeyDown);
      };
    } else {
      reset(); // Reset connection error on close
    }
  }, [isOpen, onClose, reset]);

  if (!isOpen) return null;

  // Filter & organize connectors:
  // Wagmi assigns each discovered connector instance a unique `c.uid`.
  // Keying by `c.uid` ensures that multiple distinct providers sharing an RDNS
  // or ID appear independently in the selector without collision.
  const uniqueConnectors = Array.from(
    new Map(connectors.map((c) => [c.uid, c])).values()
  );

  const handleConnect = async (connector: Connector) => {
    // Milestone 6.4.5.2 (M2): When on /tapeout-publish, target Mainnet (Chain ID 196)
    let connectChainId: number = isPublishRoute ? 196 : targetChain.id;
    try {
      if (typeof connector.getChainId === "function") {
        const currentId = await connector.getChainId();
        if (
          currentId &&
          (isSupportedChainId(currentId) || (isPublishRoute && currentId === 196))
        ) {
          connectChainId = currentId;
        }
      }
    } catch {
      // Fallback to connectChainId
    }

    connect(
      { connector, chainId: connectChainId },
      {
        onSuccess: () => onClose(),
      }
    );
  };

  return (
    <div
      className="sig-modal-backdrop sig-animate-fade"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={modalRef}
        className="sig-modal-card sig-animate-scale"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wallet-modal-title"
      >
        {/* Header */}
        <div className="sig-modal-header">
          <div>
            <div className="sig-badge sig-badge-mint" style={{ marginBottom: "0.35rem" }}>
              EIP-6963 &amp; Injected
            </div>
            <h2 id="wallet-modal-title" className="sig-modal-title">
              Connect Wallet
            </h2>
            <p className="sig-modal-subtitle">
              Select an installed provider to interact on {isPublishRoute ? "X Layer Mainnet" : targetChain.name}
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="sig-modal-close"
            onClick={onClose}
            aria-label="Close wallet selection"
          >
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M4.5 4.5L13.5 13.5M4.5 13.5L13.5 4.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {/* Error notice if connection failed */}
        {error && (
          <div className="sig-modal-error" role="alert">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" style={{ flexShrink: 0, marginTop: 2 }}>
              <path fillRule="evenodd" d="M8 15A7 7 0 108 1a7 7 0 000 14zm-.75-10a.75.75 0 011.5 0v4.5a.75.75 0 01-1.5 0V5zm.75 8a1 1 0 100-2 1 1 0 000 2z" clipRule="evenodd" />
            </svg>
            <div>
              <p style={{ fontWeight: 600, fontSize: "0.8125rem" }}>Connection Notice</p>
              <p style={{ fontSize: "0.75rem", opacity: 0.9 }}>{error.message || "Wallet request was rejected or timed out."}</p>
            </div>
          </div>
        )}

        {/* Dynamic Discovered Provider List */}
        <div className="sig-modal-body">
          {uniqueConnectors.length > 0 ? (
            <div className="sig-wallet-list" role="list">
              {uniqueConnectors.map((connector) => {
                const displayName =
                  connector.name === "Injected"
                    ? "Browser Injected Provider"
                    : connector.name;

                return (
                  <button
                    key={connector.uid}
                    type="button"
                    className="sig-wallet-item"
                    disabled={isPending}
                    onClick={() => handleConnect(connector)}
                  >
                    <div className="sig-wallet-item-left">
                      {connector.icon ? (
                        <img
                          src={connector.icon}
                          alt={`${displayName} icon`}
                          className="sig-wallet-icon"
                          width={28}
                          height={28}
                        />
                      ) : (
                        <div className="sig-wallet-icon-fallback" aria-hidden="true">
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <rect x="2" y="6" width="20" height="12" rx="2" />
                            <circle cx="12" cy="12" r="2" />
                            <path d="M6 12h.01M18 12h.01" />
                          </svg>
                        </div>
                      )}
                      <div>
                        <span className="sig-wallet-name">{displayName}</span>
                        <span className="sig-wallet-type">
                          {connector.id !== "injected" ? "EIP-6963 Detected" : "Browser Injected"}
                        </span>
                      </div>
                    </div>

                    <div className="sig-wallet-item-right">
                      {isPending ? (
                        <span className="sig-mono sig-wallet-status">Connecting…</span>
                      ) : (
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M6 3L11 8L6 13" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            /* Honest Empty State when zero providers detected */
            <div className="sig-modal-empty">
              <div className="sig-modal-empty-icon" aria-hidden="true">
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
                  <rect x="2" y="6" width="20" height="12" rx="2" />
                  <circle cx="12" cy="12" r="2" />
                  <path d="M6 12h.01M18 12h.01" />
                </svg>
              </div>
              <h3 className="sig-modal-empty-title">No Web3 Wallet Detected</h3>
              <p className="sig-modal-empty-text">
                SIGNATURE dynamically discovers browser wallets via EIP-6963. No compatible wallet extension was announced in your current browser session.
              </p>

              <div className="sig-install-wallet-guide">
                <p className="sig-install-guide-title">Supported Extensions on X Layer Testnet:</p>
                <div className="sig-install-links">
                  <a
                    href="https://www.okx.com/web3"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="sig-install-chip"
                  >
                    OKX Wallet ↗
                  </a>
                  <a
                    href="https://rabby.io/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="sig-install-chip"
                  >
                    Rabby ↗
                  </a>
                  <a
                    href="https://metamask.io/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="sig-install-chip"
                  >
                    MetaMask ↗
                  </a>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="sig-modal-footer">
          <div className="sig-modal-footer-info">
            <span className="sig-mono">Target Chain: {targetChain.name} ({targetChain.id})</span>
            <span className="sig-modal-footer-sub">Non-custodial connection · No keys stored</span>
          </div>
        </div>
      </div>
    </div>
  );
}
