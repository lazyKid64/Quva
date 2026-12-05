#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerAltanaTools } from "./altana.js";
import { registerVaultTools } from "./vault.js";

const server = new McpServer({ name: "quva-mcp", version: "0.1.0" });

// QUVA_BACKEND=altana pays from an Altana session on Celo; the default is the QuvaVault on Base Sepolia.
if (process.env.QUVA_BACKEND === "altana") {
  try {
    registerAltanaTools(server);
  } catch (err) {
    // stdout is the MCP channel, so errors go to stderr.
    console.error(`quva-mcp: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
} else {
  registerVaultTools(server);
}

await server.connect(new StdioServerTransport());
