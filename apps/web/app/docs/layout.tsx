import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { RootProvider } from "fumadocs-ui/provider/next";
import { Logo } from "@/components/Logo";
import { RibbonBackground } from "@/components/RibbonBackground";
import { dmSans, sora } from "@/lib/fonts";
import { source } from "@/lib/source";

const REPO = "https://github.com/lazyKid64/Quva";

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <RootProvider theme={{ enabled: false }}>
      {/* The landing page's animated ribbons, fixed behind the whole docs page. */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10">
        <RibbonBackground className="" />
      </div>
      <div className={`quva-docs ${sora.variable} ${dmSans.variable}`}>
        <DocsLayout
          tree={source.getPageTree()}
          nav={{
            title: (
              <span className="docs-brand flex items-center gap-2 font-bold text-ink">
                <Logo size={24} /> Quva docs
              </span>
            ),
            url: "/docs",
          }}
          links={[{ text: "Open the app", url: "/app" }]}
          githubUrl={REPO}
          themeSwitch={{ enabled: false }}
        >
          {children}
        </DocsLayout>
      </div>
    </RootProvider>
  );
}
