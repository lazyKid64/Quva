// Self-hosted x402 facilitator for the exact scheme on Aevum (SPEC 9.1). QDay publishes no facilitator, and x402
// settled on another chain does not count, so this one verifies and settles tUSD8 TransferWithAuthorization
// payments on eip155:44005 (Aevum) or eip155:440050 (the local fork). Its key only pays gas (tQDAY).
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createWalletClient, http, isHex, publicActions } from "viem";
import { mnemonicToAccount, nonceManager, privateKeyToAccount } from "viem/accounts";
import { x402Facilitator } from "@x402/core/facilitator";
import { toFacilitatorEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { aevum, aevumLocal } from "shared";

try {
  process.loadEnvFile("../../.env");
} catch {
  // Use the process environment.
}

const { QUVA_CHAIN, AEVUM_RPC, FACILITATOR_KEY: key } = process.env;
const port = Number(process.env.FACILITATOR_PORT || 4022);
const chain = QUVA_CHAIN === "aevum" ? aevum : QUVA_CHAIN === "local" ? aevumLocal : undefined;
const rpc = chain === aevum ? AEVUM_RPC : aevumLocal.rpcUrls.default.http[0];
if (!chain || !rpc || !key || !isHex(key) || key.length !== 66) {
  console.error("facilitator: set QUVA_CHAIN (aevum or local), FACILITATOR_KEY (a 32-byte 0x key) and, for aevum, AEVUM_RPC in .env");
  process.exit(1);
}

const account = privateKeyToAccount(key, { nonceManager });
// anvil's test keys are public: they belong on the local fork only.
const anvilKeys = Array.from({ length: 10 }, (_, i) =>
  mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: i }).address,
);
if (chain === aevum && anvilKeys.includes(account.address)) {
  console.error("facilitator: FACILITATOR_KEY is a public anvil key. Use your own key on Aevum.");
  process.exit(1);
}

const client = createWalletClient({ account, chain, transport: http(rpc) }).extend(publicActions);
// Aevum takes legacy (type 0) transactions (SPEC 1).
const signer = toFacilitatorEvmSigner({
  ...client,
  address: account.address,
  writeContract: (args: Parameters<typeof client.writeContract>[0]) => client.writeContract({ ...args, type: "legacy" } as never),
  sendTransaction: (args: Parameters<typeof client.sendTransaction>[0]) => client.sendTransaction({ ...args, type: "legacy" } as never),
} as never);

const network = `eip155:${chain.id}` as const;
const facilitator = new x402Facilitator().register(network, new ExactEvmScheme(signer));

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
}).listen(port, () => log(`facilitator ${account.address} for ${network} on http://localhost:${port}`));
