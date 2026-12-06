"use client";
import { LiquidMetal } from "@paper-design/shaders-react";
import { useEffect, useRef, useState } from "react";

// The Quva mark (design/quva-logo.svg) as one solid shape: the shader reads only the alpha.
const MARK =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
      '<path d="M12 16 L32 40 L52 16" fill="none" stroke="#000" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M22 16 L32 28 L42 16" fill="none" stroke="#000" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<circle cx="32" cy="51" r="5.5" fill="#000"/>' +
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
        colorTint="#93C5FD"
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
