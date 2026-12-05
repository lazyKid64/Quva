"use client";

import * as React from "react";
import { Canvas, type CanvasProps } from "@react-three/fiber";

import type { ThemeMode } from "@/components/ui/globe-utils/use-shadcn-theme";

export type SceneContainerProps = {
  children: React.ReactNode;
  className?: string;
  theme?: ThemeMode;
  /** "night" lights the scene softly, "day" fully. Unlit materials look the same in both. */
  environment?: "night" | "day";
  camera?: [number, number, number];
  fov?: number;
};

/**
 * A transparent three.js canvas that fills its box. It renders only while on screen, and draws a single
 * still frame under prefers-reduced-motion.
 */
export function SceneContainer({
  children,
  className,
  theme = "auto",
  environment = "night",
  camera = [0, 0, 6],
  fov = 45,
}: SceneContainerProps) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [frameloop, setFrameloop] = React.useState<CanvasProps["frameloop"]>("never");

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const io = new IntersectionObserver(([entry]) => {
      setFrameloop(entry?.isIntersecting ? (reduced ? "demand" : "always") : "never");
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={ref} className={className} data-theme={theme} aria-hidden="true">
      <Canvas
        frameloop={frameloop}
        dpr={[1, 2]}
        gl={{ alpha: true, antialias: true }}
        camera={{ position: camera, fov }}
        style={{ pointerEvents: "none" }}
        // The scene takes no pointer events, so it never needs its page offset: measuring on scroll would
        // re-render React on every scroll.
        resize={{ scroll: false }}
      >
        <ambientLight intensity={environment === "day" ? 1 : 0.4} />
        {children}
      </Canvas>
    </div>
  );
}
