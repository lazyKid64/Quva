// The agent's Altana session, read live: valid / revoked / expired from the KeyStore and the account, the caps
// used in their current hour and day, expiry, and the last ledger rows.
import { NextResponse } from "next/server";
import { formatUnits } from "viem";
import { capUsage, explorerUrl, loadSession, readState, sessionState } from "altana";
import { altanaEnv } from "@/lib/altana";

export const dynamic = "force-dynamic";

const usdc = (v: bigint) => formatUnits(v, 6);

export async function GET() {
  try {
    const cfg = altanaEnv();
    const { session, file } = loadSession(cfg.sessionFile, cfg.key("ALTANA_SESSION_KEY"));
    const ledger = readState(cfg.stateFile).ledger;
    const [state, caps] = await Promise.all([sessionState(cfg, session, file), capUsage(cfg, session, ledger)]);
    return NextResponse.json({
      network: cfg.network.name,
      wallet: session.walletAddress,
      sessionKey: session.signer.address,
      state,
      expiresAt: session.expiry,
      revokeTx: file.revokeTx,
      explorer: explorerUrl(cfg, session),
      txExplorer: `${cfg.network.config.explorer}/tx/`,
      caps: caps.map((c) => ({ period: c.period, limit: usdc(c.limit), spent: usdc(c.spent), remaining: usdc(c.remaining) })),
      recent: ledger.slice(-8).reverse(),
    });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
