"use client";
import { useEffect } from "react";

/**
 * Drives the landing choreography. One scroll listener reads each stage's progress as a target; a
 * requestAnimationFrame loop eases the shown progress toward it (so wheel steps glide instead of jumping)
 * and writes every animated quantity as a custom property on the stage that uses it (see app/landing.css),
 * only when its value changes. Writing them on :root restyled the whole page every frame and made scrolling
 * stutter. DOM text and classes change only when a derived index changes. One IntersectionObserver reveals the per-word layer.
 */

const RECEIPT_STATUS = [
  "Agent calls authorize(task 1, ClimaAPI, 0.05 tUSD8)",
  "Checks 1 to 6 pass: under threshold, seller already paid",
  "Vault approves one EIP-3009 digest, valid for 300 s",
  "Seller collects with the vault's ERC-1271 signature",
  "Settled: 0.05 tUSD8 booked as spent on task 1",
];

const RECEIPT_VALUES: Record<string, string[]> = {
  checks: ["pending", "6 / 6 passed", "6 / 6 passed", "6 / 6 passed", "6 / 6 passed"],
  sig: ["pending", "pending", "valid 300 s", "used", "used"],
  status: ["pending", "authorized", "authorized", "collected", "settled"],
};

const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

function progress(el: Element | null): number {
  if (!el) return 0;
  const r = el.getBoundingClientRect();
  const travel = r.height - window.innerHeight;
  return travel > 0 ? clamp(-r.top / travel) : 0;
}

export function LandingMotion() {
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const stage = (name: string) => document.querySelector(`[data-stage="${name}"]`);
    const hero = stage("hero");
    const manifesto = stage("manifesto");
    const rail = stage("rail");
    const receipt = stage("receipt");
    const band = stage("band");
    const track = document.querySelector<HTMLElement>("[data-rail-track]");
    const cues = Array.from(document.querySelectorAll<HTMLElement>("[data-cue]"));
    const status = document.querySelector<HTMLElement>("[data-status]");
    const vals = Array.from(document.querySelectorAll<HTMLElement>("[data-val]"));

    // Last value written per stage and property, so unchanged values cost nothing.
    const written = new Map<string, string>();
    const put = (el: Element | null, name: string, value: string) => {
      if (!(el instanceof HTMLElement) || written.get(name) === value) return;
      written.set(name, value);
      el.style.setProperty(name, value);
    };

    let phase = -1;
    let chapter = -1;

    const setPhase = (i: number) => {
      if (i === phase) return;
      phase = i;
      cues.forEach((c) => c.classList.toggle("lm-on", Number(c.dataset.cue) <= i));
      if (status) status.textContent = RECEIPT_STATUS[i];
      vals.forEach((v) => {
        const text = RECEIPT_VALUES[v.dataset.val ?? ""]?.[i] ?? "";
        v.textContent = text;
        v.toggleAttribute("data-pending", text === "pending");
      });
    };

    const setChapter = (i: number) => {
      if (i === chapter) return;
      chapter = i;
      // ThreeLocks reads the attribute on mount and the event afterwards.
      if (band instanceof HTMLElement) band.dataset.chapter = String(i);
      window.dispatchEvent(new CustomEvent("lm:chapter", { detail: i }));
    };

    // ---- reveal layer
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          e.target.classList.add("lm-in");
          io.unobserve(e.target);
        }
      },
      { threshold: 0.12 },
    );
    const revealables = document.querySelectorAll(".lm-words, [data-rev]");
    if (reduced) revealables.forEach((el) => el.classList.add("lm-in"));
    else revealables.forEach((el) => io.observe(el));

    if (reduced) {
      setPhase(RECEIPT_STATUS.length - 1);
      setChapter(2);
      return () => io.disconnect();
    }

    // ---- scroll layer
    let railTravel = 0;
    const measure = () => {
      if (!track?.parentElement) return;
      // The row starts after its container's left padding and should end with the same margin on the
      // right. clientWidth excludes the vertical scrollbar, which innerWidth would count as visible.
      const pad = parseFloat(getComputedStyle(track.parentElement).paddingLeft) || 0;
      railTravel = Math.max(0, track.scrollWidth + 2 * pad - document.documentElement.clientWidth);
    };

    // Shown progress per stage, eased toward the scroll target with a ~110 ms time constant.
    const shown = { h: 0, m: 0, r: 0, p: 0, b: 0 };
    const target = { ...shown };
    const readTargets = () => {
      target.h = progress(hero);
      target.m = progress(manifesto);
      target.r = progress(rail);
      target.p = progress(receipt);
      target.b = progress(band);
    };

    const write = () => {
      const h = shown.h;
      put(hero, "--hero-type-y", `${(-90 * easeOut(h)).toFixed(2)}px`);
      put(hero, "--hero-type-scale", (1 - 0.26 * h * h).toFixed(4));
      put(hero, "--hero-type-alpha", (1 - clamp((h - 0.25) / 0.6)).toFixed(4));
      put(hero, "--hero-meta-alpha", (1 - clamp(h * 2.5)).toFixed(4));

      const m = shown.m;
      put(manifesto, "--manifesto-wipe", `${(clamp((m - 0.08) / 0.78) * 100).toFixed(2)}%`);
      put(manifesto, "--manifesto-scale", (1 + 0.05 * m).toFixed(4));

      const r = clamp((shown.r - 0.06) / 0.88);
      put(rail, "--rail-shift", `${(-r * railTravel).toFixed(1)}px`);
      put(rail, "--rail-meter", r.toFixed(4));

      const p = shown.p;
      const enter = easeOut(clamp(p / 0.15));
      put(receipt, "--receipt-alpha", enter.toFixed(4));
      put(receipt, "--receipt-enter", `${(38 * (1 - enter)).toFixed(2)}px`);
      put(receipt, "--receipt-scale", (0.78 + 0.22 * easeOut(clamp(p / 0.25))).toFixed(4));
      put(receipt, "--receipt-cut", clamp((p - 0.86) / 0.1).toFixed(4));
      put(receipt, "--receipt-meter", p.toFixed(4));
      put(receipt, "--receipt-copy-x", `${(-24 * p).toFixed(2)}px`);
      setPhase(Math.min(RECEIPT_STATUS.length - 1, Math.floor(clamp((p - 0.15) / 0.68) * RECEIPT_STATUS.length)));

      const b = shown.b;
      put(band, "--band-y", `${(-4 + 8 * b).toFixed(3)}%`);
      put(band, "--band-scale", (1.1 - 0.045 * b).toFixed(4));
      setChapter(Math.min(2, Math.floor(b * 3)));
    };

    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const k = 1 - Math.exp(-dt / 0.11);
      let moving = false;
      for (const key of Object.keys(shown) as (keyof typeof shown)[]) {
        const d = target[key] - shown[key];
        if (Math.abs(d) < 0.0004) shown[key] = target[key];
        else {
          shown[key] += d * k;
          moving = true;
        }
      }
      write();
      raf = moving ? requestAnimationFrame(tick) : 0;
    };
    const onScroll = () => {
      readTargets();
      if (raf) return;
      last = performance.now();
      raf = requestAnimationFrame(tick);
    };
    const onResize = () => {
      measure();
      onScroll();
    };

    measure();
    readTargets();
    Object.assign(shown, target);
    write();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return null;
}
