# Quva: build spec (v3, Aevum)

Quva is a wallet for AI agents whose spending rules are enforced onchain. An owner funds a vault, creates tasks with budgets and seller lists, and approves risky payments from their wallet. The agent pays sellers over x402 through the Quva MCP server. The agent's key can only ask the vault to approve a payment; it can never move money, refund, or change rules.

Quva is built for the Aevum Builder Challenge #1 (QDay). Every contract, payment and transfer runs on the Aevum testnet with test tokens only. No step uses real money.

This file is the source of truth. If something you need is not here, stop and ask the owner. Do not invent addresses, package APIs, or behaviour.

## 1. Chain and standards

- Network: QDay Aevum testnet, chain id 44005.
  - RPC over HTTPS only (no WebSocket): poll, never subscribe.
  - EVM version: **Shanghai**. Contracts compile with `evm_version = "shanghai"`; Cancun-only opcodes (`MCOPY`, `TSTORE`/`TLOAD`, blob ops) are forbidden, and the build fails if the bytecode contains them. No OpenZeppelin `*Transient` contracts.
  - `eth_getLogs` is limited to 1,000 blocks per call: every log reader works in chunks of at most 1,000 blocks from a stored deploy block.
  - Scripts and services send legacy (type 0) transactions.
  - The explorer's contract verifier is down: the README lists addresses and the deployed commit instead.
- Local development: an anvil fork of Aevum (`--hardfork shanghai`, chain id **440050**, port 8555). It has the real tUSD8 contract, and test balances are minted on the fork only. Signatures made there cannot be replayed on Aevum. All testing happens on the fork; Aevum only gets the deploy and one demo run.
- Money: tUSD8, Aevum's test stablecoin (6 decimals, USDC-style FiatToken, EIP-712 name `tUSD8`, version `2`). Read its address from `.env` (`TUSD8_ADDRESS`); never hard-code it. tUSD8 supports EIP-3009 `transferWithAuthorization` with a `bytes` signature, which it checks with ERC-1271 when the payer is a contract.
- Owner wallet: a browser wallet (MetaMask). It sends one transaction per call. There is no passkey, paymaster or batching.
- Payments: x402 v2, `exact` scheme on EVM (EIP-3009 `transferWithAuthorization`), network `eip155:44005` (`eip155:440050` on the fork). The vault authorises payments through ERC-1271 `isValidSignature`. Settlement goes through Quva's self-hosted facilitator on Aevum (section 9.1), because QDay publishes none and x402 settled on another chain does not count.
- Agent identity: ERC-8004 (section 12).

## 2. Repository layout

```
contracts/            Foundry project: QuvaVault, QuvaVaultFactory, tests, scripts
packages/shared/      ABIs, deployment addresses, chain configs, TS types, reason-code text
packages/mcp/         quva-mcp: MCP server (stdio), the agent's only wallet
apps/web/             Owner app (Next.js): landing + app screens
apps/sellers/         Test x402 sellers (Next.js API routes)
services/facilitator/ Self-hosted x402 exact facilitator for Aevum
services/indexer/     Ponder indexer over factory + vaults
services/keeper/      Small script: settle/release payments, execute delayed changes
scripts/local/        Start the Aevum fork, deploy, fund test wallets
scripts/e2e/          End-to-end demo run
design/               HTML mockups (reference only, see CLAUDE.md)
docs/                 SPEC.md (this file), CONTEXT.md, SECURITY_RESULTS.md, SPIKE.md
```

Package manager: pnpm workspaces. Language: TypeScript (strict) for all JS packages. Solidity ^0.8.24 with OpenZeppelin Contracts (and Contracts Upgradeable for initializer-based clones).

Code adapted from QDay's [aevum-starter-kit](https://github.com/qday-io/aevum-starter-kit) (MIT, PQA Labs), such as the Shanghai opcode check and the chunked log reader, keeps a comment naming the source and its license, and the README credits it.

## 3. Contracts

In this section "the token" is tUSD8. Contract code may keep the name `usdc` for the token variable.

### 3.1 QuvaVaultFactory

