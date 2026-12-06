import type { CSSProperties } from "react";

/** Splits text into per-word spans that rise on a 38 ms stagger once the block scrolls into view. */
export function Words({ text, start = 0 }: { text: string; start?: number }) {
  return (
    <span className="lm-words">
      {text.split(" ").map((word, i) => (
        <span key={i}>
          <span className="lm-w" style={{ "--i": start + i } as CSSProperties}>
            {word}
          </span>{" "}
        </span>
      ))}
    </span>
  );
}

/** Props for an element that reveals on its own staggered delay. */
export function rev(index: number, step = 60) {
  return { "data-rev": "", style: { "--d": `${index * step}ms` } as CSSProperties };
}
