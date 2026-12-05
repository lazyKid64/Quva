// The owner's side of the Altana backend's offchain rules: answer approval requests and lift the breaker.
// Usage:
//   node scripts/altana/owner.ts pending
//   node scripts/altana/owner.ts approve <requestId>
//   node scripts/altana/owner.ts reject <requestId>
//   node scripts/altana/owner.ts unpause
//   node scripts/altana/owner.ts reallow <sellerAddress>
import { isAddress, isAddressEqual } from "viem";
import { loadAltanaEnv, now, readState, writeState } from "altana";

process.loadEnvFile(".env");
const { stateFile } = loadAltanaEnv();
const [command, arg] = process.argv.slice(2);
const state = readState(stateFile);
const t = now();

if (command === "pending") {
  const pending = Object.values(state.approvals).filter((a) => a.status === "Pending" && a.expiresAt > t);
  console.log(pending.length ? JSON.stringify(pending, null, 2) : "No pending requests.");
} else if (command === "approve" || command === "reject") {
  const a = arg ? state.approvals[arg] : undefined;
  if (!a || a.status !== "Pending" || a.expiresAt <= t) throw new Error("No pending, unexpired request with that id.");
  a.status = command === "approve" ? "Granted" : "Rejected";
  state.ledger.push({ at: t, kind: command === "approve" ? "approval_granted" : "approval_rejected", requestId: a.requestId, seller: a.seller });
  console.log(`${a.status}: ${a.requestId}`);
} else if (command === "unpause") {
  state.paused = false;
  state.ledger.push({ at: t, kind: "unpaused" });
  console.log("Unpaused.");
} else if (command === "reallow" && arg && isAddress(arg)) {
  state.disabledSellers = state.disabledSellers.filter((s) => !isAddressEqual(s, arg));
  state.ledger.push({ at: t, kind: "seller_reallowed", seller: arg });
  console.log(`Reallowed ${arg}.`);
} else {
  console.log("Usage: owner.ts pending | approve <requestId> | reject <requestId> | unpause | reallow <seller>");
  process.exit(1);
}
writeState(stateFile, state);
