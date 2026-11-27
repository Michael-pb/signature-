"use client";

import { useRef, useState, type KeyboardEvent } from "react";

interface Step {
  number: string;
  badge: string;
  badgeClass: string;
  title: string;
  summary: string;
  rules: string[];
  ownerStatus: string;
  beneficiaryStatus: string;
  trigger: string;
}

const LIFECYCLE_STEPS: Step[] = [
  {
    number: "01",
    badge: "Initialization",
    badgeClass: "sig-badge-mint",
    title: "Configure & Deposit",
    summary:
      "The vault owner creates a personal contingency clone, defines custom inactivity and grace parameters, designates an initial beneficiary, and funds the vault with native OKB.",
    rules: [
      "Custom Inactivity Period: minimum 600 seconds (10 minutes), up to ~10 years.",
      "Custom Grace Period: minimum 300 seconds (5 minutes), up to ~10 years.",
      "Designate an initial beneficiary address (must be valid, non-self).",
      "Owner deliberately deposits native OKB to fund the vault.",
    ],
    ownerStatus: "Full administrative control; parameters locked upon deployment.",
    beneficiaryStatus: "Designated recipient; receives funds automatically when the vault becomes Claimable.",
    trigger: "Factory vault deployment + initial funding transaction.",
  },
  {
    number: "02",
    badge: "Phase 0 · Active",
    badgeClass: "sig-badge-active",
    title: "Operational Heartbeat",
    summary:
      "Normal vault state. Routine owner transactions refresh the inactivity timer. The owner retains exclusive ownership and withdrawal authority.",
    rules: [
      "Owner calls checkIn() periodically to reset the inactivity deadline.",
      "Depositing native OKB or withdrawing funds also refreshes the heartbeat timer.",
      "Owner can change the designated beneficiary at any time while in Active state.",
      "Delivery is strictly locked and rejected by the smart contract.",
    ],
    ownerStatus: "Full control: check in, deposit, withdraw, or update beneficiary.",
    beneficiaryStatus: "Inactive spectator; delivery strictly locked.",
    trigger: "Continuous routine owner confirmation before deadline elapses.",
  },
  {
    number: "03",
    badge: "Phase 1 · Grace",
    badgeClass: "sig-badge-grace",
    title: "Inactivity Recovery Window",
    summary:
      "Triggered automatically when the inactivity deadline passes without owner confirmation. A protected countdown allowing owner recovery.",
    rules: [
      "Smart contract automatically evaluates timestamp > lastActivity + inactivityPeriod.",
      "Beneficiary changes are locked to prevent arbitrary alterations during warning.",
      "Owner recovery is protected: owner can still call checkIn(), deposit, or withdraw to restore Active status.",
      "Delivery remains locked until the entire grace period has elapsed.",
    ],
    ownerStatus: "Recovery window: check-in, deposit, or withdrawal restores Active state.",
    beneficiaryStatus: "Delivery locked; beneficiary address is immutably protected.",
    trigger: "Block timestamp exceeds inactivity threshold without owner action.",
  },
  {
    number: "04",
    badge: "Phase 2 · Claimable",
    badgeClass: "sig-badge-claimable",
    title: "Contingency Settlement",
    summary:
      "Activated once the grace period expires without owner intervention. Delivery is then automatic: anyone may trigger it, and the contract sends the full balance directly to the stored beneficiary.",
    rules: [
      "Occurs only when block timestamp exceeds grace deadline.",
      "A keeper service (or anyone) calls the permissionless executeClaim() — no recipient can be chosen or redirected.",
      "The contract always transfers the available balance to the stored beneficiary; the caller only pays gas.",
      "The beneficiary submits no transaction. If additional or forced OKB enters the vault later, it can be delivered the same way.",
    ],
    ownerStatus: "Vault control disabled; owner funding actions rejected.",
    beneficiaryStatus: "Receives the full vault balance automatically; no claim transaction needed.",
    trigger: "Grace period expiration + permissionless delivery trigger (keeper or anyone).",
  },
];

