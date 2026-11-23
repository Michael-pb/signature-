import { xLayerTestnet } from "../../lib/xlayer-testnet";

/**
 * Footer with security disclaimers, testnet specifications, and explorer links.
 */
export function Footer() {
  return (
    <footer className="sig-footer" role="contentinfo">
      <div className="sig-container sig-footer-inner">
        <div className="sig-footer-top">
          <div className="sig-wordmark" style={{ fontSize: "1rem" }}>
            <span className="sig-wordmark-icon" style={{ width: 22, height: 22 }} aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 18 18" fill="none">
                <path d="M9 1.5L15.5 5.25V12.75L9 16.5L2.5 12.75V5.25L9 1.5Z" stroke="var(--sig-mint)" strokeWidth="1.5" />
                <path d="M9 5.5V12.5M6 9H12" stroke="var(--sig-mint)" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </span>
            <span className="sig-wordmark-text">Signature</span>
          </div>

          <div className="sig-footer-links">
            <a
              href={xLayerTestnet.blockExplorers.default.url}
              target="_blank"
              rel="noopener noreferrer"
              className="sig-footer-link"
            >
              {xLayerTestnet.blockExplorers.default.name} ↗
            </a>
            <a
              href="https://www.okx.com/xlayer"
              target="_blank"
              rel="noopener noreferrer"
              className="sig-footer-link"
            >
              About X Layer ↗
            </a>
          </div>
        </div>

        <div className="sig-footer-bottom">
          <p className="sig-footer-text">
            SIGNATURE is an inactivity-based contingency vault on {xLayerTestnet.name}.
            <br />
            A missed check-in is not proof of death. Inactivity reflects automated on-chain timeouts, not biological verification.
          </p>
          <p className="sig-footer-subtext sig-mono">
            Testnet only · Chain ID {xLayerTestnet.id} (0x{xLayerTestnet.id.toString(16)}) · Native Gas Token: {xLayerTestnet.nativeCurrency.symbol}
          </p>
        </div>
      </div>
    </footer>
  );
}
