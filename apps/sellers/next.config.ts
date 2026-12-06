import type { NextConfig } from "next";

// Secrets and addresses live in the repo-root .env.
process.loadEnvFile("../../.env");

const nextConfig: NextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
