# Auth-capture (pay on delivery): research

Prompt 14, Step 1. Research only: no contract or app code changed. Checked on 2026-12-04.

Sources read:

- `contracts/lib/commerce-payments`, vendored with `forge install base/commerce-payments`: commit `6b0a5ef3` ("Rounding and billing fix (#90)"), tag `v1.1.0`. Files: `src/AuthCaptureEscrow.sol`, `src/collectors/ERC3009PaymentCollector.sol`, `TokenCollector.sol`, `ERC6492SignatureHandler.sol`.
- `@x402/evm` 2.33.0, the `auth-capture` scheme (client, server and facilitator), read from the original TypeScript embedded in its source maps.
- Base Sepolia, read directly over RPC, and the public facilitator's `GET /supported`.

## 1. Deployed addresses on Base Sepolia

There are two CREATE2 sets. Both have code on Base Sepolia, and each ERC-3009 collector's `authCaptureEscrow()` returns its own escrow.

| | v1.0 | v1.1 |
|---|---|---|
| AuthCaptureEscrow | `0xBdEA0D1bcC5966192B070Fdf62aB4EF5b4420cff` | `0xf96815976523E00e65Be8f34cA5e64b4f41EB19c` |
| ERC3009PaymentCollector | `0x0E3dF9510de65469C4518D7843919c0b8C7A7757` | `0x8612dfdc421f80336cd14E8EF9cb1E765dB5ab88` |
| OperatorRefundCollector | `0x934907bffd0901b6A21e398B9C53A4A38F02fa5d` | `0x7a03443724d14798c4AB4622F1DAAcA761Fea486` |
| Permit2PaymentCollector | `0x992476B9Ee81d52a5BdA0622C333938D0Af0aB26` | `0xD69831Aed5bfe262067ec4c751f4F830EcdD446e` |

Where each set comes from:

- **v1.0**:
  - Listed in the vendored `README.md` under "Base Mainnet & Base Sepolia".
  - Also in `@x402/evm` `auth-capture/constants.ts`, labelled "commerce-payments v1.0 (tag v1.0.0)".
- **v1.1**:
  - Only in `@x402/evm` `auth-capture/constants.ts`, where it is the default ("default exports point at v1.1").
  - The vendored README at tag `v1.1.0` was not updated and still lists only v1.0.

Checks run on Base Sepolia:

- **Which deployment the vendored source is:**
  - The `v1.1.0` source has `capture(PaymentInfo, uint256 amount, uint256 feeAmount, address feeReceiver)`.
  - That selector is in the v1.1 escrow's bytecode and not in v1.0's.
  - v1.0 has the older `uint16 feeBps` version.
  - So the vendored source is the v1.1 deployment.
- **`PAYMENT_INFO_TYPEHASH()`** on v1.1 is `0xae68ac7c…6591`. That equals `keccak256` of the struct string in the source.
- **USDC (`0x036C…CF7e`):**
  - `RECEIVE_WITH_AUTHORIZATION_TYPEHASH()` is `0xd099cc98…3de8`, which equals `keccak256("ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)")`.
  - The implementation (`0xd74c…C5B5`) has the bytes-signature overload `receiveWithAuthorization(address,address,uint256,uint256,uint256,bytes32,bytes)` (`0x88b7ab63`). This is the overload that checks ERC-1271 for contract payers.
- **Collector's Multicall3:** `multicall3()` is `0xcA11bde05977b3631167028862bE2a173976CA11`. The collector uses it only to unwrap ERC-6492 signatures.

**Recommendation: use v1.1.** It matches the vendored source and is the x402 default. Each value would go in `.env` and `packages/shared/deployments`, not hard-coded.

## 2. PaymentInfo and its hash

