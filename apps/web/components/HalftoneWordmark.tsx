"use client";
import { useEffect, useRef } from "react";

/**
 * The halftone "quva" wordmark for the landing footer, ported from halftone(canvas, "word") in
 * design/Main.dc.html. Dots are pushed by the pointer and by a click ring, then spring back.
 * With prefers-reduced-motion the dots stay still. The word fills the width. If the parent has an element
 * marked data-wordmark-clear, the parent's height is set so the tallest letters start on that element's
 * top edge.
 */
export function HalftoneWordmark() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => (ref.current ? halftone(ref.current) : undefined), []);
  return <canvas ref={ref} aria-hidden="true" className="absolute inset-0 block h-full w-full" />;
}

function halftone(canvas: HTMLCanvasElement): () => void {
  const root = canvas.parentElement;
  const ctx = canvas.getContext("2d");
  if (!root || !ctx) return () => {};
  const bg = "#0F1A17", inkHex = "#E6F4F1", ink = [230, 244, 241], warm = [20, 184, 166];
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let w = 0, h = 0, dpr = 1, px = -1e5, py = -1e5, raf = 0, awake = true, alive = true;
  let grain: HTMLCanvasElement | null = null;
  let dots = new Float32Array(0), count = 0;
  let ring = { x: 0, y: 0, t: -1 };
  const gap = 6;

  const layout = () => {
    w = Math.max(1, root.offsetWidth);
    h = Math.max(1, root.offsetHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const cols = Math.ceil(w / gap), rows = Math.ceil(h / gap), tmp: number[] = [];
    const mask = document.createElement("canvas");
    mask.width = w;
    mask.height = h;
    const m = mask.getContext("2d", { willReadFrequently: true });
    if (!m) return;
    const fam = getComputedStyle(document.documentElement).getPropertyValue("--font-space-grotesk") || "Arial";
    const family = `${fam}, "Space Grotesk", Inter, Arial, sans-serif`;
    m.font = `700 100px ${family}`;
    const probe = m.measureText("quva");
    const fit = ((w * 1.02) / probe.width) * 100;
    // The baseline sits at h + .2 × ascent, so the tallest letters (l, h) start at h - .8 × ascent.
    const clear = root.querySelector<HTMLElement>("[data-wordmark-clear]");
    if (clear) {
      const ascent = ((probe.actualBoundingBoxAscent || 72) * fit) / 100;
      const want = Math.round(clear.offsetTop + 0.8 * ascent);
      if (Math.abs(want - h) > 1) {
        root.style.height = `${want}px`; // the ResizeObserver lays out again at the new height
        return;
      }
    }
    m.font = `700 ${fit}px ${family}`;
    const box = m.measureText("quva");
    const cap = box.actualBoundingBoxAscent || fit * 0.72;
    m.fillStyle = "#000";
    m.fillText("quva", (w - box.width) / 2, h + cap * 0.2);
    const img = m.getImageData(0, 0, w, h).data;
    for (let gy = 0; gy < rows; gy++)
      for (let gx = 0; gx < cols; gx++) {
        const hx = gx * gap + gap / 2, hy = gy * gap + gap / 2;
        let sum = 0;
        for (let sy = 0; sy < 3; sy++)
          for (let sx = 0; sx < 3; sx++) {
            const x = Math.min(w - 1, Math.floor(gx * gap + (sx + 0.5) * 2));
            const y = Math.min(h - 1, Math.floor(gy * gap + (sy + 0.5) * 2));
            sum += img[(y * w + x) * 4 + 3];
          }
        const cov = sum / 2295;
        if (cov < 0.06) continue;
        tmp.push(hx, hy, 0, 0, hx, hy, Math.sqrt(Math.min(1, cov)) * gap * 0.56);
      }
    dots = new Float32Array(tmp);
    count = tmp.length / 7;
    grain = document.createElement("canvas");
    grain.width = 256;
    grain.height = 256;
    const g = grain.getContext("2d");
    if (g) {
      const id = g.createImageData(256, 256);
      for (let i = 0; i < id.data.length; i += 4) {
        const v = Math.random() * 255;
        id.data[i] = id.data[i + 1] = id.data[i + 2] = v;
        id.data[i + 3] = Math.random() < 0.5 ? 0 : 255;
      }
      g.putImageData(id, 0, 0);
    }
    awake = true;
  };

  const draw = (now: number) => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    const ringAge = ring.t < 0 ? 1e9 : now - ring.t, ringR = ringAge * 0.9, r = reduced ? 0 : 80;
    let moving = false;
    for (let i = 0; i < count; i++) {
      const j = i * 7, hx = dots[j + 4], hy = dots[j + 5];
      let x = dots[j], y = dots[j + 1], vx = dots[j + 2], vy = dots[j + 3];
      if (!reduced) {
        if (ringAge < 900) {
          const dx = hx - ring.x, dy = hy - ring.y, d = Math.sqrt(dx * dx + dy * dy) + 0.001;
          const band = 1 - Math.min(1, Math.abs(d - ringR) / 26);
          if (band > 0) {
            const f = band * 3.2 * (1 - ringAge / 900);
            vx += (dx / d) * f;
            vy += (dy / d) * f;
          }
        }
        const ddx = x - px, ddy = y - py, d2 = ddx * ddx + ddy * ddy;
        if (d2 < r * r) {
          const d = Math.sqrt(d2) + 0.001, f = (1 - d / r) * 2.6;
          vx += (ddx / d) * f;
          vy += (ddy / d) * f;
        }
        vx = (vx + (hx - x) * 0.05) * 0.84;
        vy = (vy + (hy - y) * 0.05) * 0.84;
        x += vx;
        y += vy;
        if (Math.abs(vx) + Math.abs(vy) > 0.02 || Math.abs(x - hx) + Math.abs(y - hy) > 0.05) moving = true;
        else {
          x = hx;
          y = hy;
          vx = 0;
          vy = 0;
        }
        dots[j] = x;
        dots[j + 1] = y;
        dots[j + 2] = vx;
        dots[j + 3] = vy;
      }
      const k = Math.min(1, Math.hypot(x - hx, y - hy) / 28);
      ctx.fillStyle =
        k > 0.02
          ? `rgb(${Math.round(ink[0] + (warm[0] - ink[0]) * k)},${Math.round(ink[1] + (warm[1] - ink[1]) * k)},${Math.round(ink[2] + (warm[2] - ink[2]) * k)})`
          : inkHex;
      ctx.beginPath();
      ctx.arc(x, y, dots[j + 6], 0, 6.2832);
      ctx.fill();
    }
    if (grain) {
      ctx.globalAlpha = 0.045;
      ctx.globalCompositeOperation = "overlay";
      const pat = ctx.createPattern(grain, "repeat");
      if (pat) {
        ctx.fillStyle = pat;
        ctx.fillRect(0, 0, w, h);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    }
    awake = moving || ringAge < 900 || px > -1e4;
  };

  const loop = (now: number) => {
    raf = 0;
    if (!alive) return;
    draw(now);
    if (awake) raf = requestAnimationFrame(loop);
  };
  const wake = () => {
    awake = true;
    if (!raf) raf = requestAnimationFrame(loop);
  };
  const local = (e: PointerEvent) => {
    const b = root.getBoundingClientRect();
    const s = root.offsetWidth ? b.width / root.offsetWidth : 1;
    return [(e.clientX - b.left) / s, (e.clientY - b.top) / s];
  };
  const onMove = (e: PointerEvent) => {
    [px, py] = local(e);
    wake();
  };
  const onLeave = () => {
    px = py = -1e5;
    wake();
  };
  const onDown = (e: PointerEvent) => {
    if (reduced || (e.target as Element | null)?.closest?.("a,button")) return;
    const [x, y] = local(e);
    ring = { x, y, t: performance.now() };
    wake();
  };

  layout();
  draw(performance.now());
  root.addEventListener("pointermove", onMove);
  root.addEventListener("pointerleave", onLeave);
  root.addEventListener("pointerdown", onDown);
  const ro = new ResizeObserver(() => {
    layout();
    wake();
  });
  ro.observe(root);
  document.fonts?.ready.then(() => {
    if (alive) {
      layout();
      wake();
    }
  });
  return () => {
    alive = false;
    cancelAnimationFrame(raf);
    ro.disconnect();
    root.removeEventListener("pointermove", onMove);
    root.removeEventListener("pointerleave", onLeave);
    root.removeEventListener("pointerdown", onDown);
  };
}
