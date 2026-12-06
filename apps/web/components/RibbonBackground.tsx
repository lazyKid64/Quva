"use client";
import { useEffect, useRef } from "react";

/**
 * Three light-green ribbons drawn with a multiply blend, pushed by the pointer, with a shockwave on click.
 * Ported from the ribbon() method in design/*.dc.html. Fills its positioned parent.
 * With prefers-reduced-motion it draws one still frame. It pauses while the page scrolls (redrawing a
 * full-screen canvas every frame made scrolling stutter) and resumes 150 ms after scrolling stops.
 * The ribbons drift slowly, so it draws at most 30 frames a second, at no more than 1.5x pixel density.
 * The pointer is read from the window, so the ribbons still react when the canvas sits under other content.
 */
export function RibbonBackground({ className = "-z-10" }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => (ref.current ? ribbon(ref.current) : undefined), []);
  return <canvas ref={ref} aria-hidden="true" className={`pointer-events-none absolute inset-0 block h-full w-full ${className}`} />;
}

interface Ribbon {
  y: number;
  amp: number;
  f: number;
  s: number;
  ph: number;
  rgb: string;
  n: number;
  spread: number;
}

const RIBBONS: Ribbon[] = [
  { y: 0.3, amp: 0.1, f: 1.1, s: 0.00022, ph: 0.0, rgb: "74,222,128", n: 22, spread: 54 },
  { y: 0.52, amp: 0.14, f: 0.8, s: 0.00016, ph: 2.1, rgb: "134,239,172", n: 18, spread: 70 },
  { y: 0.74, amp: 0.09, f: 1.4, s: 0.00026, ph: 4.2, rgb: "52,211,153", n: 20, spread: 44 },
];

const wave = (u: number, t: number, r: Ribbon) =>
  Math.sin(u * r.f * 6.28 + (t * r.s * 1000) / 60 + r.ph) * 0.6 +
  Math.sin(u * r.f * 14.4 - (t * r.s * 1.7 * 1000) / 60 + r.ph * 2) * 0.25 +
  Math.sin(u * r.f * 3.1 + (t * r.s * 0.6 * 1000) / 60 + r.ph * 0.5) * 0.4;

const FRAME_MS = 1000 / 30 - 2;

function ribbon(canvas: HTMLCanvasElement): () => void {
  const root = canvas.parentElement;
  const ctx = canvas.getContext("2d");
  if (!root || !ctx) return () => {};
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let w = 0, h = 0, dpr = 1, raf = 0, last = 0, alive = true, visible = true, scrolling = false;
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  let px = -1e5, py = -1e5, mx = -1e5, my = -1e5;
  let shock = { x: 0, y: 0, t: -1 };

  const layout = () => {
    w = Math.max(1, root.offsetWidth);
    h = Math.max(1, root.offsetHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  };

  const draw = (now: number) => {
    const t = (now / 1000) * 60;
    mx += (px - mx) * 0.12;
    my += (py - my) * 0.12;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "#F6FAF9";
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "multiply";
    ctx.lineWidth = 1.2;
    const age = shock.t < 0 ? 1e9 : now - shock.t;
    const ringR = age * 0.7;
    const sFade = Math.max(0, 1 - age / 1400);
    for (const r of RIBBONS) {
      for (let k = 0; k < r.n; k++) {
        const q = k / (r.n - 1) - 0.5;
        const a = 0.12 + 0.5 * (1 - Math.abs(q) * 2);
        ctx.strokeStyle = `rgba(${r.rgb},${a.toFixed(3)})`;
        ctx.beginPath();
        for (let x = 0; x <= w + 8; x += 8) {
          const u = x / w;
          const c = h * (r.y + r.amp * wave(u, t, r));
          const width = r.spread * (0.55 + 0.45 * Math.sin(u * 4 + t * 0.006 + r.ph));
          let y = c + q * width * 2 + Math.sin(u * 9 + k * 0.35 + t * 0.01) * 6 * (1 - Math.abs(q));
          const dx = x - mx, dy = y - my, d = Math.hypot(dx, dy) + 0.001;
          if (d < 160) {
            const f = 1 - d / 160;
            y += (dy / d) * f * f * 46;
          }
          if (sFade > 0) {
            const sd = Math.hypot(x - shock.x, y - shock.y);
            const band = 1 - Math.abs(sd - ringR) / 70;
            if (band > 0) y += band * 34 * sFade * (y - shock.y >= 0 ? 1 : -1);
          }
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
    ctx.globalCompositeOperation = "source-over";
  };

  const loop = (now: number) => {
    raf = 0;
    if (!alive || !visible || scrolling) return;
    if (now - last >= FRAME_MS) {
      last = now;
      draw(now);
    }
    if (!reduced) raf = requestAnimationFrame(loop);
  };
  const wake = () => {
    if (!raf && alive && visible && !scrolling) raf = requestAnimationFrame(loop);
  };
  const onScroll = () => {
    scrolling = true;
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      scrolling = false;
      wake();
    }, 150);
  };
  const local = (e: PointerEvent) => {
    const b = root.getBoundingClientRect();
    const s = root.offsetWidth ? b.width / root.offsetWidth : 1;
    return [(e.clientX - b.left) / s, (e.clientY - b.top) / s];
  };
  const onMove = (e: PointerEvent) => {
    [px, py] = local(e);
    if (mx < -1e4) {
      mx = px;
      my = py;
    }
  };
  const onLeave = () => {
    px = py = mx = my = -1e5;
  };
  const onDown = (e: PointerEvent) => {
    if ((e.target as Element | null)?.closest?.("a,button,input,select,textarea")) return;
    const [x, y] = local(e);
    shock = { x, y, t: performance.now() };
  };

  layout();
  draw(performance.now());
  wake();
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("pointermove", onMove, { passive: true });
  document.documentElement.addEventListener("pointerleave", onLeave);
  window.addEventListener("pointerdown", onDown, { passive: true });
  const ro = new ResizeObserver(() => {
    layout();
    if (reduced) draw(performance.now());
  });
  ro.observe(root);
  const io = new IntersectionObserver((en) => {
    visible = en[0] ? en[0].isIntersecting : true;
    if (visible) wake();
  });
  io.observe(root);
  return () => {
    alive = false;
    cancelAnimationFrame(raf);
    clearTimeout(scrollTimer);
    window.removeEventListener("scroll", onScroll);
    ro.disconnect();
    io.disconnect();
    window.removeEventListener("pointermove", onMove);
    document.documentElement.removeEventListener("pointerleave", onLeave);
    window.removeEventListener("pointerdown", onDown);
  };
}
