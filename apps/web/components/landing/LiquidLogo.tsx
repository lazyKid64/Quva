"use client";
import { LiquidMetal } from "@paper-design/shaders-react";
import { useEffect, useRef, useState } from "react";

// The Quva mark (design/quva-logo.svg) as one solid shape: the shader reads only the alpha.
const MARK =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
      '<path d="M32 6 L54 19 V45 L32 58 L10 45 V19 Z" fill="none" stroke="#000" stroke-width="6.5" stroke-linejoin="round"/>' +
      '<path d="M21 32 C27 23 33 41 39 32 L45 32" fill="none" stroke="#000" stroke-width="6.5" stroke-linecap="round"/>' +
      '<circle cx="21" cy="32" r="5.5" fill="#000"/>' +
      "</svg>",
  );

/** The Quva mark in teal-tinted liquid metal. Animates only while on screen. */
export function LiquidLogo({ className }: { className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    setReduced(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={box} aria-hidden="true" className={className}>
      <LiquidMetal
        image={MARK}
        colorBack="#00000000"
        colorTint="#5EEAD4"
        shiftRed={0.3}
        shiftBlue={0.3}
        repetition={2}
        softness={0.1}
        distortion={0.07}
        contour={0.4}
        angle={70}
        scale={1}
        fit="contain"
        speed={visible && !reduced ? 1 : 0}
        style={{ width: "100%", height: "100%" }}
      />
    </div>
  );
}