```solidity
struct PaymentInfo {
    address operator;            // only address allowed to authorize / charge / capture / void / refund
    address payer;               // the vault
    address receiver;            // gets the captured amount (minus fee)
    address token;               // USDC
    uint120 maxAmount;           // amount the ERC-3009 authorization pulls
    uint48  preApprovalExpiry;   // = ERC-3009 validBefore; authorize must happen before this
    uint48  authorizationExpiry; // capture deadline; reclaim allowed from this time
    uint48  refundExpiry;        // refunds allowed before this
    uint16  minFeeBps;
    uint16  maxFeeBps;
    address feeReceiver;         // 0 = operator picks at capture
    uint256 salt;                // entropy, makes each payment unique
}
// getHash(p) = keccak256(abi.encode(block.chainid, escrow, keccak256(abi.encode(PAYMENT_INFO_TYPEHASH, p))))
```

`_validatePayment` requires:
- `amount <= maxAmount`;
- `now < preApprovalExpiry <= authorizationExpiry <= refundExpiry`;
- `minFeeBps <= maxFeeBps <= 10_000`.

## 3. How the nonce is derived

The ERC-3009 nonce is the payer-agnostic PaymentInfo hash:

```
nonce = escrow.getHash(paymentInfo with payer = address(0))
```

The vault must compute this itself, with `chainid` and the escrow address inside it.

`ERC3009PaymentCollector._collectTokens` then calls:

```
USDC.receiveWithAuthorization(from = payer, to = collector, value = maxAmount, validAfter = 0,
                              validBefore = preApprovalExpiry, nonce = <hash above>, signature = collectorData)
```

What follows:
- If `maxAmount > amount`, the collector immediately returns the difference to the payer.
- The collector moves `amount` into the operator's TokenStore, and the escrow checks that the TokenStore balance rose by exactly `amount`.

The x402 client picks a random 32-byte `salt`. The facilitator rebuilds PaymentInfo from four sources:
- the requirements (`payTo`, `asset`, `amount`, `extra`);
- `authorization.from` (the payer);
- `authorization.validBefore` (as `preApprovalExpiry`);
- `payload.salt`.

It rejects the payment if the recomputed nonce differs (`ErrNonceMismatch`).

**Bound salt:** when the seller sets `receiverAuthorizer` or `policy`, x402 uses a "bound salt": `salt = deriveBoundSalt(receiverAuthorizer, policy, saltNonce)`, with domain `x402AuthCaptureSaltBinding(...)`. A vault that builds the salt itself would have to either:
- refuse bound-salt offers; or
- implement this derivation too.

## 4. Who can capture, void and refund

All of these come from the vendored `AuthCaptureEscrow.sol`. "Operator" means `msg.sender == paymentInfo.operator`, enforced by `onlySender`.

| Function | Who | When | Money goes |
|---|---|---|---|
| `authorize` | operator | before `preApprovalExpiry` | payer → operator's TokenStore (escrow) |
| `charge` | operator | before `preApprovalExpiry` | payer → receiver at once (no escrow) |
| `capture` | operator | before `authorizationExpiry`, up to the escrowed amount, may be partial and repeated | TokenStore → receiver, minus a fee to `feeReceiver` |
| `void` | operator | any time while something is escrowed | TokenStore → payer |
| `reclaim` | **payer only** | from `authorizationExpiry` | TokenStore → payer |
| `refund` | operator | before `refundExpiry`, up to the captured amount | operator's funds (via a refund collector) → payer |

**Fees:**
- `capture` and `charge` take a fee in `[amount·minFeeBps, amount·maxFeeBps] / 10_000`.
- The fee goes to `feeReceiver`. If `feeReceiver` is 0, the operator chooses it at capture.

**Operator in x402:** the operator is `extra.captureAuthorizer`.
- "Delegated" (default): the facilitator's own address, which a seller copies from the facilitator's `GET /supported`.
- "Custom": a seller-supplied operator contract.

**x402 modes:**
- `paymentFlow: "authorization"` means charge, i.e. immediate capture.
- `paymentFlow: "escrow"` means authorize, then capture.
- `captureMode: "sync"` captures right after the response.
- `captureMode: "deferred"` leaves the hold for later.
- A custom operator only collects the funds; capture comes later ("deferred").

