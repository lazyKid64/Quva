/** design/quva-logo.svg (option F, "Bounded block"). `light` is the navbar variant on dark backgrounds. */
export function Logo({ size = 28, light = false }: { size?: number; light?: boolean }) {
  const frame = light ? "#5EEAD4" : "#0F766E";
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <path d="M32 6 L54 19 V45 L32 58 L10 45 V19 Z" fill="none" stroke={frame} strokeWidth="5.5" strokeLinejoin="round" />
      <path d="M21 32 C27 23 33 41 39 32 L45 32" fill="none" stroke="#14B8A6" strokeWidth="5.5" strokeLinecap="round" />
      <circle cx="21" cy="32" r="5" fill={frame} />
    </svg>
  );
}
