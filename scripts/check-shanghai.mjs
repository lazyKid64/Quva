#!/usr/bin/env node
// Adapted from QDay aevum-starter-kit tools/check-shanghai.mjs (https://github.com/qday-io/aevum-starter-kit),
// MIT License, Copyright (c) 2026 PQA Labs.
// Fails if any contract compiled from contracts/src uses an opcode Aevum (Shanghai EVM) doesn't have.
// Usage: node scripts/check-shanghai.mjs [contracts/out]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const CANCUN_ONLY = { 0x49: "BLOBHASH", 0x4a: "BLOBBASEFEE", 0x5c: "TLOAD", 0x5d: "TSTORE", 0x5e: "MCOPY" };
// STOP, JUMP, RETURN, REVERT, INVALID: an instruction after one of these is reached only by a jump (a JUMPDEST).
const HALTS = new Set([0x00, 0x56, 0xf3, 0xfd, 0xfe]);
const outDir = process.argv[2] ?? "contracts/out";

function* artifacts(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* artifacts(p);
    else if (name.endsWith(".json")) yield p;
  }
}

// Walk real instructions, skipping PUSH data and the trailing CBOR metadata.
function findBad(hex, hasMetadata = true) {
  const code = Buffer.from(hex.replace(/^0x/, ""), "hex");
  if (code.length === 0) return [];
  const metaLen = hasMetadata && code.length >= 2 ? code.readUInt16BE(code.length - 2) + 2 : 0;
  const end = metaLen < code.length ? code.length - metaLen : code.length;
  const bad = [];
  let prev = -1;
  for (let i = 0; i < end; i++) {
    const op = code[i];
    // solc ends the code with a halting instruction then INVALID (0xfe); what follows is data (constants that the
    // code CODECOPYs), never executed. Stop there instead of reading the data as opcodes.
    if (op === 0xfe && HALTS.has(prev)) break;
    if (CANCUN_ONLY[op]) bad.push(`${CANCUN_ONLY[op]} at byte ${i}`);
    if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
    prev = op;
  }
  return bad;
}

let checked = 0;
let failed = 0;
for (const file of artifacts(outDir)) {
  const a = JSON.parse(readFileSync(file, "utf8"));
  const source = Object.keys(a.metadata?.settings?.compilationTarget ?? {})[0] ?? "";
  if (!source.startsWith("src/")) continue; // only our contracts, not forge-std/test helpers
  const runtime = (a.deployedBytecode?.object ?? "").replace(/^0x/, "");
  let creation = (a.bytecode?.object ?? "").replace(/^0x/, "");
  // Creation code is the constructor followed by the runtime code. Walking it as one stream can lose instruction
  // alignment where they meet, so check the constructor part on its own (the runtime is checked anyway).
  if (runtime && creation.endsWith(runtime)) creation = creation.slice(0, creation.length - runtime.length);
  for (const [kind, hex] of [["runtime", runtime], ["creation", creation]]) {
    if (!hex) continue;
    checked++;
    const bad = kind === "creation" && runtime && a.bytecode.object.endsWith(runtime) ? findBad(hex, false) : findBad(hex);
    if (bad.length) {
      failed++;
      console.error(`✗ ${source} (${kind}): ${bad.join(", ")}`);
    }
  }
}
if (checked === 0) {
  console.error(`No artifacts from src/ found in ${outDir}. Run \`forge build\` first.`);
  process.exit(1);
}
if (failed) {
  console.error("\nThese opcodes don't exist on Aevum. Set evm_version = \"shanghai\" in foundry.toml.");
  process.exit(1);
}
console.log(`✓ ${checked} bytecode blobs checked: Shanghai-safe.`);
