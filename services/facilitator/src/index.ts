// Self-hosted x402 facilitator for the auth-capture scheme on Base Sepolia (SPEC 11, docs/AUTH_CAPTURE.md).
// The public facilitator does not offer auth-capture, so this one does, with the scheme from @x402/evm.
// Its key is the escrow operator (captureAuthorizer) and the delegated receiver authorizer: it calls
// escrow.authorize when a buyer pays, then capture (or void) when the seller's handler finishes.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createWalletClient, http, isHex, publicActions } from "viem";
import { nonceManager, privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { x402Facilitator } from "@x402/core/facilitator";
import { toFacilitatorEvmSigner } from "@x402/evm";
import { AuthCaptureEvmScheme, InMemoryAuthCaptureDelegatedAuthStorage } from "@x402/evm/auth-capture/facilitator";

try {
  process.loadEnvFile("../../.env");
} catch {
  // Use the process environment.
}

const { BASE_SEPOLIA_RPC: rpc, FACILITATOR_KEY: key } = process.env;
const port = Number(process.env.FACILITATOR_PORT || 4022);
if (!rpc || !key || !isHex(key) || key.length !== 66) {
  console.error("facilitator: set BASE_SEPOLIA_RPC and FACILITATOR_KEY (a 32-byte 0x key) in .env");
  process.exit(1);
}

const account = privateKeyToAccount(key, { nonceManager });
const client = createWalletClient({ account, chain: baseSepolia, transport: http(rpc) }).extend(publicActions);
const signer = toFacilitatorEvmSigner(Object.assign(client, { address: account.address }) as never);

const scheme = new AuthCaptureEvmScheme(signer, {
  authorizerSigner: {
    address: account.address,
    signTypedData: (args) => account.signTypedData(args as never),
  },
  // One service talks to this facilitator (apps/sellers), so every caller has the same identity: the
  // capture or void of a payment is accepted from whoever authorised it.
  resolveCallerIdentity: () => "quva-sellers",
  delegatedAuthStorage: new InMemoryAuthCaptureDelegatedAuthStorage(),
  onStorageError: (err, network, hash) => log(`storage error ${network} ${hash}: ${String(err)}`),
});
const facilitator = new x402Facilitator().register("eip155:84532", scheme);

const log = (msg: string) => console.log(`${new Date().toISOString()} ${msg}`);

async function body(req: IncomingMessage): Promise<{ paymentPayload: never; paymentRequirements: never }> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/supported") return send(res, 200, facilitator.getSupported());
    if (req.method === "POST" && req.url === "/verify") {
      const { paymentPayload, paymentRequirements } = await body(req);
      const result = await facilitator.verify(paymentPayload, paymentRequirements);
      log(`verify ${result.isValid ? "ok" : result.invalidReason}`);
      return send(res, 200, result);
    }
    if (req.method === "POST" && req.url === "/settle") {
      const { paymentPayload, paymentRequirements } = await body(req);
      const result = await facilitator.settle(paymentPayload, paymentRequirements);
      log(`settle ${result.success ? `ok tx=${result.transaction}` : result.errorReason}`);
      return send(res, 200, result);
    }
    send(res, 404, { error: "not found" });
  } catch (err) {
    log(`${req.method} ${req.url} failed: ${err instanceof Error ? err.message : String(err)}`);
    send(res, 500, { error: "facilitator error" });
  }
}).listen(port, () => log(`facilitator ${account.address} on http://localhost:${port}`));
