/** design/quva-logo.svg ("Funnel V"). `light` is the navbar variant on dark backgrounds. */
export function Logo({ size = 28, light = false }: { size?: number; light?: boolean }) {
  const frame = light ? "#93C5FD" : "#1D4ED8";
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <path d="M12 16 L32 40 L52 16" fill="none" stroke={frame} strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M22 16 L32 28 L42 16" fill="none" stroke="#3B82F6" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="32" cy="51" r="5" fill="#3B82F6" />
    </svg>
  );
}
