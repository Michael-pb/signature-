"use client";

import { LifecycleDiagram } from "./components/lifecycle-diagram";
import { PatternWaves } from "./components/pattern-waves";
import { SafetyNotice } from "./components/safety-notice";
import { SignatureMotif } from "./components/signature-motif";
import { VaultDashboard } from "./components/vault-dashboard";
import { VAULT_CONSTANTS, getLegacyFactoryAddress, getV2FactoryAddress } from "../lib/contracts/config";
import { useScrollReveal } from "../lib/hooks/use-scroll-reveal";
import { formatDuration, shortenAddress } from "../lib/utils";
import { xLayerTestnet } from "../lib/xlayer-testnet";

export default function HomePage() {
  useScrollReveal();

  // Factory status is reported per generation: the legacy v1 factory and
  // the automatic-delivery v2 factory are configured independently, and
  // each is shown with its own label (the deprecated single-address
  // constant only ever reflected the legacy factory and was misleading).
  const legacyFactoryAddress = getLegacyFactoryAddress(xLayerTestnet.id);
  const v2FactoryAddress = getV2FactoryAddress(xLayerTestnet.id);

  return (
    <>
      {/* ── Persistent Cryptographic Waves Background ─────────────────── */}
      <div className="sig-global-bg" aria-hidden="true">
        <PatternWaves
          preset="terminal"
          pattern="glyph"
          wave="ripple"
          spacing={12}
          depth={0.85}
          shine={1.0}
          contrast={1.5}
          speed={0.35}
          scale={1.15}
          direction={200}
          color="#CFF7D4"
          backgroundColor="#0B0F12"
          opacity={0.75}
          fade="none"
          interactive={true}
          cursorSize={70}
          cursorStrength={0.85}
        />
        <div className="sig-global-vignette" />
      </div>

      <main className="sig-container sig-main-content">
        {/* ── Section 1: Editorial Hero ───────────────────────────────────── */}
        <section id="overview" className="sig-hero sig-reveal sig-reveal-visible" aria-labelledby="hero-heading">
          <div className="sig-hero-grid sig-hero-grid-elevated">
            {/* Mobile-only eyebrow: on single-column layouts it sits above
                the signature card (the in-content eyebrow is hidden there).
                Desktop renders the in-content eyebrow only. */}
            <div className="sig-hero-eyebrow sig-hero-eyebrow-mobile">
              <span className="dot dot-mint" aria-hidden="true" />
              <span>X Layer Testnet · Contingency Protocol</span>
            </div>

            {/* Left Column: Headline & Intent */}
            <div className="sig-hero-content">
              <div className="sig-hero-eyebrow">
                <span className="dot dot-mint" aria-hidden="true" />
                <span>X Layer Testnet · Contingency Protocol</span>
              </div>

              <h1 id="hero-heading" className="sig-hero-title">
                Your assets. <span className="sig-highlight-mint">Your Legacy.</span>
              </h1>

              <p className="sig-hero-description">
                SIGNATURE is a check-in vault for digital assets. Check in to stay in control; if your deadlines pass, the available balance is delivered automatically to your designated beneficiary — they never have to submit a claim transaction.
              </p>

              <div className="sig-hero-actions">
                <a href="#dashboard" className="sig-btn sig-btn-primary">
                  Launch Vault View
                </a>
                <a href="#lifecycle" className="sig-btn sig-btn-secondary">
                  Protocol Mechanics
                </a>
              </div>

              {/* Time Continuity Schematic */}
              <div className="sig-schematic-track" aria-hidden="true">
                <div className="sig-schematic-node sig-schematic-node-active">
                  <span className="sig-schematic-dot" />
                  <span className="sig-schematic-label">Active State</span>
                  <span className="sig-schematic-sub">Owner Check-ins</span>
                </div>
                <div className="sig-schematic-connector">
                  <span className="sig-connector-beam sig-connector-beam-1" />
                </div>
                <div className="sig-schematic-node sig-schematic-node-grace">
                  <span className="sig-schematic-dot" />
                  <span className="sig-schematic-label">Grace Period</span>
                  <span className="sig-schematic-sub">Recovery Window</span>
                </div>
                <div className="sig-schematic-connector">
                  <span className="sig-connector-beam sig-connector-beam-2" />
                </div>
                <div className="sig-schematic-node sig-schematic-node-claimable">
                  <span className="sig-schematic-dot" />
                  <span className="sig-schematic-label">Claimable</span>
                  <span className="sig-schematic-sub">Beneficiary Claim</span>
                </div>
              </div>
            </div>

            {/* Right Column: Handcrafted Signature Vector Motif */}
            <div className="sig-hero-visual">
              <SignatureMotif />
            </div>
          </div>
        </section>

        {/* ── Section 2: Prominent Safety Notice ────────────────────────── */}
        <section id="safety-banner" className="sig-reveal" style={{ marginBottom: "3.5rem" }}>
          <SafetyNotice />
        </section>

        {/* ── Section 3: Protocol Mechanics & Lifecycle ─────────────────── */}
        <section id="lifecycle" className="sig-section sig-reveal" aria-labelledby="lifecycle-heading">
          <div className="sig-section-header">
            <div className="sig-badge sig-badge-mint" style={{ marginBottom: "0.5rem" }}>
              State Transitions
            </div>
            <h2 id="lifecycle-heading" className="sig-section-title">
              Vault Lifecycle &amp; State Progression
            </h2>
            <p className="sig-section-subtitle">
              Authoritative on-chain transitions evaluated strictly on block timestamps
            </p>
          </div>

          <LifecycleDiagram />
        </section>

        {/* ── Section 4: Trust & Operational Safety ─────────────────────── */}
        <section id="safety" className="sig-section sig-reveal" aria-labelledby="trust-heading">
          <div className="sig-section-header">
            <div className="sig-badge sig-badge-mint" style={{ marginBottom: "0.5rem" }}>
              Security Model
            </div>
            <h2 id="trust-heading" className="sig-section-title">
              Trust &amp; Operational Safety
            </h2>
            <p className="sig-section-subtitle">
              Deterministic boundaries governing non-custodial contingency execution
            </p>
          </div>

          <div className="sig-grid sig-grid-3 sig-reveal sig-reveal-stagger">
            <div className="sig-card">
              <div className="sig-card-header">
                <div className="sig-card-icon" aria-hidden="true">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  </svg>
                </div>
                <h3 className="sig-card-title">Inactivity vs. Proof of Death</h3>
              </div>
              <p className="sig-card-body">
                A missed check-in means only that an on-chain confirmation did not occur within the configured inactivity window.
                The protocol enforces automated timeout logic. It does not provide or constitute biological or legal verification of death.
              </p>
            </div>

            <div className="sig-card">
              <div className="sig-card-header">
                <div className="sig-card-icon" aria-hidden="true">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                    <path d="M7 11V7a5 5 0 0110 0v4" />
                  </svg>
                </div>
                <h3 className="sig-card-title">Beneficiary Control &amp; Locking</h3>
              </div>
              <p className="sig-card-body">
                The vault owner can freely update the beneficiary address at any time while the vault is in the Active state.
                Once the vault transitions into Grace or Claimable states, beneficiary modifications are immutably locked to protect designated recipients.
              </p>
            </div>

            <div className="sig-card">
              <div className="sig-card-header">
                <div className="sig-card-icon" aria-hidden="true">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2" />
                    <circle cx="9" cy="7" r="4" />
                    <path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75" />
                  </svg>
                </div>
                <h3 className="sig-card-title">Transaction-Driven Settlement</h3>
              </div>
              <p className="sig-card-body">
                Once the grace period expires, delivery is automatic: a keeper service — or anyone — triggers the contract, which always sends the full balance to the stored beneficiary. The triggerer pays the gas; the beneficiary submits no transaction and pays nothing.
                If forced OKB enters the vault later, it can be delivered the same way. (Vaults created by the legacy v1 factory keep the original manual claim flow and are labeled as such in the dashboard.)
              </p>
            </div>
          </div>
        </section>

        {/* ── Section 5: Vault Dashboard ─────────────────────────────────── */}
        <div id="dashboard-wrap" className="sig-reveal">
          <VaultDashboard />
        </div>

        {/* ── Section 6: Technical Reference & Hardware Roadmap ─────────── */}
        <section id="specifications" className="sig-section sig-reveal" aria-labelledby="specs-heading">
          <div className="sig-section-header">
            <div className="sig-badge sig-badge-slate" style={{ marginBottom: "0.5rem" }}>
              Technical Reference
            </div>
            <h2 id="specs-heading" className="sig-section-title">
              Protocol Configuration &amp; Technical Parameters
            </h2>
            <p className="sig-section-subtitle">
              X Layer Testnet chain specifications and immutable smart contract boundaries
            </p>
          </div>

          <div className="sig-card">
            <dl className="sig-dl sig-spec-grid">
              <div>
                <dt>Target Network</dt>
                <dd>{xLayerTestnet.name}</dd>
              </div>
              <div>
                <dt>Chain ID</dt>
                <dd className="sig-mono">{xLayerTestnet.id} (0x{xLayerTestnet.id.toString(16)})</dd>
              </div>
              <div>
                <dt>Native Gas Token</dt>
                <dd>{xLayerTestnet.nativeCurrency.name} ({xLayerTestnet.nativeCurrency.symbol})</dd>
              </div>
              <div>
                <dt>RPC Endpoint</dt>
                <dd className="sig-mono" style={{ fontSize: "0.8125rem" }}>
                  {xLayerTestnet.rpcUrls.default.http[0]}
                </dd>
              </div>
              <div>
                <dt>Minimum Inactivity Threshold</dt>
                <dd>{formatDuration(VAULT_CONSTANTS.MIN_INACTIVITY_PERIOD)} ({VAULT_CONSTANTS.MIN_INACTIVITY_PERIOD.toString()} seconds)</dd>
              </div>
              <div>
                <dt>Minimum Grace Period</dt>
                <dd>{formatDuration(VAULT_CONSTANTS.MIN_GRACE_PERIOD)} ({VAULT_CONSTANTS.MIN_GRACE_PERIOD.toString()} seconds)</dd>
              </div>
              <div>
                <dt>Maximum Configurable Period</dt>
                <dd>{formatDuration(VAULT_CONSTANTS.MAX_PERIOD)} (~10 years)</dd>
              </div>
              <div>
                <dt>TapeOut Hardware Verification</dt>
                <dd>
                  TAP-02 Combinational NAND Netlist (128-in / 2-out)
                  <span className="sig-spec-note">(Offline hardware co-design roadmap implementation)</span>
                </dd>
              </div>
              <div>
                <dt>Legacy V1 Factory (Manual Claim)</dt>
                <dd className="sig-mono" style={{ fontSize: "0.8125rem" }}>
                  {legacyFactoryAddress ? shortenAddress(legacyFactoryAddress) : "Not configured"}
                </dd>
              </div>
              <div>
                <dt>Automatic-Delivery V2 Factory</dt>
                <dd className="sig-mono" style={{ fontSize: "0.8125rem" }}>
                  {v2FactoryAddress ? shortenAddress(v2FactoryAddress) : "Not configured"}
                </dd>
              </div>
            </dl>
          </div>
        </section>
      </main>
    </>
  );
}