## 5. What a buyer-side contract must sign

The vault never produces an ECDSA signature. As in `exact`, it approves one EIP-712 digest through ERC-1271, here **`ReceiveWithAuthorization`** instead of `TransferWithAuthorization`:

```
structHash = keccak256(abi.encode(
    USDC.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(),
    address(this),            // from  = vault
    ERC3009_COLLECTOR,        // to    = official collector, never anything else
    maxAmount,                // value = PaymentInfo.maxAmount
    0,                        // validAfter
    preApprovalExpiry,        // validBefore
    escrow.getHash(paymentInfo with payer = 0)))   // nonce
digest = keccak256(abi.encodePacked("\x19\x01", USDC.DOMAIN_SEPARATOR(), structHash))
```

Why this is enough:
- USDC's `receiveWithAuthorization` also requires `msg.sender == to`, so only the official collector can use the digest.
- The collector can only be driven by the escrow, and the escrow only by `paymentInfo.operator`.
- The nonce commits to every PaymentInfo field: operator, receiver, token, amounts, deadlines, fees and salt. So fixing PaymentInfo inside the vault fixes where the money can go.

Confirmed from source:
- The x402 facilitator checks a payer that has code with `isValidSignature` (`shared/verifySignature.ts`).
- Payloads under 32 bytes skip the ERC-6492 wrapper in the collector.

So the placeholder signature already used for `exact` (`0x01`) carries over.

## 6. Where the real design conflicts with SPEC section 11

1. **No public facilitator for auth-capture.**
   - The public facilitator (`FACILITATOR_URL`) lists only `exact`, `upto` and `batch-settlement` for `eip155:84532`.
   - Without it, a seller can't advertise a delegated `captureAuthorizer`, and nobody calls `escrow.authorize`.
   - The SPEC names no other facilitator.
   - Step 2 needs one of:
     - a self-hosted facilitator (the `@x402/evm` `auth-capture/facilitator` scheme plus a funded signer key);
     - the test seller acting as its own operator: an EOA that calls `escrow.authorize` and `capture` directly. That steps outside x402 settlement.
   - **This needs your decision.**
2. **"Operator = that seller's registered capture address".**
   - The real operator is `extra.captureAuthorizer`: the facilitator's address (delegated) or a custom operator contract. It is not the seller's address.
   - The registry still works if it stores, per seller, the operator that seller is allowed to use. The vault would refuse any 402 whose `captureAuthorizer` differs.
   - The SPEC's wording ("seller's capture address") should say "operator (captureAuthorizer)".
