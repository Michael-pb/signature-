"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Interactive 3D Digital Identity & Signature Card.
 *
 * Visual Direction:
 * - Dimensional physical card with realistic depth, layered graphite surfaces,
 *   subtle specular lighting, and perspective.
 * - Interactive 3D tilt tracking pointer movement with smooth spring-back on exit.
 * - Tactile static 3D resting angle for touch devices.
 * - Scroll-triggered stroke drawing animation: waits approximately 2 seconds AFTER
 *   the card enters the viewport before drawing the signature naturally.
 * - Respects prefers-reduced-motion: renders completed signature without delay or tilt.
 */
const RESTING_TILT = { rotX: 2, rotY: -3, glareX: 50, glareY: 50, active: false };

export function SignatureMotif() {
  const [tilt, setTilt] = useState(RESTING_TILT);
  const [strokeStatus, setStrokeStatus] = useState<"waiting" | "delaying" | "animating" | "drawn">("waiting");

  const cardRef = useRef<HTMLDivElement>(null);
  const isInteractingRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const hasTriggeredRef = useRef(false);
  const delayTimerRef = useRef<NodeJS.Timeout | null>(null);
  const drawTimerRef = useRef<NodeJS.Timeout | null>(null);

  // Scroll-triggered signature drawing with 2-second delay
  useEffect(() => {
    if (typeof window === "undefined") return;

    const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReducedMotion) {
      setStrokeStatus("drawn");
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !hasTriggeredRef.current) {
          hasTriggeredRef.current = true;
          observer.disconnect();

          setStrokeStatus("delaying");
          // Wait approximately 2 seconds after becoming visible before starting stroke drawing
          delayTimerRef.current = setTimeout(() => {
            setStrokeStatus("animating");
            drawTimerRef.current = setTimeout(() => {
              setStrokeStatus("drawn");
            }, 2200);
          }, 2000);
        }
      },
      {
        threshold: 0.25,
      }
    );

    if (cardRef.current) {
      observer.observe(cardRef.current);
    }

    return () => {
      observer.disconnect();
      if (delayTimerRef.current) clearTimeout(delayTimerRef.current);
      if (drawTimerRef.current) clearTimeout(drawTimerRef.current);
    };
  }, []);

  const updateTilt = (clientX: number, clientY: number) => {
    const card = cardRef.current;
    if (!card) return;

    const rect = card.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    // Relative offset from card center, clamped to card bounds
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, clientY - rect.top));
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;

    // Constrained rotation: max ~8 degrees for subtle, sophisticated feel
    const rotX = -((y - centerY) / centerY) * 8;
    const rotY = ((x - centerX) / centerX) * 8;
    const glareX = (x / rect.width) * 100;
    const glareY = (y / rect.height) * 100;

    setTilt({ rotX, rotY, glareX, glareY, active: true });
  };

  // Pointer event handlers supporting mouse, pen, and touch
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    isInteractingRef.current = true;
    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Fallback if setPointerCapture is unsupported
    }
    updateTilt(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse") {
      updateTilt(e.clientX, e.clientY);
    } else if (isInteractingRef.current && (activePointerIdRef.current === null || activePointerIdRef.current === e.pointerId)) {
      updateTilt(e.clientX, e.clientY);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current === null || activePointerIdRef.current === e.pointerId) {
      isInteractingRef.current = false;
      activePointerIdRef.current = null;
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
      setTilt(RESTING_TILT);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current === null || activePointerIdRef.current === e.pointerId) {
      isInteractingRef.current = false;
      activePointerIdRef.current = null;
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
      setTilt(RESTING_TILT);
    }
  };

  const handlePointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse") {
      setTilt(RESTING_TILT);
    } else if (!isInteractingRef.current) {
      setTilt(RESTING_TILT);
    }
  };

  const isDrawn = strokeStatus === "animating" || strokeStatus === "drawn";

  return (
    <div className="sig-motif-wrapper" aria-hidden="true">
      <div
        ref={cardRef}
        className={`sig-motif-card ${tilt.active ? "sig-motif-card-interactive" : ""}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={handlePointerLeave}
        style={{
          transform: `perspective(1000px) rotateX(${tilt.rotX.toFixed(2)}deg) rotateY(${tilt.rotY.toFixed(2)}deg) scale3d(${tilt.active ? 1.02 : 1}, ${tilt.active ? 1.02 : 1}, 1)`,
        }}
      >
        {/* Dynamic Specular Lighting Layer */}
        <div
          className="sig-motif-glare"
          style={{
            opacity: tilt.active ? 1 : 0,
            background: `radial-gradient(circle at ${tilt.glareX}% ${tilt.glareY}%, rgba(207, 247, 212, 0.22) 0%, rgba(255, 255, 255, 0.08) 35%, transparent 68%)`,
          }}
        />

        {/* Ambient Holographic Radial Layer */}
        <div className="sig-motif-sheen" />

        <div className="sig-motif-content-layer">
          <div className="sig-motif-header">
            <div className="sig-motif-seal">
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                <circle cx="7" cy="7" r="6" stroke="var(--sig-mint)" strokeWidth="1.2" />
                <path d="M4.5 7L6.2 8.7L9.5 5.3" stroke="var(--sig-mint)" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="sig-motif-seal-text">INTENT, PRESERVED</span>
            </div>
            <span className="sig-mono sig-motif-hash">DESIGN SPECIFICATION</span>
          </div>

          {/* Dynamic handwritten signature SVG canvas */}
          <div className="sig-motif-canvas">
            <svg
              viewBox="0 0 340 110"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              className={`sig-motif-svg ${isDrawn ? "sig-motif-drawn" : ""}`}
            >
              {/* Background guide lines representing formal document rule lines */}
              <line x1="20" y1="85" x2="320" y2="85" stroke="var(--sig-border)" strokeWidth="1" strokeDasharray="3 3" />
              <line x1="20" y1="45" x2="320" y2="45" stroke="var(--sig-border-subtle)" strokeWidth="1" strokeDasharray="2 4" />

              {/* Hand-drawn signature path with flourish and terminal dot */}
              <path
                d="M 35,75 C 45,35 60,18 70,24 C 80,30 65,85 55,88 C 45,90 55,60 78,55 C 95,50 115,58 125,50 C 135,42 128,70 140,68 C 152,65 160,42 170,40 C 180,38 185,62 195,60 C 205,58 220,30 230,26 C 242,22 235,72 250,70 C 265,68 285,45 305,48 C 315,50 310,75 300,82 C 285,92 240,95 210,93 C 180,91 140,88 115,86"
                stroke="var(--sig-mint)"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="sig-motif-stroke-main"
              />
              {/* Secondary flourish cross stroke */}
              <path
                d="M 60,52 C 105,48 180,42 245,46"
                stroke="var(--sig-mint)"
                strokeWidth="1.6"
                strokeLinecap="round"
                className="sig-motif-stroke-cross"
              />
              {/* Terminal seal accent */}
              <circle cx="312" cy="52" r="3" fill="var(--sig-mint)" className="sig-motif-dot" />
            </svg>
          </div>

          <div className="sig-motif-footer">
            <span className="sig-motif-caption">Autonomous Contingency Mandate</span>
            <span className="sig-motif-timestamp sig-mono">X LAYER TESTNET · 1952</span>
          </div>
        </div>
      </div>
    </div>
  );
}
