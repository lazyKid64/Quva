import type { Metadata } from "next";
import { Inter_Tight, JetBrains_Mono, Space_Grotesk } from "next/font/google";
import "./globals.css";

const mono = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "500", "600", "700", "800"], style: ["normal", "italic"], variable: "--font-jetbrains" });
const tight = Inter_Tight({ subsets: ["latin"], weight: ["800"], variable: "--font-inter-tight" });
const grotesk = Space_Grotesk({ subsets: ["latin"], weight: ["700"], variable: "--font-space-grotesk" });

export const metadata: Metadata = {
  title: "Quva",
  description: "Spending limits for AI agents, enforced onchain.",
  icons: { icon: "/quva-logo.svg" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${mono.variable} ${tight.variable} ${grotesk.variable}`}>
      <body>{children}</body>
    </html>
  );
}
