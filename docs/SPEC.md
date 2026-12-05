# Quva: build spec (v2)

Quva is a wallet for AI agents whose spending rules are enforced onchain. An owner funds a vault, creates tasks with budgets and seller lists, and approves risky payments on their phone with a passkey. The agent pays sellers over x402 through the Quva MCP server. The agent's key can only ask the vault to approve a payment; it can never move money, refund, or change rules.

This file is the source of truth. If something you need is not here, stop and ask the owner. Do not invent addresses, package APIs, or behaviour.

## 1. Chain and standards

- Network: Base Sepolia (chain id 84532).
- Money: Circle test USDC on Base Sepolia (6 decimals). Read the address from `.env` (`USDC_ADDRESS`); never hard-code it.
- Owner wallet: Base Account (ERC-4337 smart account with passkeys). The vault's `owner` is that smart account's address.
  - The app also offers MetaMask as a second, testing-only owner wallet (added at the owner's request). It is a plain key with no passkey, and it sends one transaction per call instead of one batched prompt.
- Payments: x402 v2, `exact` scheme on EVM (EIP-3009 `transferWithAuthorization`). The vault authorises payments through ERC-1271 `isValidSignature`. USDC v2.2 supports ERC-1271 signatures in `transferWithAuthorization`.
- Later (Section 11): x402 `auth-capture` scheme (escrow) through Base's Commerce Payments `AuthCaptureEscrow`.

## 2. Repository layout

```
contracts/            Foundry project: QuvaVault, QuvaVaultFactory, tests, scripts
packages/shared/      ABIs, deployment addresses, TS types, reason-code text
packages/mcp/         quva-mcp: MCP server (stdio), the agent's only wallet
apps/web/             Owner app (Next.js): landing + app screens
apps/sellers/         Test x402 sellers (Next.js API routes)
services/indexer/     Ponder indexer over factory + vaults
services/keeper/      Small script: settle/release payments, execute delayed changes
design/               HTML mockups (reference only, see CLAUDE.md)
docs/                 SPEC.md (this file), SPIKE.md (spike result)
```

Package manager: pnpm workspaces. Language: TypeScript (strict) for all JS packages. Solidity ^0.8.24 with OpenZeppelin Contracts (and Contracts Upgradeable for initializer-based clones).

## 3. Contracts

### 3.1 QuvaVaultFactory

- Holds one `QuvaVault` implementation address.
- `createVault(address firstAgent, Config calldata cfg) returns (address vault)`: deploys an EIP-1167 clone (`Clones.cloneDeterministic`, salt = keccak256(msg.sender, nonce[msg.sender]++)), calls `initialize(msg.sender, usdc, firstAgent, cfg)`, emits `VaultCreated(owner, vault)`.
- The owner is always `msg.sender` (the Base Account calling it). No upgrade path.

### 3.2 QuvaVault: roles

- Owner: the Base Account. Uses a two-step ownership transfer. Owns every rule, task, approval, freeze, withdrawal.
- Agents: addresses registered in `agentKeyOf[agentId]`. A task points at one `agentId`. An agent may call only `authorize` and `flagDispute`, and only for tasks that point at its id.
- Anyone: `settle`, `release`, `executeChange`.
- Calls to `authorize` from an address that is not the task's agent REVERT (they are not logged), so strangers cannot spam the ledger or trip the breaker.

### 3.3 QuvaVault: state

```
Config (global):   dailyCap, defaultApprovalThreshold, defaultMaxPerMinute,
                   breakerBlocks (3), breakerWindow (300 s)
dayUsed[dayIndex]  amount authorised that day (dayIndex = block.timestamp / 1 days)
totalReserved      sum of open (not yet settled or released) payments
blocked[seller]    global blocklist, always wins
seenSeller[seller] vault-wide: has this vault paid this seller before
frozen             vault-wide freeze

Task:      agentId, budget, spent, reserved, expiry, approvalThreshold, maxPerMinute,
           paused, closed, minuteStart, minuteCount,
           lastBlocks[3] (timestamp, seller) ring buffer
TaskSeller (per task, per seller): allowed, originHash, maxPrice, tolBps

Payment (key = paymentId = nonce): taskId, seller, amount, validBefore, dayIndex,
           status (Open | Settled | Released | Escrowed | Returned)
approvedDigest[digest] -> paymentId
Approval (key = requestId): taskId, seller, maxAmount, resourceHash, expiresAt,
           status (Pending | Granted | Used | Rejected)
Change (key = changeId): key, value, executeAfter, status (Pending | Done | Cancelled)
disputes:  flagged[paymentId], confirmedDisputes[seller]
```

Task-level rules can only be tightened after creation. To loosen a task, the owner creates a new task.

### 3.4 `authorize`: the only agent payment function

```
authorize(uint256 taskId, address seller, uint256 amount, bytes32 originHash,
          bytes32 resourceHash, uint256 validBefore)
  returns (Outcome outcome, uint8 code, bytes32 paymentId, bytes32 requestId)
```

- `originHash` = keccak256 of the seller URL's origin string (for example `https://stays.example`), computed by the MCP.
- `validBefore` must be in the future and at most `now + 10 minutes`.
- The vault picks the nonce: `paymentId = keccak256(address(this), taskId, ++paymentCounter)`.

Checks, in this exact order. The first failing check decides the outcome:

| # | Check | Outcome / code |
|---|---|---|
| 1 | vault frozen, task paused, or TaskSeller disallowed by the breaker | Blocked `FROZEN` |
| 2 | task closed, expired, or does not exist | Blocked `TASK_INACTIVE` |
| 3 | seller not allowed in task, `originHash` mismatch, or `blocked[seller]` | Blocked `PAYEE_NOT_ALLOWED` |
| 4 | `amount * 10_000 > maxPrice * (10_000 + tolBps)` | Blocked `PRICE_ABOVE_QUOTE` |
| 5 | `amount > budget - spent - reserved`, or `amount > usdcBalance - totalReserved` | Blocked `OVER_BUDGET` |
| 6 | `dayUsed[today] + amount > dailyCap` | Blocked `OVER_DAILY_CAP` |
| 7 | amount > approvalThreshold, OR `!seenSeller[seller]`, OR `minuteCount >= maxPerMinute` in the current 60 s window | NeedsApproval, code = bitmask (1 = over threshold, 2 = new seller, 4 = too fast) |
| 8 | all pass | Authorized |

- Step 7 is skipped if a Granted, unexpired Approval exists with the same taskId and seller, `amount <= maxAmount`, and the same resourceHash. That approval becomes Used.
- NeedsApproval creates an Approval (`expiresAt = now + 300`) unless an identical Pending one exists, and emits `ApprovalRequested`. It does not reserve funds and does not count toward the breaker.
- Blocked: emits `PaymentBlocked(taskId, seller, amount, code)` and returns. It never reverts. Then it runs the breaker (3.6).
- Authorized:
  - Build the EIP-3009 digest (3.5), set `approvedDigest[digest] = paymentId`, store the Payment.
  - `task.reserved += amount`, `totalReserved += amount`, `dayUsed[today] += amount`.
  - `seenSeller[seller] = true`, bump the minute counter.
  - Emit `PaymentAuthorized(paymentId, taskId, seller, amount, resourceHash, validBefore)`.

### 3.5 How the vault builds the digest (critical)

The agent never passes a digest. The vault computes:

```
structHash = keccak256(abi.encode(
    USDC.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(),
    address(this), seller, amount, 0 /*validAfter*/, validBefore, paymentId /*nonce*/))
digest = keccak256(abi.encodePacked("\x19\x01", USDC.DOMAIN_SEPARATOR(), structHash))
```

Read the type hash and domain separator from the USDC contract. Do not hard-code them.

`isValidSignature(bytes32 hash, bytes calldata) returns bytes4`: returns `0x1626ba7e` only if `approvedDigest[hash]` maps to a Payment that is Open and `block.timestamp < validBefore`. Otherwise it returns `0xffffffff`. The signature bytes are ignored. The vault signs nothing else: no permits, no other type hashes, with one exception for pay on delivery (section 11): a `ReceiveWithAuthorization` digest whose `to` is the official commerce-payments ERC-3009 collector, for a `PaymentInfo` the vault built itself.

### 3.6 Breaker (auto-pause)

On every Blocked outcome, push `(now, seller)` into the task's ring buffer. If the 3 entries are all within `breakerWindow`:

- If all 3 have the same seller: set that TaskSeller `allowed = false`. Emit `SellerAutoBlocked(taskId, seller)`. The task keeps running.
- Otherwise: `task.paused = true`. Emit `AutoPaused(taskId)`. If a different task auto-paused within the last `breakerWindow`, also set `frozen = true` and emit `VaultAutoFrozen()`.

Clear the buffer after it fires.

### 3.7 Settlement and release (anyone can call)

- `settle(paymentId)`: if Open and `USDC.authorizationState(address(this), paymentId)` is true:
  - Mark Settled.
  - `task.reserved -= amount`, `task.spent += amount`, `totalReserved -= amount`.
  - Emit `PaymentSettled`.
- `release(paymentId)`: if Open, `now >= validBefore`, and the nonce is unused:
  - Mark Released.
  - `task.reserved -= amount`, `totalReserved -= amount`, `dayUsed[payment.dayIndex] -= amount`.
  - Emit `PaymentReleased`.

### 3.8 Owner functions

- Instant with the owner's passkey:
  - `createTask(TaskParams)`:
    - Params: name (emitted in `TaskCreated`, not stored), agentId, budget ≤ dailyCap, expiry, approvalThreshold ≤ default, maxPerMinute ≤ default, plus arrays of seller, originHash, origin string, maxPrice and tolBps.
    - Emits `TaskCreated`, plus one `TaskSellerAdded(taskId, seller, originHash, origin, maxPrice, tolBps)` per seller.
  - `approve(requestId)`, `reject(requestId)`.
  - `unfreeze()`, `unpauseTask(taskId)`, `reallowTaskSeller(taskId, seller)`.
  - `rotateAgent(agentId, newKey)`: replaces the key in place, keeping the same limits.
  - `confirmDispute(paymentId)`.
- Instant, tightening only. Each reverts if it would loosen:
  - `freeze()`, `pauseTask`, `closeTask`.
  - `lowerTask(taskId, newBudget, newThreshold, newMaxPerMinute)`.
  - `removeTaskSeller`, `lowerTaskSellerPrice`.
  - `setDailyCapLower`, `setDefaultThresholdLower`, `setDefaultMaxPerMinuteLower`.
  - `blockSeller(seller)`.
- Delayed loosening (`DELAY = 600`):
  - `proposeChange(ChangeKey key, uint256 value) returns changeId`.
  - Keys: `DAILY_CAP`, `DEFAULT_THRESHOLD`, `DEFAULT_MAX_PER_MINUTE`, `UNBLOCK_SELLER` (value = address), `ADD_AGENT` (value = address).
  - Emits `ChangeProposed(changeId, key, value, executeAfter)`.
  - `cancelChange(changeId)` is owner-only and instant.
  - `executeChange(changeId)` can be called by anyone once `now >= executeAfter`.
- Withdrawals:
  - `withdraw(amount)`: pays only to `owner()`, and only up to `usdcBalance - totalReserved`.
  - `withdrawAll()`: sets `frozen = true`, then withdraws the unreserved balance to the owner.

### 3.9 Agent function besides `authorize`

`flagDispute(paymentId, bytes32 evidenceHash)`: records a flag and emits `DisputeFlagged`. It never moves money and never changes scores. Only the owner's `confirmDispute` increments `confirmedDisputes[seller]`.

### 3.10 Events (indexer depends on these exact names)

- Factory: `VaultCreated(owner, vault)`.
- Tasks: `TaskCreated`, `TaskSellerAdded`, `TaskLowered`, `TaskClosed`, `TaskPaused` (manual `pauseTask`), `TaskSellerRemoved`, `TaskSellerPriceLowered`, `TaskSellerReallowed`.
- Payments:
  - `PaymentAuthorized`, `PaymentBlocked`.
  - `ApprovalRequested(requestId, taskId, seller, amount, resourceHash, reasonMask, expiresAt)`, `ApprovalGranted`, `ApprovalRejected`.
  - `PaymentSettled`, `PaymentReleased`.
  - Pay on delivery (section 11): `CaptureOperatorSet`, `PaymentEscrowTerms`, `PaymentEscrowed`, `PaymentReclaimed`.
- Breaker and freezes: `AutoPaused`, `SellerAutoBlocked`, `VaultAutoFrozen`, `Frozen`, `Unfrozen`, `TaskUnpaused`.
- Rule changes: `ChangeProposed`, `ChangeExecuted`, `ChangeCancelled`, `RuleTightened(key, value)`, `SellerBlocked`.
- Agents: `AgentAdded`, `AgentRotated`.
- Disputes: `DisputeFlagged`, `DisputeConfirmed`.
- Funds: `Deposited` (emitted by a `deposit(amount)` helper that pulls USDC with transferFrom), `Withdrawn`.

### 3.11 Read access

The vault exposes public view getters for:

- `config`, `tasks`, `taskSeller(taskId, seller)`;
- `payments`, `approvals`, `changes`;
- `dayUsed`, `totalReserved`, `blocked`, `seenSeller`, `agentKeyOf`.

### 3.12 Security requirements

- Checks-effects-interactions order everywhere, plus `ReentrancyGuard` on functions that move tokens. Use `SafeERC20`.
- No `delegatecall`. No upgradeability. No `selfdestruct`.
- Custom errors for reverts. Reason codes for blocks: `FROZEN=1, TASK_INACTIVE=2, PAYEE_NOT_ALLOWED=3, PRICE_ABOVE_QUOTE=4, OVER_BUDGET=5, OVER_DAILY_CAP=6`, and for pay on delivery `OPERATOR_NOT_ALLOWED=7` (section 11).

## 4. Invariants (fuzzed; must always hold)

1. For every task: `spent + reserved <= budget`.
2. For every day: `dayUsed[day] <= dailyCap` in force when each authorisation happened.
3. `usdc.balanceOf(vault) + sum(amount of Open payments whose nonce is already used) >= totalReserved`.
4. A paymentId is authorised at most once. `isValidSignature` is never valid after `validBefore` or once a payment is not Open.
5. No Authorized payment goes to a seller that is disallowed in its task or globally blocked.
6. While frozen or the task is paused, no new Authorized outcome.
7. Only the owner changes rules. No agent call changes Config, Task limits, sellers, or agents.
8. An Approval is Used at most once and never after `expiresAt`.
9. No Authorized amount above `maxPrice * (10_000 + tolBps) / 10_000`.
10. A loosened value never applies before its `executeAfter`.
11. Every digest with a non-zero `approvedDigest` entry is a USDC TransferWithAuthorization from the vault to an allowed seller.
12. USDC leaves the vault only via an approved authorisation or a withdrawal to `owner()`.

## 5. Tests the contracts must pass

- Unit tests: every function and every reason code.
- Fuzz: `runs = 256`. Invariant tests: `runs = 256, depth = 500`, with a handler covering all agent, owner and anyone functions.
- Attack tests, one each:
  - Prompt-injected payee.
  - Leaked agent key (spends only within limits).
  - Agent passes a forged digest or permit (must fail).
  - Agent self-refund (no such path).
  - Replayed authorisation.
  - Price inflation.
  - Agent tries owner functions.
  - Retry storm (breaker fires).
  - Seller-forced pause (seller auto-blocked, not the task).
  - Withdrawal to a non-owner (impossible).
  - Reentrancy through a malicious token mock.
  - Stranger calling authorize (reverts).
- Fork test on Base Sepolia: deploy a vault, fund it, authorise, then call real USDC `transferWithAuthorization` (bytes-signature overload) from a third party and assert the seller is paid and `settle` works.
- Slither: 0 high findings. Coverage: above 90% lines on `QuvaVault` and `QuvaVaultFactory`. GitHub Actions runs build, tests and Slither on every push.

## 6. Quva MCP (`packages/mcp`)

- stdio MCP server built with the official TypeScript MCP SDK and viem. Published name: `quva-mcp`.
- Environment:
  - `QUVA_VAULT`, `QUVA_TASK`, `QUVA_AGENT_KEY`, `QUVA_RPC`.
  - `QUVA_INDEXER_URL` (optional, for history).
- Tools. Descriptions are fixed strings, and fetched content is never placed in them.

| Tool | What it does |
|---|---|
| `quva_fetch(url, method?, headers?, body?)` | See flow below |
| `quva_budget()` | Task budget, spent, reserved, remaining; daily cap and today's usage. Read from chain. |
| `quva_status(requestId?)` | Task state (active, paused, closed), plus the status of one approval request |
| `quva_flag_dispute(paymentId, reason)` | Calls `flagDispute` with `evidenceHash = keccak256(reason)`; says plainly that no money moves |
| `quva_history(limit?)` | Recent ledger rows for this task from the indexer |

The `quva_fetch` flow:

1. Refuse any URL whose origin is not in this task's sellers (read `TaskSellerAdded` origins from chain logs). No network call is made for refused URLs.
2. Send the request. If not 402, return the response (body marked as untrusted data).
3. On 402, parse the x402 v2 payment requirements and pick an `exact` option on Base Sepolia in USDC. If none exists, return an error.
4. Simulate `authorize` with `eth_call`, then always send the transaction, so blocked attempts are logged onchain. Wait 1 confirmation and read the outcome from the receipt's events.
5. Blocked: return the plain-English reason. NeedsApproval: return `{status:"waiting_for_owner", requestId, expiresAt}` straight away. Authorized (`authorize` was called with `validBefore = now + min(maxTimeoutSeconds, 600)`): build the x402 `exact` payment payload with `from = vault`, the vault-chosen nonce, `validAfter = 0`, the `validBefore` passed to `authorize`, and a non-empty placeholder signature (the vault is ERC-1271). Retry the request with the payment header.
6. When the agent calls again after an approval, fetch a fresh 402. The matching approval is consumed inside `authorize`.

- Nonce manager plus a per-task queue, so parallel calls do not collide.
- No tools exist to create tasks, change limits, approve, unfreeze, withdraw or refund. Do not add any.

## 7. Indexer (`services/indexer`)

Ponder. Factory pattern: index `VaultCreated`, then every event in 3.10 for each vault.

Tables:
- `vault`, `task`, `task_seller`.
- `payment`: one row per authorize call, whatever the outcome, with code, plain reason and tx hash.
- `approval`, `change`, `dispute`.

It exposes the read API the web app needs (Ponder's built-in SQL/GraphQL or a small Hono API). Live updates go to the app (Ponder client live queries, or SSE if simpler). The chain is the truth: never mutate state from anywhere but events.

## 8. Keeper (`services/keeper`)

A Node script run on an interval (every 30 s). It:
- calls `settle` on Open payments whose nonce is used;
- calls `release` on Open payments past `validBefore`;
- calls `executeChange` on due changes.

It reads candidates from the indexer and uses its own funded key, `KEEPER_KEY`. Correctness never depends on it: the app also offers these calls.

## 9. Test sellers (`apps/sellers`)

Next.js app with x402 v2 middleware (`exact`, Base Sepolia, USDC). Three paid routes, each with a fixed price, a `payTo` address supplied by the owner, and returning JSON:

| Seller | Route | Price |
|---|---|---|
| ClimaAPI | `/api/clima/forecast` | $0.10 |
| StayData | `/api/stays/full` | $2.50 |
| SkyFare | `/api/fares` | $0.80 |

SkyFare also exposes `/api/fares/premium` priced at $7.00, used to show `PRICE_ABOVE_QUOTE`. The facilitator URL comes from `.env`.

## 10. Owner app (`apps/web`)

- Next.js App Router, TypeScript, Tailwind, shadcn/ui, wagmi plus viem, with the Base Account connector. Port the visuals from `design/*.dc.html` (see CLAUDE.md).
- Fonts: JetBrains Mono for the app. The landing page uses Inter Tight 800 for the hero headline and Space Grotesk 700 for the footer wordmark.
- Colours:
  - Background `#F6FAF9`, ink `#0F1A17`, muted `#5B6B66`, card border `#E2ECE9`.
  - Teal `#0F766E` / `#115E59` / `#14B8A6` / `#5EEAD4`.
  - Red `#B91C1C`, amber `#92400E` on `#FEF3C7`, blue `#1E40AF` on `#DBEAFE`.
  - Animated light-green ribbon canvas background on every page.
- Pages:
  - `/` (landing).
  - `/app/live`, `/app/ledger`, `/app/new-task`, `/app/rules`, `/app/connect`, `/app/security`.
  - `/approve/[requestId]` (mobile-first).
- Onboarding: connect Base Account, then `createVault` and USDC `approve` + `deposit`, batched into one prompt with EIP-5792 `wallet_sendCalls` where supported.
- New task:
  - Template prefill.
  - A seller probe: a server route fetches the seller URL unpaid and reads the 402 `payTo` and price, which prefills the seller address and max price.
  - The owner edits, then calls `createTask`.
- Approvals: shows the exact seller, amount, task and expiry from chain; Approve or Reject calls the vault.
- Rules: shows global limits, pending changes with a countdown and Cancel, propose-raise flows, tighten flows, the breaker state, and the agent keys with Rotate.
- Plain-English text for every reason code lives in `packages/shared`.
- Security page: invariants, latest CI results and verified contract links. Use placeholders until real numbers exist; never invent numbers.

## 11. Pay on delivery (`auth-capture`)

Built in Prompt 14 against `base/commerce-payments` v1.1 (`AuthCaptureEscrow`, `ERC3009PaymentCollector`); research and addresses in `docs/AUTH_CAPTURE.md`.

- `authorizeEscrow(taskId, seller, amount, originHash, resourceHash, validBefore, terms)` is `authorize` for the `auth-capture` scheme. It runs the same checks in the same order, then one more: the operator in `terms` must be the one the owner registered for that seller (`setCaptureOperator`), else it is blocked with code 7, `OPERATOR_NOT_ALLOWED`.
  - The operator is the x402 `captureAuthorizer`: the address that alone can authorize, capture, void and refund in the escrow. For our test sellers it is the self-hosted facilitator (`services/facilitator`), because the public facilitator does not offer `auth-capture`.
  - The vault rebuilds `PaymentInfo` itself: operator = the registered operator, payer = the vault, receiver = the allowed seller, token = USDC, maxAmount = amount, preApprovalExpiry = validBefore, capture deadline ≤ 1 hour from now, refund deadline ≥ capture deadline, **no fees** (`minFeeBps = maxFeeBps = 0`, `feeReceiver = 0`), and a salt from the paymentId. When the seller names a `receiverAuthorizer`, the salt is x402's binding `keccak256(abi.encode(typehash, receiverAuthorizer, 0, paymentId))`; the receiverAuthorizer only feeds the salt and can never move money.
  - The vault approves only a `ReceiveWithAuthorization` from itself to the official collector, for `maxAmount` until `validBefore`, with nonce = the escrow's hash of that `PaymentInfo` with the payer zeroed. USDC lets only the collector use it, and the nonce fixes every field, so the money can only go to the seller or back to the vault.
- `settle(paymentId)` books a collected auth-capture payment as spent and marks it **Escrowed**.
- `reclaim(paymentId)`, callable by anyone from the capture deadline, pulls back whatever the escrow still holds and credits the task budget and the day with everything that came back (reclaimed, voided or refunded). The payment ends **Returned**, or **Settled** if the seller captured all of it.
- `paymentInfo(paymentId)` returns the `PaymentInfo` the vault committed to, so the agent and the keeper never rebuild it.
- The MCP prefers `auth-capture` when a seller offers it on terms the vault can commit to exactly: escrow flow, ERC-3009, no fees, no policy, our escrow, and a capture deadline within an hour. Otherwise it pays with `exact`.
