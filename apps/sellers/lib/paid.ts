// Shared x402 v2 setup for the test sellers: exact scheme (and auth-capture below), Base Sepolia, USDC, via the facilitator in .env.
import { NextResponse, type NextRequest } from "next/server";
import { withX402, x402ResourceServer } from "@x402/next";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { AuthCaptureEvmScheme } from "@x402/evm/auth-capture/server";
import { isAddress, zeroAddress } from "viem";

const facilitatorUrl = process.env.FACILITATOR_URL;
if (!facilitatorUrl) throw new Error("Set FACILITATOR_URL in .env");

const server = new x402ResourceServer(new HTTPFacilitatorClient({ url: facilitatorUrl })).register(
  "eip155:84532",
  new ExactEvmScheme(),
);

/** A GET route that costs `price` (for example "$0.10"), paid to the address in env var `payToVar`. */
export function paid(price: string, payToVar: string, description: string, body: () => unknown) {
  const payTo = process.env[payToVar];
  if (!payTo || !isAddress(payTo)) throw new Error(`Set ${payToVar} in .env to the seller's 0x address`);
  return withX402(
    async (_: NextRequest) => NextResponse.json(body()),
    { accepts: [{ scheme: "exact", price, network: "eip155:84532", payTo }], description },
    server,
  );
}

// Pay on delivery (SPEC 11): auth-capture through the self-hosted facilitator (services/facilitator).
// The buyer's money is held in the commerce-payments escrow; the facilitator captures it after the handler
// succeeds and voids it if the handler fails. No fees, so all of it can only go to payTo.
const escrowServer = new x402ResourceServer(
  new HTTPFacilitatorClient({ url: process.env.AUTH_CAPTURE_FACILITATOR_URL || "http://localhost:4022" }),
).register("eip155:84532", new AuthCaptureEvmScheme());

/** Like `paid`, but the payment is escrowed and captured only once the response is ready. */
export function paidOnDelivery(price: string, payToVar: string, description: string, body: () => unknown) {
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