3. **Fees can send money to an address that isn't on the list.**
   - PaymentInfo's `minFeeBps`, `maxFeeBps` and `feeReceiver` let the operator route up to `maxFeeBps` of each capture to `feeReceiver`.
   - With `feeReceiver = 0`, the operator picks the address at capture time.
   - That conflicts with invariant 5 (no payment to a seller that isn't allowed) and invariant 12 (money leaves only two ways).
   - SPEC 11 says nothing about fees. The vault should require `maxFeeBps == 0`, or `feeReceiver == receiver`.
4. **`reclaim` is payer-only.**
   - `escrow.reclaim` reverts unless `msg.sender == payer`.
   - "`reclaim(paymentInfo)`, callable by anyone" therefore has to be a vault function that anyone may call, which itself calls `escrow.reclaim`. That fits SPEC 11 as written.
   - The vault must still rebuild the same PaymentInfo, so it has to store it, or enough fields to rebuild it.
5. **`void` and partial capture aren't covered.**
   - The operator can `void` at any time, which returns funds to the vault, or capture less than the escrowed amount.
   - The vault only sees its USDC balance rise. SPEC 11 only covers `reclaim`.
   - Budget accounting needs a way to settle against `escrow.paymentState(hash)` (capturable and refundable amounts):
     - captured → `spent`;
     - voided, reclaimed or uncaptured remainder → credited back.
   - Otherwise reserved funds stay locked.
6. **Refunds after capture** come from the operator to the vault until `refundExpiry`. They are extra inflows the ledger should show as "Returned". The SPEC doesn't mention them.
7. **Solidity version.**
   - commerce-payments is `pragma ^0.8.28`, while Quva is pinned to 0.8.24 (`foundry.toml`).
   - Importing `AuthCaptureEscrow.PaymentInfo` means moving Quva to 0.8.28 and rerunning the full suite. The redeploy is required anyway.
   - The alternative is copying the struct and type hash into Quva, with a test that checks the hash against the vendored escrow.
8. **Two deployments.**
   - SPEC 11 says "the official collector", but there are two official sets (section 1), and the vendored README lists the older one.
   - Recommendation: v1.1.
9. **x402 options the vault should refuse.** To keep the vault rebuilding PaymentInfo itself, it should accept only:
   - `paymentFlow: "escrow"`;
   - `assetTransferMethod: "eip3009"`;
   - no salt binding;
   - `authorizationExpiry <= now + 1 hour`.

   Refusing the rest keeps the scope to what SPEC 11 describes.
10. **SPEC 3.5** says "the vault signs nothing else: no other type hashes". SPEC 11 implies an exception for `ReceiveWithAuthorization` with `to = collector`. 3.5 should say so explicitly.

Points 1 and 3 decide the design; the others are wording or accounting.

## 7. Step 2: what was built

Decisions:

- **Facilitator (point 1): self-hosted.** `services/facilitator` runs the `@x402/evm` `auth-capture` facilitator scheme with one key (`FACILITATOR_KEY`).
  - That key is the escrow operator (`captureAuthorizer`) and the delegated `receiverAuthorizer`.
  - The facilitator calls `escrow.authorize` when the buyer pays. After the seller's handler succeeds it calls `capture` (`captureMode: "sync"`); if the handler fails it calls `void`.
  - It serves `GET /supported`, `POST /verify` and `POST /settle` on `FACILITATOR_PORT` (default 4022). The test seller reads it from `AUTH_CAPTURE_FACILITATOR_URL`.
- **Fees (point 3):** the vault always commits to `minFeeBps = maxFeeBps = 0` and `feeReceiver = 0`.
  - The facilitator rebuilds PaymentInfo from the seller's `extra`, so an offer with fees cannot match the vault's nonce.
  - The MCP skips such offers.
- **Operator registry (point 2):** `captureOperator[seller]`, set by the owner with `setCaptureOperator`. A 402 whose `captureAuthorizer` differs is blocked with code 7.
- **Salt binding.** A seller with a `receiverAuthorizer` needs x402's bound salt, so the vault supports it:
  - `EscrowTerms.receiverAuthorizer` feeds `salt = keccak256(abi.encode(typehash, receiverAuthorizer, 0, paymentId))`, with `saltNonce = paymentId`.
  - Without one, `salt = paymentId`.
  - Either way the salt is unique per payment and derived by the vault.
  - The facilitator only relays capture and void when a receiver authorizer is set, so the test seller uses one.
- **Accounting (points 4 to 6):** `reclaim` reads `escrow.paymentState` and credits back `amount - refundableAmount`, which counts everything that came back: the reclaimed remainder, a void, refunds, and the collector's excess.
  - It runs from the capture deadline.
  - A fully captured payment closes as Settled; anything else closes as Returned.
- **Solidity (point 7):** Quva now compiles with 0.8.28 and imports the real escrow in tests.
- **Deployment (point 8):** v1.1. The addresses are in `.env` (`AUTH_CAPTURE_ESCROW`, `ERC3009_COLLECTOR`) and in `packages/shared/deployments/base-sepolia.json`.

Checks:
- `test/unit/AuthCapture.t.sol` and the attack tests run against the real `AuthCaptureEscrow` and `ERC3009PaymentCollector` source.
- `test/fork/Settlement.t.sol` runs against the deployed v1.1 escrow, collector and USDC on a Base Sepolia fork.
