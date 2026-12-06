"use client";

import * as React from "react";
import { useThree } from "@react-three/fiber";

export type ThemeMode = "auto" | "light" | "dark";

const FALLBACK = {
  light: { primaryColor: "#171717", mutedColor: "#737373" },
  dark: { primaryColor: "#fafafa", mutedColor: "#a3a3a3" },
};

/** Resolves any CSS colour (hex, rgb, hsl, oklch...) to a hex string three.js can parse. */
function toHex(value: string, fallback: string): string {
  if (!value) return fallback;
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return fallback;
  ctx.fillStyle = fallback;
  ctx.fillStyle = value;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Reads shadcn's `--primary` and `--muted-foreground` from the scene's canvas element, so the scene follows
 * the CSS variables in force where it is placed (a wrapper can override them). Falls back to neutral
 * light or dark colours when the variables are missing.
 */
export function useShadcnTheme(theme: ThemeMode) {
  const canvas = useThree((s) => s.gl.domElement);
  const [colors, setColors] = React.useState(FALLBACK.light);

  React.useEffect(() => {
    const dark =
      theme === "dark" || (theme === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const base = dark ? FALLBACK.dark : FALLBACK.light;
    const style = getComputedStyle(canvas);
    setColors({
      primaryColor: toHex(style.getPropertyValue("--primary").trim(), base.primaryColor),
      mutedColor: toHex(style.getPropertyValue("--muted-foreground").trim(), base.mutedColor),
    });
  }, [canvas, theme]);

  return colors;
}
