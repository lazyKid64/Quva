// Shows the owner's Altana wallet on Celo Sepolia (counterfactual until its first transaction) and what it holds.
// Usage: node scripts/altana/create-wallet.ts
import { faucetHint } from "@altananetwork/sdk";
import { setup, usdc } from "./common.ts";

const { cfg, client, admin } = setup();
const wallet = await client.createWallet({ signer: admin });
const { native, tokens } = await client.balances({ wallet, tokens: [cfg.network.usdc] });
const held = tokens?.[0];

console.log(`Network: ${cfg.network.name} (chain ${cfg.network.config.chainId})`);
console.log(`Wallet:  ${wallet.address}`);
console.log(`CELO:    ${Number(native) / 1e18}`);
console.log(`USDC:    ${held?.ok ? usdc(held.raw) : "unreadable"}`);
if (native === 0n) console.log(`Fund it with test CELO first: ${faucetHint(cfg.network.config.chainId)}`);
