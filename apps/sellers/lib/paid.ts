// Shared x402 v2 setup for the test sellers (SPEC 9): exact scheme, tUSD8 on Aevum (or the local fork), settled
// by the self-hosted facilitator in FACILITATOR_URL.
import { NextResponse, type NextRequest } from "next/server";
import { withX402, x402ResourceServer } from "@x402/next";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { isAddress, parseUnits } from "viem";

const { FACILITATOR_URL: facilitatorUrl, QUVA_CHAIN, TUSD8_ADDRESS } = process.env;
if (!facilitatorUrl) throw new Error("Set FACILITATOR_URL in .env");
if (!TUSD8_ADDRESS || !isAddress(TUSD8_ADDRESS)) throw new Error("Set TUSD8_ADDRESS in .env");
if (QUVA_CHAIN !== "aevum" && QUVA_CHAIN !== "local") throw new Error("Set QUVA_CHAIN in .env to aevum or local");
const asset: string = TUSD8_ADDRESS;
const network = QUVA_CHAIN === "aevum" ? "eip155:44005" : "eip155:440050";

const server = new x402ResourceServer(new HTTPFacilitatorClient({ url: facilitatorUrl })).register(
  network,
  new ExactEvmScheme(),
);

/**
 * A GET route that costs `price` tUSD8 (for example "0.05"), paid to the address in env var `payToVar`.
 * x402 knows no default asset on Aevum, so the 402 names tUSD8 and its EIP-712 domain explicitly.
 */
export function paid(
  price: string,
  payToVar: string,
  description: string,
  body: (req: NextRequest) => unknown | Promise<unknown>,
) {
  const payTo = process.env[payToVar];
  if (!payTo || !isAddress(payTo)) throw new Error(`Set ${payToVar} in .env to the seller's 0x address`);
  const amount = parseUnits(price, 6).toString();
  return withX402(
    async (req: NextRequest) => NextResponse.json(await body(req)),
    {
      accepts: [
        { scheme: "exact", price: { amount, asset, extra: { name: "tUSD8", version: "2" } }, network, payTo },
      ],
      description,
    },
    server,
  );
}
