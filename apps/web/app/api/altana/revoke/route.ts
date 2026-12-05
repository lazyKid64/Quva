// Revokes the agent's Altana session with the owner's admin key from .env, in one transaction. Local demo only:
// refused in production and from anywhere but this machine. Elsewhere, run scripts/altana/revoke-session.ts.
import { NextResponse, type NextRequest } from "next/server";
import { signerFromPrivateKey } from "@altananetwork/sdk";
import { revokeAgentSession } from "altana";
import { altanaEnv } from "@/lib/altana";

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

export async function POST(req: NextRequest) {
  if (process.env.NODE_ENV === "production" || !LOCAL.has(req.nextUrl.hostname)) {
    return NextResponse.json({ error: "Revoke from this page works only locally. Run: node scripts/altana/revoke-session.ts" }, { status: 403 });
  }
  try {
    const cfg = altanaEnv();
    const result = await revokeAgentSession(cfg, signerFromPrivateKey(cfg.key("ALTANA_ADMIN_KEY")));
    return NextResponse.json({ status: result.status, tx: result.transactionHash });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
