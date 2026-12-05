import type { NextConfig } from "next";
import { createMDX } from "fumadocs-mdx/next";

// Public addresses and URLs live in the repo-root .env.
try {
  process.loadEnvFile("../../.env");
} catch {
  // Use the process environment (for example on a host).
}

const nextConfig: NextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false },
  transpilePackages: ["shared"],
  // The Base Account SDK's Node entry pulls optional server-only packages, and the Altana panel's routes run the
  // Altana SDK on the server: keep them out of the server bundle.
  serverExternalPackages: ["@base-org/account", "altana", "@altananetwork/sdk"],
};

export default createMDX()(nextConfig);
