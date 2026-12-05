// Spike: read-only checks on USDC at USDC_ADDRESS (Base Sepolia).
import {
  createPublicClient,
  http,
  parseAbi,
  toFunctionSelector,
  keccak256,
  toHex,
  hexToBigInt,
  getAddress,
  type Address,
  type Hex,
} from "viem";
import { baseSepolia } from "viem/chains";

const rpc = process.env.BASE_SEPOLIA_RPC;
const usdc = process.env.USDC_ADDRESS as Address | undefined;
if (!rpc || !usdc) throw new Error("Set BASE_SEPOLIA_RPC and USDC_ADDRESS in .env");

const client = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
const chainId = await client.getChainId();
if (chainId !== baseSepolia.id) throw new Error(`BASE_SEPOLIA_RPC is chain ${chainId}, expected ${baseSepolia.id}`);
const abi = parseAbi([
  "function name() view returns (string)",
  "function version() view returns (string)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function TRANSFER_WITH_AUTHORIZATION_TYPEHASH() view returns (bytes32)",
]);

for (const functionName of abi.map((f) => f.name)) {
  const value = await client.readContract({ address: usdc, abi, functionName });
  console.log(`${functionName}(): ${value}`);
}

const selector = toFunctionSelector(
  "transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,bytes)",
);
console.log(`bytes-signature transferWithAuthorization selector: ${selector}`);

// USDC is a proxy, so also look at the implementation behind it.
const eip1967Slot = toHex(hexToBigInt(keccak256(toHex("eip1967.proxy.implementation"))) - 1n, { size: 32 });
const zosSlot = keccak256(toHex("org.zeppelinos.proxy.implementation"));

async function hasSelector(label: string, address: Address) {
  const code = (await client.getCode({ address })) ?? "0x";
  console.log(`${label} ${address}: ${code.length > 2 ? "has code" : "no code"}, selector present: ${code.includes(selector.slice(2))}`);
}

await hasSelector("proxy", usdc);
for (const [label, slot] of [["EIP-1967 implementation", eip1967Slot], ["zos implementation", zosSlot]] as [string, Hex][]) {
  const raw = await client.getStorageAt({ address: usdc, slot });
  if (raw && hexToBigInt(raw) !== 0n) await hasSelector(label, getAddress(`0x${raw.slice(-40)}`));
}
