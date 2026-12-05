// Shared x402 v2 setup for the test sellers: exact scheme (and auth-capture below), USDC.
// Default: Base Sepolia via FACILITATOR_URL. SELLER_NETWORK=celo-sepolia (or celo) switches every route to
// Celo's hosted facilitator, metered with X402_API_KEY, priced in pinned 6-decimal USDC.
import { NextResponse, type NextRequest } from "next/server";
import { withX402, x402ResourceServer } from "@x402/next";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { AuthCaptureEvmScheme } from "@x402/evm/auth-capture/server";
import { isAddress, parseUnits, zeroAddress } from "viem";

// Celo's facilitator and USDC (EIP-712 domain "USDC" / "2"). Never the 18-decimal fee-currency adapters.
const CELO = {
  "celo-sepolia": {
    network: "eip155:11142220",
    facilitator: "https://api.x402.sepolia.celo.org",
    usdc: "0x01C5C0122039549AD1493B8220cABEdD739BC44E",
  },
  celo: {
    network: "eip155:42220",
    facilitator: "https://api.x402.celo.org",
    usdc: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
  },
} as const;

const celoName = process.env.SELLER_NETWORK;
if (celoName && !(celoName in CELO)) {
  throw new Error("SELLER_NETWORK must be celo-sepolia or celo (or unset for Base Sepolia)");
}
const celo = celoName ? CELO[celoName as keyof typeof CELO] : undefined;

function celoServer(facilitator: string) {
  const apiKey = process.env.X402_API_KEY;
  if (!apiKey) throw new Error("Set X402_API_KEY in .env (from https://x402.celo.org) for the Celo facilitator");
  const headers = { "X-API-Key": apiKey };
  return new x402ResourceServer(
    new HTTPFacilitatorClient({
      url: facilitator,
      createAuthHeaders: async () => ({ verify: headers, settle: headers, supported: headers }),
    }),
  );
}

function baseServer() {
  const facilitatorUrl = process.env.FACILITATOR_URL;
  if (!facilitatorUrl) throw new Error("Set FACILITATOR_URL in .env");
  return new x402ResourceServer(new HTTPFacilitatorClient({ url: facilitatorUrl }));
}

const network = celo?.network ?? "eip155:84532";
const server = (celo ? celoServer(celo.facilitator) : baseServer()).register(network, new ExactEvmScheme());

/**
 * On Celo, an explicit USDC amount: a bare "$0.10" would resolve through the library's default-asset table.
 * On Base Sepolia, the dollar string as before.
 */
function priceOf(price: string) {
  if (!celo) return price;
  return {
    amount: parseUnits(price.replace("$", ""), 6).toString(),
    asset: celo.usdc,
    extra: { name: "USDC", version: "2" },
  };
}

/** A GET route that costs `price` (for example "$0.10"), paid to the address in env var `payToVar`. */
export function paid(price: string, payToVar: string, description: string, body: () => unknown) {
  const payTo = process.env[payToVar];
  if (!payTo || !isAddress(payTo)) throw new Error(`Set ${payToVar} in .env to the seller's 0x address`);
  return withX402(
    async (_: NextRequest) => NextResponse.json(body()),
    { accepts: [{ scheme: "exact", price: priceOf(price), network, payTo }], description },
    server,
  );
}

// Pay on delivery (SPEC 11): auth-capture through the self-hosted facilitator (services/facilitator), Base Sepolia
// only. The buyer's money is held in the commerce-payments escrow; the facilitator captures it after the handler
// succeeds and voids it if the handler fails. No fees, so all of it can only go to payTo.
const escrowServer = celo
  ? undefined
  : new x402ResourceServer(
      new HTTPFacilitatorClient({ url: process.env.AUTH_CAPTURE_FACILITATOR_URL || "http://localhost:4022" }),
    ).register("eip155:84532", new AuthCaptureEvmScheme());

/** Like `paid`, but the payment is escrowed and captured only once the response is ready. On Celo, plain `paid`. */
export function paidOnDelivery(price: string, payToVar: string, description: string, body: () => unknown) {
  if (!escrowServer) return paid(price, payToVar, description, body);
  const payTo = process.env[payToVar];
  if (!payTo || !isAddress(payTo)) throw new Error(`Set ${payToVar} in .env to the seller's 0x address`);
  const extra = {
    paymentFlow: "escrow",
    captureMode: "sync",
    captureDeadlineSeconds: 1800,
    refundDeadlineSeconds: 86_400,
    feeRecipient: zeroAddress,
    minFeeBps: 0,
    maxFeeBps: 0,
    // Base Sepolia USDC's EIP-712 domain (docs/SPIKE.md).
    name: "USDC",
    version: "2",
  };
  return withX402(
    async (_: NextRequest) => NextResponse.json(body()),
    { accepts: [{ scheme: "auth-capture", price, network: "eip155:84532", payTo, extra }], description },
    escrowServer,
  );
}
