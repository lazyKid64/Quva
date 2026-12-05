# Quva build prompts

Run these in order. Each prompt is one step: it reads CLAUDE.md and the SPEC sections it names, builds one part, runs one check, and makes one commit. "Stop and ask me" means wait for the owner's reply before continuing.

## Prompt 0: scaffold the monorepo

Read CLAUDE.md and docs/SPEC.md in full before doing anything.

First, print the installed versions of node, pnpm, forge and slither. If any is missing, stop and tell me.

Scaffold the monorepo exactly as SPEC.md section 2, nothing more:
- pnpm-workspace.yaml covering packages/*, apps/*, services/*. Root package.json with scripts "typecheck" (pnpm -r typecheck) and "build" (pnpm -r build).
- contracts/: a Foundry project (forge init without its sample contract, script or test). Install OpenZeppelin/openzeppelin-contracts and OpenZeppelin/openzeppelin-contracts-upgradeable at their latest release tags with forge install. Write remappings.txt.
- contracts/foundry.toml:
  - solc 0.8.24, optimizer on with 200 runs, via_ir off
  - [fuzz] runs = 256; [invariant] runs = 256, depth = 500
  - rpc_endpoints: base_sepolia = "${BASE_SEPOLIA_RPC}"
  - etherscan: base_sepolia with key "${BASESCAN_API_KEY}" and chain 84532
- packages/shared, packages/mcp, services/keeper: package.json (with a "typecheck" script running tsc --noEmit), tsconfig.json (strict, ES2022, NodeNext) and an empty src/index.ts. Do not create apps/web, apps/sellers or services/indexer yet.
- .gitignore: node_modules, .env, contracts/out, contracts/cache, .next, dist, .ponder.
- .env.example with these keys and no values: BASE_SEPOLIA_RPC, USDC_ADDRESS, DEPLOYER_PRIVATE_KEY, BASESCAN_API_KEY, FACILITATOR_URL, SELLER_CLIMA_PAYTO, SELLER_STAY_PAYTO, SELLER_SKY_PAYTO, KEEPER_KEY, QUVA_VAULT, QUVA_TASK, QUVA_AGENT_KEY, QUVA_RPC, QUVA_INDEXER_URL, NEXT_PUBLIC_FACTORY_ADDRESS, NEXT_PUBLIC_USDC_ADDRESS, NEXT_PUBLIC_INDEXER_URL, NEXT_PUBLIC_PAYMASTER_URL.
- README.md: the one-line description "An onchain-enforced wallet for AI agents. Plug in through the MCP server; budgets, allowlists and approvals run onchain." plus the folder layout from SPEC.md.

Check: run pnpm install, then forge build inside contracts/. Nothing else.
Commit: "Scaffold Quva monorepo".

## Prompt 1: spike, can a contract pay over x402?

Read CLAUDE.md and docs/SPEC.md (sections 1, 3.5 and 9).

Goal: before building the vault, answer one question with evidence. Can an x402 v2 "exact" payment on Base Sepolia settle when the payer is a smart contract that approves through ERC-1271? Everything here is throwaway, under contracts/spike/, scripts/spike/ and apps/sellers/.

Stop and ask me for BASE_SEPOLIA_RPC, USDC_ADDRESS, DEPLOYER_PRIVATE_KEY and FACILITATOR_URL. I put them in .env myself; tell me when you need them.

Build:
1. contracts/spike/SpikeSigner.sol, with:
   - owner-only approveDigest(bytes32);
   - isValidSignature(bytes32, bytes) returning 0x1626ba7e only for approved digests, else 0xffffffff;
   - owner-only sweep(address token).
   Plus a forge script to deploy it.
2. scripts/spike/check-usdc.ts (viem, read-only). On USDC_ADDRESS, print name(), version(), DOMAIN_SEPARATOR(), TRANSFER_WITH_AUTHORIZATION_TYPEHASH(), and whether the runtime bytecode contains the 4-byte selector of transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,bytes).
3. apps/sellers: a minimal Next.js app with one route, /api/spike, priced $0.01 in USDC on Base Sepolia through the x402 v2 Next.js middleware, using FACILITATOR_URL. Install the official x402 v2 packages, then read their README and type definitions in node_modules before writing code. Use only exports that exist.
4. scripts/spike/pay.ts:
   - GET /api/spike and read the 402 requirements.
   - Compute the EIP-3009 TransferWithAuthorization digest with from = SpikeSigner, using the domain separator and type hash read from USDC.
   - Call SpikeSigner.approveDigest(digest) with the deployer key.
   - Build the x402 exact payment payload with signature 0x01, retry the request, and print the full response and any facilitator error.
5. If the facilitator rejects the payment: try once with a self-hosted facilitator, if the installed x402 packages provide one. If they don't, have a third key call USDC.transferWithAuthorization (bytes overload) directly, to prove settlement works onchain.

After deploying SpikeSigner, stop and ask me to send it 1 test USDC. Then run the scripts yourself.

Write docs/SPIKE.md with:
- the USDC checks;
- the facilitator result, with the exact error if any;
- the direct-settlement result;
- one decision line: "FACILITATOR: public" or "FACILITATOR: self-hosted".

Do not start the vault. Commit: "Add ERC-1271 x402 spike".

## Prompt 2: QuvaVault and factory

Read CLAUDE.md, docs/SPEC.md (all of section 3) and docs/SPIKE.md.

Implement, exactly as SPEC section 3, the "exact" scheme only (section 11 is out of scope):
- contracts/src/interfaces/IQuvaVault.sol: structs, enums, events, custom errors.
- contracts/src/interfaces/IUSDC.sol: only the USDC functions SPEC uses.
- contracts/src/QuvaVault.sol and contracts/src/QuvaVaultFactory.sol.

Things that must be exactly right:
- Clones: the implementation constructor calls _disableInitializers(). Use OpenZeppelin upgradeable Ownable2Step and ReentrancyGuard for the clone. Factory salt and owner = msg.sender as in 3.1.
- authorize:
  - Reverts NotTaskAgent for any caller that is not the task's agent.
  - Otherwise never reverts for rule failures: it returns the outcome and emits events.
  - The check order and the reason codes and approval bitmask exactly as the 3.4 table.
  - validBefore must be greater than now and at most now + 600.
- The digest is built inside the vault exactly as 3.5, with the type hash and domain separator read from USDC. isValidSignature follows 3.5 and ignores the signature bytes.
- Approvals: dedupe identical Pending requests; consume a Granted one inside authorize as in 3.4.
- Breaker exactly as 3.6, including the same-seller rule and the vault-wide freeze.
- settle and release exactly as 3.7, using USDC.authorizationState.
- Owner functions grouped as 3.8:
  - Every tighten function reverts LoosensRule() if the new value is not stricter.
  - proposeChange / cancelChange / executeChange with DELAY = 600.
  - ADD_AGENT and UNBLOCK_SELLER go through proposeChange only.
- withdraw and withdrawAll pay only owner() and never touch reserved funds.
- Events with the exact names in 3.10. Reason codes as in 3.12. Getters as in 3.11. createTask takes a name that is emitted in TaskCreated.

Do not write tests. Do not add functions SPEC doesn't list.
Check: forge build with zero warnings.
Commit: "Add QuvaVault and factory".

## Prompt 3: contract tests, Slither and CI

Read CLAUDE.md, docs/SPEC.md (sections 3 to 5), and the contracts in contracts/src.

Write the full test suite from SPEC section 5:
- contracts/test/mocks/MockUSDC.sol:
  - ERC-20 with 6 decimals, plus EIP-3009 transferWithAuthorization (both the v,r,s and the bytes-signature overloads) and authorizationState.
  - DOMAIN_SEPARATOR and TRANSFER_WITH_AUTHORIZATION_TYPEHASH match USDC.
  - Contract signers are checked with OpenZeppelin SignatureChecker, as USDC v2.2 does.
- contracts/test/unit/: one file per area (tasks, authorize checks, approvals, breaker, settle and release, owner tighten, delayed changes, agents, withdrawals, disputes, factory). Every reason code and every escalation bit gets a test.
- contracts/test/invariant/:
  - A Handler that calls every agent, owner and anyone function with bounded random inputs and moves time.
  - One invariant_ function for each of the 12 invariants in SPEC section 4, named after them.
- contracts/test/attacks/: one test per attack listed in SPEC section 5.
- contracts/test/fork/Settlement.t.sol:
  - Runs only when BASE_SEPOLIA_RPC is set.
  - Uses the real USDC at USDC_ADDRESS. Fund the vault with deal(); if deal() fails on the USDC proxy, stop and ask me.

Then run: forge test, forge coverage --report summary, and slither on contracts/src.

If a test exposes a bug in the contracts, fix the contract. List each contract change and why in your final message. Do not weaken a test to make it pass.

Add .github/workflows/contracts.yml. On push and pull request, it installs Foundry, runs forge build, runs forge test with the fork test excluded, and runs Slither (crytic/slither-action) with a fail on high-severity findings.

Write docs/SECURITY_RESULTS.md with the real numbers only:
- tests passed;
- invariant runs and depth;
- line coverage for QuvaVault and QuvaVaultFactory;
- Slither findings by severity.

Commit: "Add contract test suite, Slither and CI".

## Prompt 4: deploy, verify, shared package

Read CLAUDE.md, docs/SPEC.md (sections 2, 3.1 and 10), and contracts/src.

1. contracts/script/Deploy.s.sol:
   - Deploys the QuvaVault implementation, then QuvaVaultFactory(usdc, implementation), with USDC_ADDRESS from .env.
   - Prints both addresses and the block number.
2. Before broadcasting, stop and ask me to confirm that the deployer has test ETH and that I approve the deploy.
3. Broadcast to base_sepolia and verify both contracts on Basescan. If verification fails, show me the exact error and stop.
4. packages/shared:
   - deployments/base-sepolia.json with chainId, usdc, factory, implementation and deployBlock.
   - A "gen" script that copies the QuvaVault, QuvaVaultFactory and IUSDC ABIs from contracts/out into src/abis/*.ts as const exports.
   - src/reasons.ts: export the plain-English text below, keyed by code:
     - 1 FROZEN: "Payments are paused for this task or wallet."
     - 2 TASK_INACTIVE: "This task has ended or doesn't exist."
     - 3 PAYEE_NOT_ALLOWED: "This seller isn't on this task's list."
     - 4 PRICE_ABOVE_QUOTE: "The price is above what you expect for this seller."
     - 5 OVER_BUDGET: "Not enough budget left for this task."
     - 6 OVER_DAILY_CAP: "This would go over today's limit."
     - Escalation bits: 1 "Above the approval amount", 2 "First payment to this seller", 4 "Too many payments in a minute".
   - src/types.ts: TS types for the outcome, approval and payment shapes that SPEC section 3 defines.
   - src/index.ts re-exports everything.
5. Copy the factory and USDC addresses into .env.example comments only (not values), and tell me which .env values to set.

Check: pnpm --filter shared typecheck.
Commit: "Deploy contracts and add shared package".

## Prompt 5: test sellers

Read CLAUDE.md, docs/SPEC.md (section 9) and docs/SPIKE.md. apps/sellers already exists from the spike.

Turn apps/sellers into the three test sellers from SPEC section 9, using the same x402 v2 middleware and facilitator setup that worked in docs/SPIKE.md:
- ClimaAPI GET /api/clima/forecast at $0.10, payTo SELLER_CLIMA_PAYTO
- StayData GET /api/stays/full at $2.50, payTo SELLER_STAY_PAYTO
- SkyFare GET /api/fares at $0.80 and GET /api/fares/premium at $7.00, payTo SELLER_SKY_PAYTO

Each route returns small, clearly fake JSON (for example 3 hotels or 3 fares) with a "source" field naming the seller. Remove the /api/spike route.

Also add GET /api/health (free) returning { ok: true }.

Stop and ask me for the three payTo addresses if they aren't in .env.

Check: pnpm --filter sellers typecheck, then start the app and curl one paid route to confirm it returns 402 with x402 requirements. Nothing else.
Commit: "Add test x402 sellers".

## Prompt 6: Quva MCP server

Read CLAUDE.md, docs/SPEC.md (sections 3.4, 3.5 and 6), docs/SPIKE.md, and packages/shared.

Build packages/mcp, the stdio MCP server named "quva-mcp". Use the official TypeScript MCP SDK and viem. Read the installed SDK's README and types before writing code. Build the x402 payment payload the same way scripts/spike/pay.ts did, using the official x402 v2 packages where they fit.

Config comes from env: QUVA_VAULT, QUVA_TASK, QUVA_AGENT_KEY, QUVA_RPC, and optional QUVA_INDEXER_URL. Exit with a clear error if a required one is missing.

Tools: exactly the five in SPEC section 6, with fixed descriptions. Fetched content never goes into a description.

quva_fetch follows SPEC section 6 step by step:
1. Allowed origins:
   - Read TaskSellerAdded logs for this task from the vault, starting at deployBlock in packages/shared.
   - Keep only sellers whose taskSeller(taskId, seller).allowed is still true.
   - Refuse any other origin before making a network call.
2. On 402:
   - Parse the x402 v2 requirements and pick an "exact" option for Base Sepolia in USDC. payTo must be one of the allowed sellers.
   - Set validBefore = now + min(the requirement's maxTimeoutSeconds, 600).
   - originHash = keccak256(utf8 bytes of the URL's origin).
   - resourceHash = keccak256(utf8 bytes of method + " " + full URL).
3. Simulate authorize with eth_call, then always send the transaction. Wait 1 confirmation and decode the outcome from the receipt's events.
4. Responses:
   - Blocked: return the plain-English text from packages/shared plus the code name.
   - NeedsApproval: return { status: "waiting_for_owner", requestId, expiresAt, reasons } straight away.
   - Authorized: build the payment with from = vault, nonce = paymentId, validAfter = 0 and placeholder signature 0x01, retry once with the payment header, and return the seller's response marked as untrusted data, plus the paymentId.
5. Use one viem nonce manager and a per-task promise queue, so parallel tool calls don't collide.

The other tools: quva_budget and quva_status read from chain; quva_flag_dispute calls flagDispute; quva_history reads from QUVA_INDEXER_URL, or says it isn't configured.

Add a "bin" entry so the server runs with `npx quva-mcp` after build. Add packages/mcp/README.md with the Claude Desktop and Cursor config blocks using these env vars.

Do not add any tool beyond the five.
Check: pnpm --filter mcp typecheck and pnpm --filter mcp build.
Commit: "Add Quva MCP server".

## Prompt 7: indexer

Read CLAUDE.md, docs/SPEC.md (sections 3.10 and 7), and packages/shared.

Create services/indexer with Ponder. Install the current Ponder release and read its docs in node_modules for the factory pattern, schema, and API, before writing code.

- Config:
  - Chain Base Sepolia from BASE_SEPOLIA_RPC.
  - The factory from packages/shared deployments, from deployBlock.
  - Vaults discovered through VaultCreated, using Ponder's factory pattern.
- Schema:
  - The tables in SPEC section 7.
  - payment holds one row per authorize call whatever the outcome: outcome, code, reason text from packages/shared, escalation bits, amount, seller, origin, tx hash, timestamp, and status updates from PaymentSettled and PaymentReleased.
  - task_seller stores the origin string and price from TaskSellerAdded.
- Handlers: one per event in SPEC 3.10. State changes only from events.
- API: read endpoints the web app needs:
  - vaults by owner;
  - tasks with sellers for a vault;
  - ledger rows for a vault, filterable by task and outcome;
  - pending approvals;
  - pending changes;
  - open payments (for the keeper).
  - Plus live updates using what this Ponder version supports. If it supports none, add an SSE endpoint that pushes new ledger rows.

Check: pnpm --filter indexer typecheck, then start it against Base Sepolia and confirm it syncs past deployBlock without errors.
Commit: "Add Ponder indexer".

## Prompt 8: keeper

Read CLAUDE.md, docs/SPEC.md (sections 3.7, 3.8 and 8), and services/indexer's API.

Build services/keeper, a Node script that loops every 30 seconds:
- Gets open payments and due changes from the indexer API.
- For each open payment: if USDC.authorizationState(vault, paymentId) is true, call settle. Else, if now >= validBefore, call release.
- For each pending change with executeAfter <= now, call executeChange.
- Sends transactions with KEEPER_KEY, one at a time, through a viem nonce manager. Logs each action in one line.
- Skips and logs (does not crash on) a revert.

Stop and ask me for KEEPER_KEY if it isn't in .env.
Check: pnpm --filter keeper typecheck.
Commit: "Add keeper".

## Prompt 9: app foundation, wallet and onboarding

Read CLAUDE.md, docs/SPEC.md (sections 1, 3.1, 3.8 and 10), packages/shared, the indexer API in services/indexer, and design/LiveView.dc.html (sidebar, ribbon background and the ribbon() method in its script).

Create apps/web with Next.js (App Router, TypeScript), Tailwind and shadcn/ui. Read the installed versions' docs before using them.

1. Theme:
   - Fonts with next/font: JetBrains Mono (app), Inter Tight 800 and Space Grotesk 700 (landing only).
   - The colour tokens from SPEC section 10, as Tailwind theme values.
2. Shared components:
   - RibbonBackground: port the canvas ribbon from the mockups (three light-green ribbons, multiply blend, pointer push, click shockwave). Honour prefers-reduced-motion by drawing one still frame.
   - Logo, from design/quva-logo.svg.
   - AppShell, with the sidebar from the mockups: Home, Live view, Ledger, New task, Rules, Connect agent, Security.
3. Wallet:
   - wagmi plus viem on Base Sepolia, with the Base Account connector. Read wagmi's installed connectors to get the correct import.
   - If NEXT_PUBLIC_PAYMASTER_URL is set, pass it as the paymaster capability on writes; otherwise send normally.
4. Data layer:
   - Typed read and write hooks for QuvaVault and the factory, using the ABIs in packages/shared.
   - An indexer client for the API in services/indexer, including its live updates.
5. Onboarding at /app:
   - Not connected: a connect button.
   - Connected with no vault (indexer: vaults by owner): a form for the first agent address, daily cap, default approval threshold and default max payments per minute, which calls createVault.
   - Vault with zero balance: a deposit step. Batch USDC approve and deposit with wagmi's sendCalls (EIP-5792) when the wallet supports it, otherwise send them in sequence.
   - Then redirect to /app/live.
   - Amounts are entered in dollars and converted to 6-decimal units in one shared helper.

The first agent address is typed by the user in the app. Do not ask me for it, and never ask for or store an agent private key in the app.

Create placeholder pages for the other routes in SPEC section 10 (title only). Prompts 10 to 12 fill them.
Check: pnpm --filter web typecheck and pnpm --filter web build.
Commit: "Add owner app foundation and onboarding".

## Prompt 10: landing page

Read CLAUDE.md and design/Main.dc.html in full (markup, styles and every canvas method: mount, ribbon, halftone).

Build the landing page at / in apps/web as a faithful port of design/Main.dc.html:
- dark navbar with the light-teal logo;
- white hero with the ribbon canvas and the centred Inter Tight headline and mono paragraph;
- the "How it works" section with its ribbon canvas and three step cards;
- the dark halftone "quva" footer wordmark in Space Grotesk 700.

Keep the copy word for word. "Launch app" links to /app.

Reuse RibbonBackground from prompt 9 where it matches. Port the halftone footer as its own component. Both respect prefers-reduced-motion. The page must be responsive down to 375 px wide, with no horizontal scroll.

Check: pnpm --filter web build.
Commit: "Add landing page".

## Prompt 11: live view and ledger

Read CLAUDE.md, docs/SPEC.md (sections 3.4, 3.6, 3.7 and 10), design/LiveView.dc.html and design/Ledger.dc.html, and the indexer client from prompt 9.

Build /app/live and /app/ledger as ports of the mockups, wired to real data. Remove the sample data.

Status mapping (put it in one helper):
- Authorized + Settled: "Paid"
- Authorized + Open: "Pending"
- Authorized + Released: "Returned", with the text "Not settled in time; budget returned"
- NeedsApproval with a Pending approval: "Waiting"
- NeedsApproval with an expired approval: "Expired"
- Blocked: "Blocked", plus the reason text from packages/shared

/app/live:
- Stat cards for today's totals by status.
- A live decision feed from the indexer.
- Per-task budget bars (spent, reserved, remaining).
- A banner for each pending approval, linking to /approve/[requestId].
- Banners for AutoPaused, SellerAutoBlocked and VaultAutoFrozen, each with its unpause or re-allow action.
- A Freeze button calling freeze().

/app/ledger:
- The table from the mockup: time, seller, status pill, reason, amount, tx hash linking to sepolia.basescan.org.
- Filters All / Paid / Waiting / Blocked / Returned / Expired, and a task filter.
- Newest rows first.

Check: pnpm --filter web build.
Commit: "Add live view and ledger".

## Prompt 12: new task, rules, approval, connect, security

Read CLAUDE.md, docs/SPEC.md (sections 3.4, 3.8, 4, 6 and 10), packages/mcp/README.md, docs/SECURITY_RESULTS.md, and design/NewTask, Rules, Approval, Connect and Security (.dc.html).

Build these as ports of the mockups, wired to the vault and indexer:

1. /app/new-task:
   - A template button, "Trip research": budget $5, expiry 2 hours, threshold $2, 10 per minute, tolerance 10%.
   - Sellers are added by URL. A server route, /api/probe?url=, fetches the URL unpaid, parses the x402 v2 requirements, and returns payTo and price. Prefill the seller address, origin and max price from it.
   - The agent is picked from the vault's registered agents.
   - Budget, threshold and per-minute limits are validated against the global limits before calling createTask.
2. /app/rules:
   - Shows the global limits and the blocklist.
   - Lowering a limit or blocking a seller calls the tighten functions (instant).
   - Raising a limit, unblocking or adding an agent calls proposeChange and shows it as a pending change with a live countdown and a Cancel button. Show Execute when it's due.
   - Shows the breaker settings and recent auto-pauses.
   - Lists agents with Rotate (rotateAgent).
   - Withdraw and "Withdraw all and freeze".
   - The copy states that tightening is instant and loosening waits 10 minutes.
3. /approve/[requestId] (mobile-first, 390 px):
   - Reads the approval from chain, with seller origin and task name from the indexer.
   - Shows the seller, amount, task, reasons (escalation bits as text), expiry countdown, and "You sign: max $X, once, until HH:MM".
   - Approve and Reject call the vault. An expired approval shows "Expired, nothing was paid".
4. /app/connect:
   - Tabs for Claude Desktop, Cursor and Custom (Node), showing the exact config from packages/mcp/README.md for the selected task.
   - The agent key is shown only as the placeholder <your agent key>. The app never handles agent keys.
   - Includes the five tools list and the "not included, by design" list from the mockup.
5. /app/security:
   - Lists the 12 invariants from SPEC section 4.
   - Numbers come from docs/SECURITY_RESULTS.md, read at build time. If a number isn't there, show "pending". Never invent one.
   - Verified contract links from packages/shared deployments.
   - The threat table from the mockup.

Check: pnpm --filter web build.
Commit: "Add task, rules, approval, connect and security pages".

## Prompt 13: end-to-end check and README

Read CLAUDE.md and docs/SPEC.md. Everything from prompts 0 to 12 exists.

Goal: prove the whole system works on Base Sepolia, fix what breaks, and document how to run it. This is a correctness check, not a demo.

1. Tell me the exact commands to start sellers, indexer, keeper and web. Then stop and wait while I:
   - create a vault in the app, register my agent address, and deposit test USDC;
   - create a task "E2E" with ClimaAPI, StayData and SkyFare (max prices $0.10 / $2.50 / $0.80, threshold $2);
   - put QUVA_VAULT, QUVA_TASK, QUVA_AGENT_KEY and QUVA_RPC in .env.
2. Write scripts/e2e/run.ts. It uses the MCP SDK client to start packages/mcp over stdio and call its tools in order, asserting each result:
   a. quva_fetch on ClimaAPI forecast returns waiting_for_owner with bit 2 (first payment to this seller). Stop and ask me to approve it on /approve/[requestId]. Call again: it returns seller data, and the keeper later settles it. A second ClimaAPI call returns data straight away, with no approval.
   b. quva_fetch on StayData returns waiting_for_owner with bits 1 and 2. Then stop and ask me to approve on /approve/[requestId]. Call again: it returns data.
   c. quva_fetch on SkyFare premium is blocked with PRICE_ABOVE_QUOTE. Two more calls to it trip the breaker: SkyFare is auto-blocked for the task, and the task stays active.
   d. quva_fetch on a URL whose origin isn't on the task list is refused with no transaction.
   e. quva_budget totals match the indexer ledger.
3. Check that every step appears in /app/ledger with the right status and reason.
4. Fix any bug you find at its root. List each fix in your final message. Do not change tests to hide a bug. If a contract fix is needed, stop and tell me first: it means a redeploy.
5. Rewrite README.md with: what Quva is, the architecture (one paragraph per package), setup (.env keys and where they come from), and how to run each service and connect an agent. Keep it short.

Commit: "Add end-to-end script and README".

## Prompt 14: pay on delivery (auth-capture)

Run this only once prompt 13 passes. It needs a contract change and a redeploy.

Read CLAUDE.md, docs/SPEC.md (section 11 and section 3), and docs/SPIKE.md.

Step 1, research only:
- Vendor base/commerce-payments with forge install.
- Read AuthCaptureEscrow, its ERC-3009 token collector, the PaymentInfo struct and its hash function.
- Read the x402 v2 auth-capture scheme in the installed x402 packages.
- Write docs/AUTH_CAPTURE.md covering:
  - the deployed AuthCaptureEscrow and collector addresses on Base Sepolia, and where you found them;
  - how the nonce is derived;
  - which role can capture, void and refund;
  - what a buyer-side contract must sign.
- Then stop and show me. If the real design conflicts with SPEC section 11, say exactly where.

Step 2, only after I say go:
- Add the auth-capture path to authorize as SPEC section 11, plus reclaim, plus the seller's capture address registry.
- The vault must rebuild PaymentInfo itself and approve only ReceiveWithAuthorization to the official collector.
- Extend invariants 11 and 12 and add attack tests for a redirected receiver and a wrong operator.
- Update the MCP to pick auth-capture when a seller offers it, the indexer for the new events, the ledger statuses ("In escrow", "Returned"), and one test seller route that uses auth-capture.
- Run forge test, then redeploy and verify after asking me.

Commit: "Add pay on delivery with auth-capture".
