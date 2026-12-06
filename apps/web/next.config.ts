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
};

export default createMDX()(nextConfig);
