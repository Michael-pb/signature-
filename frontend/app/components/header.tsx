"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useAccount, useDisconnect } from "wagmi";

import { WalletModal } from "./wallet-modal";
import { useIsMounted } from "../../lib/hooks/use-is-mounted";
import { shortenAddress } from "../../lib/utils";
import {
  publicTargetChain,
  targetChain,
  supportedChains,
  isSupportedChainId,
  xLayerTestnet,
  hardhatLocal,
} from "../../lib/xlayer-testnet";
import { isMainnetChainId, xLayerMainnet } from "../../lib/xlayer-mainnet";

const NAV_ITEMS = [
  { label: "Overview", href: "/#overview" },
  { label: "Lifecycle", href: "/#lifecycle" },
  { label: "Safety", href: "/#safety" },
  { label: "Dashboard", href: "/#dashboard" },
  { label: "TapeOut", href: "/tapeout-publish" },
  { label: "Specifications", href: "/#specifications" },
];

export function Header() {
  const mounted = useIsMounted();
  const pathname = usePathname();
  const isPublishPage = pathname === "/tapeout-publish";

  const { address, isConnected, chainId } = useAccount();
  const { disconnect } = useDisconnect();

  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const mobileNavRef = useRef<HTMLDivElement>(null);
  const mobileToggleRef = useRef<HTMLButtonElement>(null);

  // Close mobile drawer on click outside or Escape
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        mobileNavRef.current &&
        !mobileNavRef.current.contains(event.target as Node) &&
        mobileToggleRef.current &&
        !mobileToggleRef.current.contains(event.target as Node)
      ) {
        setMobileNavOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && mobileNavOpen) {
        setMobileNavOpen(false);
        mobileToggleRef.current?.focus();
      }
    }

    if (mobileNavOpen) {
      document.body.style.overflow = "hidden";
      document.addEventListener("mousedown", handleClickOutside);
      document.addEventListener("keydown", handleKeyDown);
      return () => {
        document.body.style.overflow = "";
        document.removeEventListener("mousedown", handleClickOutside);
        document.removeEventListener("keydown", handleKeyDown);
      };
    } else {
      document.body.style.overflow = "";
    }
  }, [mobileNavOpen]);

  const isCorrectNetwork = isPublishPage
    ? isMainnetChainId(chainId)
    : isSupportedChainId(chainId);

  const activeChain = isPublishPage
    ? (isMainnetChainId(chainId)
        ? xLayerMainnet
        : (chainId ? supportedChains.find((c) => c.id === chainId) : null) ?? xLayerMainnet)
    : ((chainId ? supportedChains.find((c) => c.id === chainId) : null) ?? targetChain);

  const displayTargetChain = isPublishPage ? xLayerMainnet : publicTargetChain;

  return (
    <>
      <header className="sig-header" role="banner">
        <div className="sig-container sig-header-inner">
          {/* Brand Wordmark & Main Nav */}
          <div className="sig-header-left">
            <a href="#overview" className="sig-wordmark" aria-label="SIGNATURE Home">
              <span className="sig-wordmark-icon" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                  <path
                    d="M9 1.5L15.5 5.25V12.75L9 16.5L2.5 12.75V5.25L9 1.5Z"
                    stroke="var(--sig-mint)"
                    strokeWidth="1.5"
                    fill="none"
                  />
                  <path
                    d="M9 5.5V12.5M6 9H12"
                    stroke="var(--sig-mint)"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
              <span className="sig-wordmark-text">Signature</span>
            </a>

            {/* Desktop Navigation Links */}
            <nav className="sig-desktop-nav" aria-label="Main Navigation">
              {NAV_ITEMS.map((item) => (
                <a key={item.href} href={item.href} className="sig-nav-link">
                  {item.label}
                </a>
              ))}
            </nav>
          </div>

          {/* Right Controls: Network status & Wallet */}
          <div className="sig-header-right">
            {/* Network Badge */}
            {mounted ? (
              isConnected ? (
                isCorrectNetwork ? (
                  <div
                    className="sig-network-badge sig-network-badge-active"
                    role="status"
                    aria-label={`Connected to ${activeChain.name}`}
                  >
                    <span className="dot dot-active" aria-hidden="true" />
                    {activeChain.id === hardhatLocal.id ? `${activeChain.name} (Dev)` : activeChain.name}
                  </div>
                ) : (
                  <div
                    className="sig-network-badge sig-network-badge-wrong"
                    role="status"
                    aria-label="Connected to wrong network"
                  >
                    <span className="dot dot-wrong" aria-hidden="true" />
                    Wrong Network
                  </div>
                )
              ) : (
                <div
                  className="sig-network-badge sig-network-badge-target"
                  role="status"
                  aria-label={`Target network: ${displayTargetChain.name}`}
                >
                  <span className="dot dot-target" aria-hidden="true" />
                  {displayTargetChain.name}
                </div>
              )
            ) : (
              <div className="sig-network-badge" style={{ visibility: "hidden" }} />
            )}

            {/* Wallet Action Controls */}
            {mounted ? (
              isConnected && address ? (
                <div className="sig-desktop-wallet-wrap">
                  <span className="sig-wallet-address" aria-label="Connected wallet address">
                    <span className={isCorrectNetwork ? "dot dot-active" : "dot dot-wrong"} aria-hidden="true" />
                    {shortenAddress(address)}
                  </span>
                  <button
                    type="button"
                    className="sig-btn sig-btn-secondary sig-btn-sm"
                    onClick={() => disconnect()}
                    title="Disconnect connected wallet"
                  >
                    Disconnect
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="sig-btn sig-btn-primary sig-btn-sm sig-desktop-wallet-btn"
                  onClick={() => setWalletModalOpen(true)}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="2" y="6" width="20" height="12" rx="2" />
                    <circle cx="12" cy="12" r="2" />
                    <path d="M6 12h.01M18 12h.01" />
                  </svg>
                  Connect Wallet
                </button>
              )
            ) : (
              <div className="sig-desktop-wallet-btn" style={{ width: 120, height: 36 }} aria-hidden="true" />
            )}

            {/* Mobile Nav Toggle */}
            <button
              ref={mobileToggleRef}
              type="button"
              className="sig-mobile-nav-toggle"
              aria-label={mobileNavOpen ? "Close navigation menu" : "Open navigation menu"}
              aria-expanded={mobileNavOpen}
              aria-controls="mobile-nav-drawer"
              onClick={() => setMobileNavOpen((prev) => !prev)}
            >
              {mobileNavOpen ? (
                <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M4 4L16 16M4 16L16 4" strokeLinecap="round" />
                </svg>
              ) : (
                <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M3 5H17M3 10H17M3 15H17" strokeLinecap="round" />
                </svg>
              )}
            </button>
          </div>
        </div>

        {/* Mobile Navigation Backdrop & Drawer */}
        {mobileNavOpen && (
          <>
            <div
              className="sig-mobile-backdrop sig-animate-fade"
              aria-hidden="true"
              onClick={() => {
                setMobileNavOpen(false);
                mobileToggleRef.current?.focus();
              }}
            />
            <div
              ref={mobileNavRef}
              id="mobile-nav-drawer"
              className="sig-mobile-drawer sig-animate-in"
              role="dialog"
              aria-label="Mobile Navigation"
              aria-modal="true"
            >
            <nav className="sig-mobile-drawer-links" aria-label="Mobile Navigation Links">
              {NAV_ITEMS.map((item) => (
                <a
                  key={item.href}
                  href={item.href}
                  className="sig-mobile-drawer-link"
                  onClick={() => {
                    setMobileNavOpen(false);
                    mobileToggleRef.current?.focus();
                  }}
                >
                  {item.label}
                </a>
              ))}
            </nav>

            <div className="sig-mobile-drawer-footer">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "0.75rem" }}>
                <span style={{ fontSize: "0.75rem", color: "var(--sig-text-slate)" }}>
                  {isConnected ? "Connected Network" : "Target Network"}
                </span>
                <span className="sig-badge sig-badge-mint">
                  {isConnected && activeChain
                    ? activeChain.id === hardhatLocal.id
                      ? `${activeChain.name} (Dev)`
                      : activeChain.name
                    : publicTargetChain.name}
                </span>
              </div>

              {mounted && (
                isConnected && address ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                    <div className="sig-wallet-address" style={{ justifyContent: "center" }}>
                      <span className={isCorrectNetwork ? "dot dot-active" : "dot dot-wrong"} aria-hidden="true" />
                      {shortenAddress(address)}
                    </div>
                    <button
                      type="button"
                      className="sig-btn sig-btn-secondary sig-btn-sm"
                      style={{ width: "100%" }}
                      onClick={() => {
                        disconnect();
                        setMobileNavOpen(false);
                      }}
                    >
                      Disconnect
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="sig-btn sig-btn-primary sig-btn-sm"
                    style={{ width: "100%" }}
                    onClick={() => {
                      setMobileNavOpen(false);
                      setWalletModalOpen(true);
                    }}
                  >
                    Connect Wallet
                  </button>
                )
              )}
            </div>
          </div>
        </>
      )}

      </header>

      {/* Dynamic EIP-6963 Wallet Selection Modal */}
      <WalletModal
        isOpen={walletModalOpen}
        onClose={() => setWalletModalOpen(false)}
      />
    </>
  );
}