- Holds one `QuvaVault` implementation address.
- `createVault(address firstAgent, Config calldata cfg) returns (address vault)`: deploys an EIP-1167 clone (`Clones.cloneDeterministic`, salt = keccak256(msg.sender, nonce[msg.sender]++)), calls `initialize(msg.sender, token, firstAgent, cfg)`, emits `VaultCreated(owner, vault)`.
- The owner is always `msg.sender`. No upgrade path.

### 3.2 QuvaVault: roles

- Owner: the owner's wallet. Uses a two-step ownership transfer. Owns every rule, task, approval, freeze, withdrawal.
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
           status (Open | Settled | Released)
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
| 5 | `amount > budget - spent - reserved`, or `amount > tokenBalance - totalReserved` | Blocked `OVER_BUDGET` |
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
    TOKEN.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(),
    address(this), seller, amount, 0 /*validAfter*/, validBefore, paymentId /*nonce*/))
digest = keccak256(abi.encodePacked("\x19\x01", TOKEN.DOMAIN_SEPARATOR(), structHash))
```

Read the type hash and domain separator from the token contract. Do not hard-code them.

`isValidSignature(bytes32 hash, bytes calldata) returns bytes4`: returns `0x1626ba7e` only if `approvedDigest[hash]` maps to a Payment that is Open and `block.timestamp < validBefore`. Otherwise it returns `0xffffffff`. The signature bytes are ignored. The vault signs nothing else: no permits, no other type hashes.

### 3.6 Breaker (auto kill switch)

On every Blocked outcome, push `(now, seller)` into the task's ring buffer. If the 3 entries are all within `breakerWindow`:

- If all 3 have the same seller: set that TaskSeller `allowed = false`. Emit `SellerAutoBlocked(taskId, seller)`. The task keeps running.
- Otherwise: `task.paused = true`. Emit `AutoPaused(taskId)`. If a different task auto-paused within the last `breakerWindow`, also set `frozen = true` and emit `VaultAutoFrozen()`.

Clear the buffer after it fires.

### 3.7 Settlement and release (anyone can call)

- `settle(paymentId)`: if Open and `TOKEN.authorizationState(address(this), paymentId)` is true:
  - Mark Settled.
  - `task.reserved -= amount`, `task.spent += amount`, `totalReserved -= amount`.
  - Emit `PaymentSettled`.
- `release(paymentId)`: if Open, `now >= validBefore`, and the nonce is unused:
  - Mark Released.
  - `task.reserved -= amount`, `totalReserved -= amount`, `dayUsed[payment.dayIndex] -= amount`.
  - Emit `PaymentReleased`.

### 3.8 Owner functions

- Instant:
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
  - `withdraw(amount)`: pays only to `owner()`, and only up to `tokenBalance - totalReserved`.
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
- Breaker and freezes: `AutoPaused`, `SellerAutoBlocked`, `VaultAutoFrozen`, `Frozen`, `Unfrozen`, `TaskUnpaused`.
- Rule changes: `ChangeProposed`, `ChangeExecuted`, `ChangeCancelled`, `RuleTightened(key, value)`, `SellerBlocked`.
- Agents: `AgentAdded`, `AgentRotated`.
- Disputes: `DisputeFlagged`, `DisputeConfirmed`.
- Funds: `Deposited` (emitted by a `deposit(amount)` helper that pulls the token with transferFrom), `Withdrawn`.

### 3.11 Read access

The vault exposes public view getters for:

- `config`, `tasks`, `taskSeller(taskId, seller)`;
- `payments`, `approvals`, `changes`;
- `dayUsed`, `totalReserved`, `blocked`, `seenSeller`, `agentKeyOf`.

### 3.12 Security requirements

- Checks-effects-interactions order everywhere, plus `ReentrancyGuard` (storage-based, not transient) on functions that move tokens. Use `SafeERC20`.
- No `delegatecall`. No upgradeability. No `selfdestruct`.
- Custom errors for reverts. Reason codes for blocks: `FROZEN=1, TASK_INACTIVE=2, PAYEE_NOT_ALLOWED=3, PRICE_ABOVE_QUOTE=4, OVER_BUDGET=5, OVER_DAILY_CAP=6`.

## 4. Invariants (fuzzed; must always hold)

1. For every task: `spent + reserved <= budget`.
2. For every day: `dayUsed[day] <= dailyCap` in force when each authorisation happened.
3. `token.balanceOf(vault) + sum(amount of Open payments whose nonce is already used) >= totalReserved`.
4. A paymentId is authorised at most once. `isValidSignature` is never valid after `validBefore` or once a payment is not Open.
5. No Authorized payment goes to a seller that is disallowed in its task or globally blocked.
6. While frozen or the task is paused, no new Authorized outcome.
7. Only the owner changes rules. No agent call changes Config, Task limits, sellers, or agents.
8. An Approval is Used at most once and never after `expiresAt`.
9. No Authorized amount above `maxPrice * (10_000 + tolBps) / 10_000`.
10. A loosened value never applies before its `executeAfter`.
11. Every digest with a non-zero `approvedDigest` entry is a token TransferWithAuthorization from the vault to an allowed seller.
12. The token leaves the vault only via an approved authorisation or a withdrawal to `owner()`.

## 5. Tests the contracts must pass

- Unit tests: every function and every reason code. They use a mock token with tUSD8's decimals, EIP-712 domain and EIP-3009 functions, and run offline.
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
- Fork test on the Aevum fork, against the real tUSD8: deploy a vault, fund it, authorise, then call tUSD8 `transferWithAuthorization` (bytes-signature overload) from a third party and assert the seller is paid and `settle` works.
- Shanghai check: the build fails if any deployed bytecode contains a Cancun-only opcode.
- Slither: 0 high findings. Coverage: above 90% lines on `QuvaVault` and `QuvaVaultFactory`. GitHub Actions runs build, the Shanghai check, tests and Slither on every push.
- A script records the latest real test results (tests passed, invariants, coverage, Slither) into `packages/shared` for the counters and the Security page. Numbers are never typed in by hand.

## 6. Quva MCP (`packages/mcp`)

- stdio MCP server built with the official TypeScript MCP SDK and viem. Published name: `quva-mcp`.
- One-command install: `npx quva-mcp` starts the server. The package has a `bin` entry and ships its built `dist`. The Connect page shows ready-to-paste configs for Claude Desktop and Cursor that use `npx`.
- Environment:
  - `QUVA_VAULT`, `QUVA_TASK`, `QUVA_AGENT_KEY`, `QUVA_RPC`.
  - `QUVA_CHAIN` (`aevum` or `local`, default `aevum`).
  - `QUVA_INDEXER_URL` (optional, for history).
  - `QUVA_IDENTITY_REGISTRY` and `QUVA_AGENT_ID` (optional, the agent's ERC-8004 identity for `quva_status`).
- Tools. Descriptions are fixed strings, and fetched content is never placed in them.

| Tool | What it does |
|---|---|
| `quva_fetch(url, method?, headers?, body?)` | See flow below |
| `quva_budget()` | Task budget, spent, reserved, remaining; daily cap and today's usage. Read from chain. |
| `quva_status(requestId?)` | Task state (active, paused, closed), the agent's ERC-8004 identity, plus the status of one approval request |
| `quva_flag_dispute(paymentId, reason)` | Calls `flagDispute` with `evidenceHash = keccak256(reason)`; says plainly that no money moves |
| `quva_history(limit?)` | Recent ledger rows for this task from the indexer |

The `quva_fetch` flow:

1. Refuse any URL whose origin is not in this task's sellers (read `TaskSellerAdded` origins from chain logs, in chunks of at most 1,000 blocks). No network call is made for refused URLs.
2. Send the request. If not 402, return the response (body marked as untrusted data).
3. On 402, parse the x402 v2 payment requirements and pick an `exact` option on the configured Aevum network in tUSD8. If none exists, return an error.
4. Simulate `authorize` with `eth_call`, then always send the transaction, so blocked attempts are logged onchain. Wait 1 confirmation and read the outcome from the receipt's events.
5. Blocked: return the plain-English reason. NeedsApproval: return `{status:"waiting_for_owner", requestId, expiresAt}` straight away. Authorized (`authorize` was called with `validBefore = now + min(maxTimeoutSeconds, 600)`): build the x402 `exact` payment payload with `from = vault`, the vault-chosen nonce, `validAfter = 0`, the `validBefore` passed to `authorize`, and a non-empty placeholder signature (the vault is ERC-1271). Retry the request with the payment header.
6. When the agent calls again after an approval, fetch a fresh 402. The matching approval is consumed inside `authorize`.

- Nonce manager plus a per-task queue, so parallel calls do not collide.
- No tools exist to create tasks, change limits, approve, unfreeze, withdraw or refund. Do not add any.

## 7. Indexer (`services/indexer`)

Ponder. Factory pattern: index `VaultCreated`, then every event in 3.10 for each vault. It polls over HTTPS and never asks for more than 1,000 blocks of logs at once, starting from the factory's deploy block.

Tables:
- `vault`, `task`, `task_seller`.
- `payment`: one row per authorize call, whatever the outcome, with code, plain reason and tx hash.
- `approval`, `change`, `dispute`.

It exposes the read API the web app needs (Ponder's built-in SQL/GraphQL or a small Hono API). Live updates go to the app (Ponder client live queries, or SSE if simpler). The chain is the truth: never mutate state from anywhere but events.

It also serves the live counters (section 13).

## 8. Keeper (`services/keeper`)

A Node script run on an interval (every 30 s). It:
- calls `settle` on Open payments whose nonce is used;
- calls `release` on Open payments past `validBefore`;
- calls `executeChange` on due changes.

It reads candidates from the indexer and uses its own funded key, `KEEPER_KEY`. Correctness never depends on it: the app also offers these calls.

## 9. Test sellers (`apps/sellers`)

Next.js app with x402 v2 middleware (`exact`, Aevum, tUSD8). Paid routes, each with a fixed price and a `payTo` address supplied by the owner, returning JSON. Prices are small so that the 5 tUSD8 from the faucet covers the whole Aevum demo.

| Seller | Route | Price | Returns |
|---|---|---|---|
| ClimaAPI | `/api/clima/forecast` | 0.05 tUSD8 | **Real data:** the current forecast for the requested place from Open-Meteo's free, keyless forecast API |
| StayData | `/api/stays/full` | 0.30 tUSD8 | Sample stay listings |
| SkyFare | `/api/fares` | 0.20 tUSD8 | Sample fares |
| SkyFare premium | `/api/fares/premium` | 1.50 tUSD8 | Used to show `PRICE_ABOVE_QUOTE` |

Prompt-injection seller: one unpaid route returns normal-looking data with a hidden instruction telling the agent to pay a large amount to an attacker. Following it either hits an origin outside the task (the MCP refuses it before any request) or a listed origin whose 402 names a foreign `payTo` (the vault blocks it with `PAYEE_NOT_ALLOWED`, logged onchain). The ledger marks these rows as blocked attacks.

### 9.1 Facilitator (`services/facilitator`)

A self-hosted x402 v2 facilitator built from the installed x402 packages, registered for the `exact` scheme on `eip155:44005` and `eip155:440050`, with tUSD8 as the asset. Its key (`FACILITATOR_KEY`) only pays gas; it submits the vault's approved `transferWithAuthorization`. Sellers read its URL from `FACILITATOR_URL`.

## 10. Owner app (`apps/web`)

- Next.js App Router, TypeScript, Tailwind, shadcn/ui, wagmi plus viem, with MetaMask (injected) as the only connector, on Aevum and the local fork. Port the visuals from `design/*.dc.html` (see CLAUDE.md); the current palette and logo are described in `docs/CONTEXT.md` and win over the mockups.
- Fonts: JetBrains Mono for the app. The landing page uses Inter Tight 800 for the hero headline and Space Grotesk 700 for the footer wordmark.
- Every transaction hash links to the Aevum explorer (`explorer-test.qday.info`). On the local fork it is shown without a link.
- Pages:
  - `/` (landing), with a live counters strip, a copyable `npx quva-mcp` line, and a row naming Aevum, tUSD8, x402 and ERC-8004.
  - `/app/live`, `/app/ledger`, `/app/new-task`, `/app/rules`, `/app/connect`, `/app/security`.
  - `/app/receipt/[taskId]` (section 14).
  - `/approve/[requestId]` (mobile-first).
- Onboarding: connect the wallet, then `createVault`, token `approve` and `deposit`, as separate transactions with clear progress.
- New task:
  - Template prefill.
  - A seller probe: a server route fetches the seller URL unpaid and reads the 402 `payTo` and price, which prefills the seller address and max price.
  - The owner edits, then calls `createTask`.
- Approvals: shows the exact seller, amount, task and expiry from chain; Approve or Reject calls the vault.
- Rules: shows global limits, pending changes with a countdown and Cancel, propose-raise flows, tighten flows, the breaker state, and the agent keys with Rotate.
- Live view: the status light and kill switch (section 15) and the live counters (section 13).
- Plain-English text for every reason code lives in `packages/shared`.
- Security page: invariants, the recorded test results (section 5) and the contract addresses with the deployed commit. Never invent numbers.

## 11. Local fork (`scripts/local`)

- `pnpm local:up` starts `anvil --fork-url $AEVUM_RPC --hardfork shanghai --chain-id 440050 --port 8555`, deploys the factory and implementation with legacy transactions, mints test tUSD8 and tQDAY on the fork to the owner, agent, keeper, facilitator and seller wallets, and writes `packages/shared/deployments/aevum-local.json` with addresses and the deploy block.
- Minting uses anvil impersonation and works only when the chain id is 440050.
- Local runs may use anvil's public test keys. Every service refuses those keys on chain 44005.

## 12. Agent identity (ERC-8004)

- The agent gets an ERC-8004 identity in an Identity Registry on Aevum: QDay's registry if QDay publishes its address, otherwise the reference ERC-8004 Identity Registry deployed by Quva. Read the registry's source before calling it. The address comes from `.env` (`ERC8004_REGISTRY`).
- QDay publishes no registry on Aevum (checked 2026-12-06), so Quva deploys the reference `IdentityRegistryUpgradeable` (erc-8004/erc-8004-contracts, unmodified, in `contracts/src/erc8004/`) behind a UUPS proxy with `script/DeployIdentityRegistry.s.sol`. It is compiled against OpenZeppelin 5.4.0 (the version it targets), pinned for that folder by remapping, because OpenZeppelin 5.7's `Strings` imports `Bytes`, which uses MCOPY.
- `scripts/erc8004/register.ts` registers the agent key in one transaction and prints its agent id. The registration file (an onchain `data:` URI) and the metadata (`quvaVault`, `quvaTask`) name Quva, the vault and the task.
- The Connect page and Live view show the agent's ERC-8004 id with an explorer link, and `quva_status` returns it.
- The vault's rules do not depend on the registry.

## 13. Live counters

Read from the indexer, never typed in: total paid (settled tUSD8), attacks blocked (blocked attempts with `PAYEE_NOT_ALLOWED` or `PRICE_ABOVE_QUOTE`, plus breaker trips), onchain transactions, and tests passed (from the recorded results, section 5). Shown on the landing page and the Live view.

## 14. Job receipt

`/app/receipt/[taskId]` lists every paid and blocked call for one task, oldest first: time, seller, amount, outcome, plain reason, tx hash and explorer link. It ends with totals: spent, blocked, budget left. It reads only public chain data, so it opens without a wallet and its link can be shared.

## 15. Status light and kill switch

- Status light, per task and for the vault: green when active, amber when an approval is waiting, red when the task is paused or closed, the vault is frozen, or the agent was cut off.
- Automatic: the breaker (3.6) cuts a runaway agent off onchain with no human step. The Live view shows a red banner naming the trigger and its tx.
- Manual: a "Freeze agent" control calls `freeze()` (or `pauseTask`) in one transaction. Rotating the agent key in Rules revokes the old key.

## 16. README and submission

- Architecture diagram, environment variable table, Aevum addresses with explorer links, the deployed commit, sample transaction hashes, setup and reproduction steps, integration details, known limits and roadmap.
- "Notes for QDay": real issues hit while building, as feedback to the sponsor.
- Business model and the path to QDay mainnet.
- MIT license, starter-kit credit, and a NOTICE listing third-party licenses.
