# Spike: can a contract pay over x402?

Question: can an x402 v2 `exact` payment on Base Sepolia settle when the payer is a smart contract that approves through ERC-1271?

Answer: **yes, through the public facilitator, with no changes.** Run on 2026-12-04.

## Setup

- Chain: Base Sepolia (84532). USDC: `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (from `.env`).
- Payer: `SpikeSigner` at `0x1fF9c3A2638e9f36376B812a4b2c2813Cfc2D7F1` (deploy tx `0xce8db0a9d5451b72917ff61a8ad6548951124b263209b34eb99791e91fc20999`). `isValidSignature` returns `0x1626ba7e` only for digests the owner approved and ignores the signature bytes.
- Seller: `apps/sellers` `GET /api/spike`, $0.01, wrapped with `withX402` from `@x402/next` 2.33.0, `ExactEvmScheme` from `@x402/evm` 2.33.0, `HTTPFacilitatorClient` from `@x402/core` 2.33.0.
- Facilitator: `FACILITATOR_URL` = the public `x402.org` facilitator. Its `/supported` lists `x402Version 2, exact, eip155:84532`.
- Scripts: `scripts/spike/check-usdc.ts`, `scripts/spike/pay.ts` (run with `node --env-file=.env`).

## USDC checks (`check-usdc.ts`)

| Read | Result |
|---|---|
| `name()` | `USDC` |
| `version()` | `2` |
| `DOMAIN_SEPARATOR()` | `0x71f17a3b2ff373b803d70a5a07c046c1a2bc8e89c09ef722fcb047abe94c9818` |
| `TRANSFER_WITH_AUTHORIZATION_TYPEHASH()` | `0x7c7c6cdb67a18743f49ec6fa9b35f50d52ed05cbed4cc592e13b44501c1a2267` |
| Selector `transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,bytes)` | `0xcf092995` |
| In proxy bytecode (`0x036C…CF7e`) | no (expected: it is a proxy) |
| In implementation bytecode (`0xd74cc5d436923b8ba2c179b4bCA2841D8A52C5B5`, zos implementation slot) | **yes** |

The 402 from the seller carries `extra: { name: "USDC", version: "2" }`, which matches the token's own EIP-712 domain.

## Facilitator result (`pay.ts`)

1. Unpaid `GET /api/spike` → `402`, requirement `exact` / `eip155:84532` / amount `10000` / asset USDC / `payTo 0x1818fa3F0145e985BC9242A8bD5a8eA58EEc6Bf9` / `maxTimeoutSeconds 300`.
2. Digest built from USDC's `DOMAIN_SEPARATOR` and type hash, with `from` = SpikeSigner, `validAfter = 0`, random nonce:
   `0x9bdb135070aa01a274c4e8b1701151c5adabe031dceb5f66d1b3a7267a5b4926`.
   The EIP-712 hash the facilitator computes from `requirements.extra` is identical.
3. `approveDigest` tx `0xfac838a6eed91165662a29e5a6461e827c7294d80d799dfc37e654b8c325a587`; `isValidSignature(digest, 0x01)` → `0x1626ba7e`.
4. Retry with `PAYMENT-SIGNATURE` header (v2 payload, signature `0x01`) → **`200`**, body `{"ok":true,"source":"spike"}`.
   `PAYMENT-RESPONSE`: `{"success":true,"payer":"0x1fF9c3A2638e9f36376B812a4b2c2813Cfc2D7F1","transaction":"0xe2929359fe566ce079420cec9141a983f198d838a65cdd3d8dc41c709e7d6d7d","network":"eip155:84532"}`.
   No facilitator error.
5. Onchain after: `authorizationState(SpikeSigner, nonce) = true`; SpikeSigner USDC `20000000 → 19990000`; payTo USDC `0 → 10000`.

Why it works: the installed `@x402/evm` exact facilitator checks a payer that has code with ERC-1271 `isValidSignature(digest, signature)`, not ECDSA, so a placeholder signature is accepted when the contract approves the digest.

## Direct-settlement result

Not run as a separate script: step 5 of the prompt only applies if the facilitator rejects, and it did not.

The facilitator's settlement already is a third-party direct call: tx `0xe2929359…6d7d` (block 67306118, status success) was sent by `0xd407e409E34E0b9afb99EcCeb609bDbcD5e7f1bf` (the facilitator signer listed by `/supported`) straight to USDC with selector `0xcf092995`, the bytes-signature `transferWithAuthorization` overload. USDC then validated the contract payer through ERC-1271 itself.

## Notes for the vault

- The vault can follow SPEC 3.5 as written: build the digest from USDC's `DOMAIN_SEPARATOR` and type hash, and return the magic value for approved digests regardless of signature bytes.
- `validAfter = 0` and a payer-chosen 32-byte nonce were accepted by the facilitator.
- The payload `authorization.from` must be the contract address; the facilitator reads its code to pick ERC-1271.

FACILITATOR: public
