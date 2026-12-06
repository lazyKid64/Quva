// Starts a local fork of Aevum (SPEC 11): real tUSD8 and state, chain id 440050, Shanghai rules, port 8555.
// Forking only reads from AEVUM_RPC: it needs no tokens and sends nothing to Aevum.
//   pnpm local:chain     (leave it running, then `pnpm local:setup` in another terminal)
import { spawn } from "node:child_process";

process.loadEnvFile(".env");
const rpc = process.env.AEVUM_RPC;
if (!rpc) {
  console.error("Set AEVUM_RPC in .env first (see .env.example).");
  process.exit(1);
}

const anvil = spawn(
  "anvil",
  ["--fork-url", rpc, "--hardfork", "shanghai", "--chain-id", "440050", "--port", "8555"],
  { stdio: "inherit" },
);
anvil.on("exit", (code) => process.exit(code ?? 0));
