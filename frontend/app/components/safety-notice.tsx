"use client";

/**
 * Core Safety Notice Banner.
 *
 * "Inactivity is not proof of death."
 *
 * This manifesto component must appear prominently to clarify that
 * the vault executes automated inactivity and grace timeouts. It does
 * not detect death or constitute a legal finding of death.
 */
export function SafetyNotice() {
  return (
    <aside className="sig-safety-card" role="note" aria-label="Important safety notice">
      <div className="sig-safety-indicator" aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="8" x2="12" y2="12" />
          <line x1="12" y1="16" x2="12.01" y2="16" />
        </svg>
      </div>
      <div className="sig-safety-content">
        <h2 className="sig-safety-title">Inactivity is not proof of death.</h2>
        <p className="sig-safety-text">
          SIGNATURE is an inactivity-based contingency mechanism, not a biological death detector.
          A missed check-in means only that the vault owner did not confirm on-chain activity within the configured period.
          After the subsequent grace period elapses, the designated beneficiary must actively submit a transaction to claim the available vault balance.
          This automated timeout does not determine whether the owner is alive or deceased, and does not constitute a legal finding of death.
        </p>
      </div>
    </aside>
  );
}
