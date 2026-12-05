// Spike: pay the /api/spike seller from SpikeSigner (ERC-1271) over x402 v2 "exact".
// Usage: node --env-file=.env scripts/spike/pay.ts <spikeSignerAddress> [sellerUrl]
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  keccak256,
  encodeAbiParameters,
  concat,
  hashTypedData,
  getAddress,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";

const rpc = process.env.BASE_SEPOLIA_RPC;
const usdc = process.env.USDC_ADDRESS as Address | undefined;
const deployerKey = process.env.DEPLOYER_PRIVATE_KEY as Hex | undefined;
const signerAddress = process.argv[2] as Address | undefined;
const sellerUrl = process.argv[3] ?? "http://localhost:4021/api/spike";
if (!rpc || !usdc || !deployerKey || !signerAddress) {
  throw new Error("Need BASE_SEPOLIA_RPC, USDC_ADDRESS, DEPLOYER_PRIVATE_KEY in .env and the SpikeSigner address as argument");
}
const spikeSigner = getAddress(signerAddress);

const publicClient = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
const walletClient = createWalletClient({ chain: baseSepolia, transport: http(rpc), account: privateKeyToAccount(deployerKey) });

const usdcAbi = parseAbi([
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function TRANSFER_WITH_AUTHORIZATION_TYPEHASH() view returns (bytes32)",
  "function balanceOf(address) view returns (uint256)",
  "function authorizationState(address, bytes32) view returns (bool)",
]);
const signerAbi = parseAbi(["function approveDigest(bytes32)", "function isValidSignature(bytes32, bytes) view returns (bytes4)"]);

// 1. Unpaid request: read the 402 requirements.
const first = await fetch(sellerUrl);
console.log(`unpaid GET ${sellerUrl}: ${first.status}`);
const requiredHeader = first.headers.get("PAYMENT-REQUIRED");
if (first.status !== 402 || !requiredHeader) throw new Error("Expected 402 with a PAYMENT-REQUIRED header");
const paymentRequired = decodePaymentRequiredHeader(requiredHeader);
if (paymentRequired.x402Version !== 2) throw new Error("Expected x402 v2");
const accepted = paymentRequired.accepts.find(
  (a) => a.scheme === "exact" && a.network === "eip155:84532" && getAddress(a.asset) === getAddress(usdc),
);
if (!accepted) throw new Error("No exact / Base Sepolia / USDC option");
console.log("accepted requirement:", JSON.stringify(accepted));

// 2. EIP-3009 digest with from = SpikeSigner, built from USDC's own domain separator and type hash.
const payTo = getAddress(accepted.payTo);
const value = BigInt(accepted.amount);
const validBefore = BigInt(Math.floor(Date.now() / 1000) + Math.min(accepted.maxTimeoutSeconds, 600));
const nonce = toHex(crypto.getRandomValues(new Uint8Array(32)));

const [domainSeparator, typeHash] = await Promise.all([
  publicClient.readContract({ address: usdc, abi: usdcAbi, functionName: "DOMAIN_SEPARATOR" }),
  publicClient.readContract({ address: usdc, abi: usdcAbi, functionName: "TRANSFER_WITH_AUTHORIZATION_TYPEHASH" }),
]);
const structHash = keccak256(
  encodeAbiParameters(
    [
      { type: "bytes32" },
      { type: "address" },
      { type: "address" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "uint256" },
      { type: "bytes32" },
    ],
    [typeHash, spikeSigner, payTo, value, 0n, validBefore, nonce],
  ),
);
const digest = keccak256(concat(["0x1901", domainSeparator, structHash]));

// Cross-check against the EIP-712 hash the facilitator computes from requirements.extra.
const extra = accepted.extra as { name: string; version: string };
const facilitatorDigest = hashTypedData({
  domain: { name: extra.name, version: extra.version, chainId: baseSepolia.id, verifyingContract: getAddress(usdc) },
  types: {
    TransferWithAuthorization: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
    ],
  },
  primaryType: "TransferWithAuthorization",
  message: { from: spikeSigner, to: payTo, value, validAfter: 0n, validBefore, nonce },
});
console.log(`digest (from USDC):        ${digest}`);
console.log(`digest (facilitator view): ${facilitatorDigest} ${digest === facilitatorDigest ? "(match)" : "(MISMATCH)"}`);

// 3. Owner approves the digest on SpikeSigner.
const approveHash = await walletClient.writeContract({ address: spikeSigner, abi: signerAbi, functionName: "approveDigest", args: [digest] });
await publicClient.waitForTransactionReceipt({ hash: approveHash });
console.log(`approveDigest tx: ${approveHash}`);
const magic = await publicClient.readContract({ address: spikeSigner, abi: signerAbi, functionName: "isValidSignature", args: [digest, "0x01"] });
console.log(`isValidSignature(digest, 0x01): ${magic}`);

const balance = (a: Address) => publicClient.readContract({ address: usdc, abi: usdcAbi, functionName: "balanceOf", args: [a] });
const [signerBefore, payToBefore] = await Promise.all([balance(spikeSigner), balance(payTo)]);

// 4. x402 v2 exact payload with placeholder signature 0x01, then retry.
const paymentHeader = encodePaymentSignatureHeader({
  x402Version: 2,
  resource: paymentRequired.resource,
  accepted,
  payload: {
    authorization: {
      from: spikeSigner,
      to: payTo,
      value: value.toString(),
      validAfter: "0",
      validBefore: validBefore.toString(),
      nonce,
    },
    signature: "0x01",
  },
});
const paid = await fetch(sellerUrl, { headers: { "PAYMENT-SIGNATURE": paymentHeader } });
console.log(`paid GET: ${paid.status}`);
for (const [k, v] of paid.headers) console.log(`  ${k}: ${v}`);
console.log(`body: ${await paid.text()}`);
for (const name of ["PAYMENT-RESPONSE", "PAYMENT-REQUIRED"]) {
  const h = paid.headers.get(name);
  if (!h) continue;
  const decoded = name === "PAYMENT-RESPONSE" ? decodePaymentResponseHeader(h) : decodePaymentRequiredHeader(h);
  console.log(`${name} (decoded): ${JSON.stringify(decoded)}`);
}

const used = await publicClient.readContract({ address: usdc, abi: usdcAbi, functionName: "authorizationState", args: [spikeSigner, nonce] });
const [signerAfter, payToAfter] = await Promise.all([balance(spikeSigner), balance(payTo)]);
console.log(`nonce used onchain: ${used}`);
console.log(`SpikeSigner USDC: ${signerBefore} -> ${signerAfter}`);
console.log(`payTo USDC:       ${payToBefore} -> ${payToAfter}`);
