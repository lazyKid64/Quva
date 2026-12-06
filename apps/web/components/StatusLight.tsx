/** SPEC 15: green when active, amber when an approval is waiting, red when stopped (paused, closed, frozen, cut off). */
export type Light = "green" | "amber" | "red";

const STYLE: Record<Light, { dot: string; bg: string; fg: string }> = {
  green: { dot: "#10B981", bg: "#D1FAE5", fg: "#065F46" },
  amber: { dot: "#F59E0B", bg: "#FEF3C7", fg: "#92400E" },
  red: { dot: "#EF4444", bg: "#FEE2E2", fg: "#991B1B" },
};

export function lightOf(stopped: boolean, waiting: boolean): Light {
  return stopped ? "red" : waiting ? "amber" : "green";
}

export function StatusLight({ light, label, big = false }: { light: Light; label: string; big?: boolean }) {
  const s = STYLE[light];
  const size = big ? 12 : 8;
  return (
    <span
      role="status"
      className={`inline-flex items-center gap-2 whitespace-nowrap rounded-full font-semibold ${big ? "px-3.5 py-2 text-sm" : "px-2 py-0.5 text-xs"}`}
      style={{ background: s.bg, color: s.fg }}
    >
      <span className="relative inline-flex" style={{ width: size, height: size }}>
        {light !== "red" && (
          <span className="absolute inline-flex size-full animate-ping rounded-full opacity-60" style={{ background: s.dot }} />
        )}
        <span className="relative inline-flex rounded-full" style={{ width: size, height: size, background: s.dot }} />
      </span>
      {label}
    </span>
  );
}