export function LifecycleDiagram() {
  const [activeStep, setActiveStep] = useState<number>(0);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // WAI-ARIA tablist keyboard navigation
  function handleTabKeyDown(e: KeyboardEvent<HTMLButtonElement>, currentIdx: number) {
    let nextIdx = currentIdx;

    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      nextIdx = (currentIdx + 1) % LIFECYCLE_STEPS.length;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      nextIdx = (currentIdx - 1 + LIFECYCLE_STEPS.length) % LIFECYCLE_STEPS.length;
    } else if (e.key === "Home") {
      e.preventDefault();
      nextIdx = 0;
    } else if (e.key === "End") {
      e.preventDefault();
      nextIdx = LIFECYCLE_STEPS.length - 1;
    }

    if (nextIdx !== currentIdx) {
      setActiveStep(nextIdx);
      tabRefs.current[nextIdx]?.focus();
    }
  }

  const current = LIFECYCLE_STEPS[activeStep];

  return (
    <div className="sig-lifecycle-section" aria-label="Vault Lifecycle Overview">
      {/* Visual Step Progress Bar */}
      <div className="sig-lifecycle-progress" aria-hidden="true">
        {LIFECYCLE_STEPS.map((step, idx) => (
          <div key={step.number} className="sig-progress-segment">
            <div
              className={`sig-progress-node ${activeStep === idx ? "sig-progress-node-active" : activeStep > idx ? "sig-progress-node-past" : ""}`}
            >
              <span>{step.number}</span>
            </div>
            {idx < LIFECYCLE_STEPS.length - 1 && (
              <div
                className={`sig-progress-line ${activeStep > idx ? "sig-progress-line-active" : ""}`}
              />
            )}
          </div>
        ))}
      </div>

      {/* Accessible Tablist */}
      <div className="sig-lifecycle-tabs" role="tablist" aria-label="Vault Lifecycle Stages">
        {LIFECYCLE_STEPS.map((step, idx) => (
          <button
            key={step.number}
            ref={(el) => { tabRefs.current[idx] = el; }}
            type="button"
            role="tab"
            aria-selected={activeStep === idx}
            aria-controls={`step-panel-${idx}`}
            id={`step-tab-${idx}`}
            tabIndex={activeStep === idx ? 0 : -1}
            className={`sig-lifecycle-tab ${activeStep === idx ? "sig-lifecycle-tab-active" : ""}`}
            onClick={() => setActiveStep(idx)}
            onKeyDown={(e) => handleTabKeyDown(e, idx)}
          >
            <span className="sig-lifecycle-tab-num">{step.number}</span>
            <span className="sig-lifecycle-tab-name">{step.title}</span>
          </button>
        ))}
      </div>

      {/* Active Step Card */}
      <div
        id={`step-panel-${activeStep}`}
        role="tabpanel"
        aria-labelledby={`step-tab-${activeStep}`}
        className="sig-card sig-lifecycle-card sig-animate-fade"
        key={activeStep}
      >
        <div className="sig-lifecycle-card-top">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBottom: "0.4rem", flexWrap: "wrap" }}>
              <span className={`sig-badge ${current.badgeClass}`}>
                {current.badge}
              </span>
              <span className="sig-mono sig-lifecycle-trigger">
                Trigger: {current.trigger}
              </span>
            </div>
            <h3 className="sig-lifecycle-card-title">
              {current.number}. {current.title}
            </h3>
          </div>
          <span className="sig-lifecycle-counter">
            Stage {activeStep + 1} of {LIFECYCLE_STEPS.length}
          </span>
        </div>

        <p className="sig-lifecycle-summary">{current.summary}</p>

        <div className="sig-lifecycle-details-grid">
          {/* Rules */}
          <div className="sig-lifecycle-col">
            <h4 className="sig-lifecycle-col-heading">Protocol Execution Rules</h4>
            <ul className="sig-lifecycle-rule-list">
              {current.rules.map((rule, i) => (
                <li key={i}>{rule}</li>
              ))}
            </ul>
          </div>

          {/* Role Status */}
          <div className="sig-lifecycle-col">
            <h4 className="sig-lifecycle-col-heading">Authority &amp; Access Controls</h4>
            <div className="sig-lifecycle-role-box">
              <div className="sig-role-row">
                <span className="sig-role-title">Vault Owner Authority</span>
                <p className="sig-role-desc">{current.ownerStatus}</p>
              </div>
              <div className="sig-role-row" style={{ marginTop: "0.85rem" }}>
                <span className="sig-role-title">Designated Beneficiary Rights</span>
                <p className="sig-role-desc">{current.beneficiaryStatus}</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
