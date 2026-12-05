"use client";
import { useEffect, useRef } from "react";

/** Isometric blocks sliding along a dashed chain, the newest one lit. Drawn on a canvas behind the page header. */
export function BlockChainArt({ className = "" }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let w = 0;
    let h = 0;
    let raf = 0;
    let visible = true;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const draw = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      const gap = 92;
      const s = 21;
      const off = still ? 0 : (t * 22) % gap;
      const baseY = h / 2 + 10;
      for (let i = -1; i < 14; i++) {
        const bx = w - 50 - i * gap + off - gap;
        const by = baseY + (still ? 0 : Math.sin(t * 1.4 + i) * 3);
        if (bx < w * 0.3) continue;
        if (i >= 0) {
          ctx.strokeStyle = "rgba(15,118,110,0.4)";
          ctx.lineWidth = 1.2;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(bx - s * 0.9, by);
          ctx.lineTo(bx - gap + s * 0.9, by);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        const iso = (dx: number, dy: number, dz: number) => [bx + (dx - dz) * 0.87 * s, by + (dx + dz) * 0.5 * s - dy * s];
        const faces = [
          [iso(-1, 1, -1), iso(1, 1, -1), iso(1, 1, 1), iso(-1, 1, 1)],
          [iso(-1, 1, 1), iso(1, 1, 1), iso(1, -1, 1), iso(-1, -1, 1)],
          [iso(1, 1, -1), iso(1, 1, 1), iso(1, -1, 1), iso(1, -1, -1)],
        ];
        const fills = [i === 0 ? "rgba(94,234,212,0.8)" : "rgba(230,244,241,0.95)", "rgba(207,221,217,0.9)", "rgba(186,212,205,0.9)"];
        faces.forEach((face, k) => {
          ctx.fillStyle = fills[k];
          ctx.strokeStyle = "rgba(15,118,110,0.6)";
          ctx.beginPath();
          face.forEach(([x, y], m) => (m ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        });
      }
      // Fade the art out to the left (to transparent, so a glass panel shows through) so it never sits behind the title.
      const fade = ctx.createLinearGradient(0, 0, w, 0);
      fade.addColorStop(0.45, "rgba(0,0,0,0)");
      fade.addColorStop(0.68, "rgba(0,0,0,1)");
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = fade;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = "source-over";
    };

    // 30 frames a second is plenty for the slow slide.
    let last = 0;
    const loop = (ms: number) => {
      if (ms - last >= 1000 / 30 - 2) {
        last = ms;
        draw(ms / 1000);
      }
      if (!still && visible) raf = requestAnimationFrame(loop);
    };
    const start = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(loop);
    };

    const size = () => {
      const r = canvas.getBoundingClientRect();
      const d = Math.min(window.devicePixelRatio || 1, 1.5);
      w = r.width;
      h = r.height;
      canvas.width = w * d;
      canvas.height = h * d;
      ctx.setTransform(d, 0, 0, d, 0, 0);
      start();
    };
    const resize = new ResizeObserver(size);
    resize.observe(canvas);
    // Stop drawing while the header is scrolled out of view.
    const seen = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible) start();
    });
    seen.observe(canvas);

    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      seen.disconnect();
    };
  }, []);

  return <canvas ref={ref} aria-hidden="true" className={className} />;
}
