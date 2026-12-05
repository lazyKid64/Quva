import { AppShell } from "@/components/AppShell";
import { Providers } from "@/components/Providers";
import { sora } from "@/lib/fonts";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <Providers>
      <div className={`quva-app ${sora.variable}`}>
        <AppShell>{children}</AppShell>
      </div>
    </Providers>
  );
}
