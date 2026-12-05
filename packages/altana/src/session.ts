// The agent's Altana session. The file holds only the public half (serializeSession); the session key lives in
// .env as ALTANA_SESSION_KEY. Both are git-ignored.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseAbi, type Hex } from "viem";
import {
  accountHasKey,
  altanaExplorerWalletUrl,
  checkX402SpendCap,
  deserializeSession,
  keyHashForSessionOrKey,
  keyIdForSessionOrKey,
  serializeSession,
  signerFromPrivateKey,
  type SerializedSession,
  type Session,
  type Signer,
} from "@altananetwork/sdk";
import { altanaClient, publicClientFor, type AltanaEnv } from "./config.js";
import type { LedgerRow } from "./policy.js";

export interface SessionFile {
  session: SerializedSession;
  grantTx?: Hex;
  revokedAt?: number;
  revokeTx?: Hex;
}

export function readSessionFile(path: string): SessionFile {
  if (!existsSync(path)) throw new Error(`No Altana session at ${path}. Run scripts/altana/grant-session.ts first.`);
  return JSON.parse(readFileSync(path, "utf8")) as SessionFile;
}

export function writeSessionFile(path: string, file: SessionFile): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
}

export function saveSession(path: string, session: Session, grantTx?: Hex): void {
  writeSessionFile(path, { session: serializeSession(session), grantTx });
}

/** The live session, rebuilt from the file and the session key. */
export function loadSession(path: string, sessionKey: Hex): { session: Session; file: SessionFile } {
  const file = readSessionFile(path);
  return { session: deserializeSession(file.session, signerFromPrivateKey(sessionKey)), file };
}

export type SessionState = "active" | "expired" | "revoked";

const keyStoreAbi = parseAbi(["function isValidKey(address user, bytes32 keyId) view returns (bool)"]);

/**
 * Read live from chain on every call: expired by the clock; revoked when the KeyStore no longer lists the key as
 * valid or the account no longer holds it; otherwise active.
 */
export async function sessionState(cfg: AltanaEnv, session: Session, file: SessionFile): Promise<SessionState> {
  if (session.expiry <= Math.floor(Date.now() / 1000)) return "expired";
  if (file.revokedAt) return "revoked";
  const client = publicClientFor(cfg);
  const [valid, held] = await Promise.all([
    client.readContract({
      address: cfg.network.config.keyStore,
      abi: keyStoreAbi,
      functionName: "isValidKey",
      args: [session.walletAddress, keyIdForSessionOrKey(session)],
    }),
    accountHasKey(client, session.walletAddress, keyHashForSessionOrKey(session)),
  ]);
  return valid && held ? "active" : "revoked";
}

/** The wallet's page on the Altana Keystore Explorer, where its keys and their state are public. */
export function explorerUrl(cfg: AltanaEnv, session: Session): string {
  return altanaExplorerWalletUrl(cfg.network.config, session.walletAddress);
}

export interface CapReading {
  period: string;
  limit: bigint;
  /** Unix seconds the cap's current period started (UTC-aligned, as the account computes it). */
  periodStart: number;
  /** Recorded by the account for this key: transfers through execute, and relay fees. */
  onChain: bigint;
  /** x402 payments in the period. The account never sees these; counted from the ledger. */
  x402: bigint;
  spent: bigint;
  remaining: bigint;
}

/**
 * The session's USDC caps in their current period. The account's own reading, plus x402 payments, which only
 * the signer can count: the SDK counts them in memory per process, the ledger counts them across restarts, and
 * the larger of the two is used. Read with a zero-amount payment, so nothing is counted.
 */
export async function capUsage(cfg: AltanaEnv, session: Session, ledger: readonly LedgerRow[]): Promise<CapReading[]> {
  const status = await checkX402SpendCap(
    session,
    { scheme: "exact", network: cfg.network.caip2, asset: cfg.network.usdc, amount: "0", payTo: session.walletAddress },
    { network: cfg.network.config, publicClient: publicClientFor(cfg) },
  );
  return status.caps.map((c) => {
    const logged = ledger
      .filter((r) => r.kind === "paid" && r.via === "x402" && r.at >= c.periodStart && r.sessionKey === session.signer.address)
      .reduce((sum, r) => sum + BigInt(r.amount ?? "0"), 0n);
    const x402 = logged > c.spentX402 ? logged : c.spentX402;
    const spent = c.spentOnChain + x402;
    return {
      period: c.period,
      limit: c.limit,
      periodStart: c.periodStart,
      onChain: c.spentOnChain,
      x402,
      spent,
      remaining: spent >= c.limit ? 0n : c.limit - spent,
    };
  });
}

/**
 * Revokes the agent's session with the owner's admin key, by its public key, and records the revoke in the
 * session file. From the next check on, the session reads as revoked and every payment is blocked.
 */
export async function revokeAgentSession(cfg: AltanaEnv, admin: Signer) {
  const file = readSessionFile(cfg.sessionFile);
  const client = altanaClient(cfg);
  const wallet = await client.createWallet({ signer: admin });
  const result = await client.revokeSession({ wallet, signer: admin, session: file.session.publicKey });
  // The relay confirms before every public node has the block: wait until our reads see the key gone.
  const reader = publicClientFor(cfg);
  const keyHash = keyHashForSessionOrKey(file.session.publicKey);
  for (let i = 0; i < 20 && (await accountHasKey(reader, wallet.address, keyHash)); i++) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  writeSessionFile(cfg.sessionFile, { ...file, revokedAt: Math.floor(Date.now() / 1000), revokeTx: result.transactionHash });
  return result;
}
