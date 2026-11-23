"use client";

import { useEffect } from "react";

/**
 * Robust scroll-triggered reveal hook using native IntersectionObserver.
 * Observes `.sig-reveal` and `.sig-reveal-stagger` elements throughout the document.
 * When an element enters the viewport, it receives `.sig-reveal-visible`, triggering
 * deliberate transitions with staggered child cards.
 * Respects `prefers-reduced-motion` and provides immediate visibility fallback if observer is unsupported.
 */
export function useScrollReveal() {
  useEffect(() => {
    if (typeof window === "undefined") return;

    const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const elements = document.querySelectorAll<HTMLElement>(".sig-reveal, .sig-reveal-stagger");

    if (elements.length === 0) return;

    if (prefersReducedMotion || typeof window.IntersectionObserver === "undefined") {
      elements.forEach((el) => {
        el.classList.add("sig-reveal-visible");
      });
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const target = entry.target as HTMLElement;
            target.classList.add("sig-reveal-visible");
            // If target contains nested staggered containers, reveal them too
            const innerStaggers = target.querySelectorAll<HTMLElement>(".sig-reveal-stagger");
            innerStaggers.forEach((stagger) => stagger.classList.add("sig-reveal-visible"));
            observer.unobserve(target);
          }
        });
      },
      {
        threshold: 0.1,
        rootMargin: "0px 0px -50px 0px",
      }
    );

    elements.forEach((el) => {
      observer.observe(el);
      // Immediate check for elements already well within the initial viewport
      const rect = el.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.9 && rect.bottom > 0) {
        el.classList.add("sig-reveal-visible");
        const innerStaggers = el.querySelectorAll<HTMLElement>(".sig-reveal-stagger");
        innerStaggers.forEach((stagger) => stagger.classList.add("sig-reveal-visible"));
        observer.unobserve(el);
      }
    });

    return () => {
      observer.disconnect();
    };
  }, []);
}
