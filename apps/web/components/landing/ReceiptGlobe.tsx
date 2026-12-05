"use client";

import type { CSSProperties } from "react";
import dynamic from "next/dynamic";

// three.js loads only in the browser, after the page, so it adds nothing to the first paint.
const Globe = dynamic(() => import("@/components/ui/globe"), { ssr: false });

/** The dotted globe behind the receipt stage, in Quva teal on the dark ground. */
export function ReceiptGlobe() {
  return (
    <div
      className="lm-globe pointer-events-none absolute inset-0"
      style={{ "--primary": "#5EEAD4", "--muted-foreground": "#14B8A6" } as CSSProperties}
    >
      <Globe className="h-full w-full" dots={2200} speed={0.35} size={0.03} theme="dark" />
    </div>
  );
}
