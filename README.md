<p align="center">
  <img src="docs/assets/quva-banner.svg" alt="Quva: give your agent a budget, not your wallet. Spending limits for AI agents, enforced onchain." width="100%">
</p>

<h1 align="center">Quva</h1>

<p align="center">
  <b>Spending limits for AI agents, enforced onchain.</b><br>
  Give your agent a budget, not your wallet.<br>
  Plug it into Claude Desktop, Cursor or your own agent as an <a href="#use-quva-as-an-mcp-server">MCP server</a>.
</p>

<p align="center">
  <a href="#how-a-payment-flows">How it works</a> ·
  <a href="#what-the-vault-guarantees">Guarantees</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#setup">Setup</a> ·
  <a href="#run">Run</a> ·
  <a href="#use-quva-as-an-mcp-server">Use it as an MCP server</a>
</p>

## How a payment flows

<p align="center">
  <img src="docs/assets/quva-flow.svg" alt="Every agent payment goes through QuvaVault.authorize, which runs its checks in order. The first failing check decides: the payment is paid, waits for the owner's approval, or is blocked with a reason." width="100%">
</p>

The agent never holds your USDC. It asks the vault, and the vault decides:

| | Outcome | When |
|---|---|---|
| 🟢 | **Paid** | Every check passes. The vault signs for this one payment, and the seller collects it. |
| 🟡 | **Waits for you** | The payment is above the approval amount, goes to a seller this vault has never paid, or comes too fast. You approve it from your phone, and the agent asks again. |
| 🔴 | **Blocked** | The vault is frozen or the task is paused, the task has ended, the seller is not on the list, the price is above what you expect, or it would break the budget or the daily cap. The reason is logged, and nothing is paid. |

## What the vault guarantees

These hold no matter what the agent does. They are fuzzed as invariants in `contracts/test`, and the results are in [`docs/SECURITY_RESULTS.md`](docs/SECURITY_RESULTS.md).

- A task never spends more than its budget, and a day never spends more than the daily cap.
- No payment goes to a seller that is not on the task's list or that you blocked.
- No payment is above the seller's expected price plus its tolerance.
- While the vault is frozen or a task is paused, nothing new is paid.
- Only you change the rules. Loosening a rule waits 10 minutes, so you can cancel it.
- An approval is used at most once, and never after it expires.
- USDC leaves the vault only through a payment it approved, or a withdrawal to you.

## About

The owner creates a vault and gives each job a task with a budget, an expiry, a list of sellers and an expected price per seller. The agent pays x402 sellers through the Quva MCP server, but every payment goes through `QuvaVault.authorize`, which checks the task's rules onchain. Small payments to listed sellers go through. Anything that breaks a rule is blocked, with the reason logged. Payments over the approval amount, first payments to a seller, and bursts wait for the owner to approve them from their phone. Runs on Base Sepolia with test USDC.

## Architecture

- **`contracts/`**: Foundry project. `QuvaVault` holds the owner's USDC and is an ERC-1271 signer: it only approves an EIP-3009 `transferWithAuthorization` digest that it built itself in `authorize`, after checking the budget, daily cap, seller list, price guard, approvals and rate limits. `QuvaVaultFactory` deploys one EIP-1167 clone per owner. Tests, invariants and attack tests are in `test/`; results are in `docs/SECURITY_RESULTS.md`.
- **`packages/shared/`**: the deployed addresses (`deployments/base-sepolia.json`), the ABIs generated from `contracts/out` (`pnpm --filter shared gen`), TypeScript types, and the plain-English text for block codes and approval reasons.
- **`packages/mcp/`**: `quva-mcp`, the stdio MCP server the agent uses. Five tools: `quva_fetch`, `quva_budget`, `quva_status`, `quva_flag_dispute`, `quva_history`. See `packages/mcp/README.md`.
- **`apps/sellers/`**: three test x402 v2 sellers (ClimaAPI, StayData, SkyFare) on one Next.js app, settled through the public x402 facilitator.
- **`services/indexer/`**: Ponder indexer. Finds vaults through the factory, stores every event, and serves a small read API plus a server-sent-events ledger stream for the app.
- **`services/facilitator/`**: a self-hosted x402 facilitator for pay on delivery (`auth-capture`), which the public facilitator does not offer. Its key is the escrow operator: it holds a payment in the commerce-payments escrow and captures it once the seller has delivered (see `docs/AUTH_CAPTURE.md`).
- **`services/keeper/`**: every 30 seconds, settles payments the seller has collected, releases expired ones, reclaims pay-on-delivery escrow after its capture deadline, and executes due rule changes. Anyone can make these calls; the keeper just saves you the clicks.
- **`apps/web/`**: the owner app (Next.js, Tailwind, shadcn/ui, wagmi with Base Account): onboarding, live view, ledger, new task, rules, connect agent, security, and the mobile approval page.

## Setup

Requirements: Node 22 or later, pnpm, and Foundry (for the contracts).

```sh
pnpm install
cp .env.example .env
```

Fill in `.env`:

<details>
<summary><b>Every <code>.env</code> key and where it comes from</b></summary>

| Key | Where it comes from |
|---|---|
| `BASE_SEPOLIA_RPC` | A Base Sepolia RPC URL from your provider (Alchemy, Infura, ...). |
| `USDC_ADDRESS` | Circle USDC on Base Sepolia (in the `.env.example` comment). |
| `FACILITATOR_URL` | The x402 facilitator (in the `.env.example` comment; see `docs/SPIKE.md`). |
| `DEPLOYER_PRIVATE_KEY` | Only to redeploy the contracts. Already deployed; see `packages/shared/deployments`. |
| `BASESCAN_API_KEY` | Only to verify the contracts on Basescan. |
| `SELLER_CLIMA_PAYTO`, `SELLER_STAY_PAYTO`, `SELLER_SKY_PAYTO` | Three different addresses you control, one per test seller. |
| `KEEPER_KEY` | A key with a little Base Sepolia ETH for gas. It never holds USDC. |
| `QUVA_VAULT`, `QUVA_TASK`, `QUVA_AGENT_KEY`, `QUVA_RPC` | For the MCP server and the e2e script: your vault, a task id, your agent's private key, and an RPC URL. |
| `QUVA_INDEXER_URL`, `NEXT_PUBLIC_INDEXER_URL` | The indexer, `http://localhost:42069` locally. |
| `INDEXER_RPC` | Optional. An RPC for the indexer with a larger `eth_getLogs` range. Free Alchemy allows 10 blocks per call, too few to catch up; Base's public `https://sepolia.base.org` allows 200. |
| `NEXT_PUBLIC_FACTORY_ADDRESS`, `NEXT_PUBLIC_USDC_ADDRESS` | The factory and USDC addresses (in the `.env.example` comments). |
| `NEXT_PUBLIC_PAYMASTER_URL` | Optional. A paymaster URL to sponsor the owner's transactions. |

</details>

Test ETH and USDC on Base Sepolia come from public faucets (for example Circle's USDC faucet).

## Run

Build the shared package and the MCP server once:

```sh
pnpm --filter shared build
pnpm --filter mcp build
```

Then start each service in its own terminal:

```sh
pnpm --filter sellers dev      # test sellers on http://localhost:4021
pnpm --filter indexer start    # indexer API on http://localhost:42069
pnpm --filter keeper build && pnpm --filter keeper start
pnpm --filter facilitator build && pnpm --filter facilitator start   # auth-capture facilitator on http://localhost:4022
pnpm --filter web dev          # owner app on http://localhost:3000
```

In the app: connect your Base Account (or MetaMask, for testing: a plain key instead of a passkey, and one prompt per transaction), create a vault with your agent's public address, deposit test USDC, and create a task. Add sellers by URL (for example `http://localhost:4021/api/clima/forecast`); the app reads each seller's price and address from its 402 response. `http://localhost:4021/api/clima/history` is paid on delivery: before an agent can use it, set the facilitator's address as that seller's operator under **Rules → Pay on delivery**.

## Use Quva as an MCP server

Quva ships as an MCP server, `quva-mcp`, so any agent that speaks the [Model Context Protocol](https://modelcontextprotocol.io) can pay for APIs through your vault: Claude Desktop, Cursor, or your own code. It runs over stdio on the machine that runs the agent, and every payment it makes still goes through `QuvaVault.authorize` onchain.

| Tool | What the agent can do |
|---|---|
| `quva_fetch(url, method?, headers?, body?)` | Call a paid API. On a 402, the vault checks your rules, then it pays over x402 and retries. Returns the response, a block reason, or `waiting_for_owner`. |
| `quva_budget()` | Read the task's budget, spent, reserved and remaining, and the daily cap and today's usage. |
| `quva_status(requestId?)` | Read the task's state, and whether a pending approval was approved, rejected or expired. |
| `quva_flag_dispute(paymentId, reason)` | Flag a bad response for your review. No money moves. |
| `quva_history(limit?)` | Read recent payments, so it can explain its spending. |

There are no tools to create tasks, change limits, approve its own payments, unfreeze the vault, withdraw or refund. It can pay, but it can never loosen its own limits.

### 1. Build it

```sh
pnpm install
pnpm --filter shared build
pnpm --filter mcp build
```

### 2. Get your config

Open **Connect agent** in the app, pick your agent and task, and copy the config it shows: it fills in your vault and task id. Or write it yourself from the snippets below.

| Variable | Value |
|---|---|
| `QUVA_VAULT` | Your vault address |
| `QUVA_TASK` | The task id this agent works on |
| `QUVA_AGENT_KEY` | The agent's private key: the key registered on the vault, not your owner key |
| `QUVA_RPC` | A Base Sepolia RPC URL |
| `QUVA_INDEXER_URL` | Optional. The Quva indexer, `http://localhost:42069` locally |

The agent key pays gas for `authorize`, so it needs a little Base Sepolia ETH. It never holds USDC. Keep it on the machine that runs the agent; the app never sees it.

### 3. Connect your agent

<details open>
<summary><b>Claude Desktop</b> · <code>claude_desktop_config.json</code></summary>

```json
{
  "mcpServers": {
    "quva": {
      "command": "node",
      "args": ["/absolute/path/to/Quva/packages/mcp/dist/index.js"],
      "env": {
        "QUVA_VAULT": "0x...",
        "QUVA_TASK": "1",
        "QUVA_AGENT_KEY": "<your agent key>",
        "QUVA_RPC": "<your Base Sepolia RPC URL>",
        "QUVA_INDEXER_URL": "http://localhost:42069"
      }
    }
  }
}
```

</details>

<details>
<summary><b>Cursor</b> · <code>.cursor/mcp.json</code></summary>

```json
{
  "mcpServers": {
    "quva": {
      "command": "npx",
      "args": ["quva-mcp"],
      "env": {
        "QUVA_VAULT": "0x...",
        "QUVA_TASK": "1",
        "QUVA_AGENT_KEY": "<your agent key>",
        "QUVA_RPC": "<your Base Sepolia RPC URL>",
        "QUVA_INDEXER_URL": "http://localhost:42069"
      }
    }
  }
}
```

`npx quva-mcp` works inside this repository after the build above, because the workspace links the `quva-mcp` bin.

</details>

<details>
<summary><b>Your own agent</b> · Node, with the MCP TypeScript SDK</summary>

```ts
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "my-agent", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({
    command: "node",
    args: ["/absolute/path/to/Quva/packages/mcp/dist/index.js"],
    env: {
      QUVA_VAULT: "0x...",
      QUVA_TASK: "1",
      QUVA_AGENT_KEY: "<your agent key>",
      QUVA_RPC: "<your Base Sepolia RPC URL>",
      QUVA_INDEXER_URL: "http://localhost:42069",
    },
  }),
);

const result = await client.callTool({
  name: "quva_fetch",
  arguments: { url: "https://seller.example/api/paid-route" },
});
```

</details>

### 4. Ask it to pay for something

Restart your agent and give it a job that needs a paid API from the task's sellers, for example one of the local test sellers at `http://localhost:4021/api/clima/forecast`. It calls `quva_fetch`, and you watch the payment land in the app's **Live view**. If a payment needs your approval, you approve it there or from your phone, and the agent asks again.

More detail is in [`packages/mcp/README.md`](packages/mcp/README.md).

## Quva on Celo with Altana

`QUVA_BACKEND=altana` swaps the vault for an [Altana](https://docs.altana.network) smart wallet on Celo Sepolia. The agent gets a scoped session key on that wallet. The tools it calls stay the same.

### Who enforces what

| Layer | Enforced by | What it holds the agent to |
|---|---|---|
| Altana session | The wallet's account contract, onchain | Only `transfer(address,uint256)` on the stablecoin; an hourly and a daily cap on it; expiry in 7 days; revocable by the owner in one transaction |
| Quva rules | quva-mcp, before anything is signed | Seller list per origin, price guard, task budget, owner approval for large or first-time payments, a rate limit, and the breaker (3 blocks in 5 minutes disable a seller or pause the task) |
| Live key check | KeyStore `isValidKey` and the account's key list, read before every payment | A revoked or expired key turns every payment into a logged `TASK_INACTIVE` block |
| Receipts | The ledger, plus attribution tags read back from chain | Every paid and blocked call of a job, with its reason, amount, seller, time and transaction |

The two layers check each other. Quva refuses a payment over the cap before it is signed. If something skipped Quva and used the session directly, the account would still refuse: the demo does this and gets `spend_limit_exceeded`. x402 payments are signatures, not wallet calls, so the account can't see them. The SDK and Quva's ledger count them against the caps instead.

### Gas and fees

The agent never holds gas. Altana's relay submits every wallet transaction and pays its gas. It charges a fee in the stablecoin, taken from the session's own caps, so the caps bound fees and payments together. The owner's wallet needs a little CELO once, for the KeyStore registration at grant time. x402 payments cost the agent nothing on chain: Celo's facilitator settles each signed EIP-3009 authorization and pays the gas, metered on the seller's API key.

### Attribution

Transfers the agent sends through `client.execute` carry the ERC-8021 tag `altana,<ALTANA_APP_CODE>`. `@celo/attribution-tags` `verifyTx` reads it back, and the receipt shows it. x402 settlements are sent by the facilitator, so they carry no tag of ours. Session grants carry none either.

### Run it

```sh
pnpm --filter shared build && pnpm --filter altana build && pnpm --filter mcp build
node scripts/altana/create-wallet.ts        # the wallet address to fund: test CELO and test USDC
node scripts/altana/grant-session.ts        # prints the cost, then grants (5 USDC a day, 2 an hour)
SELLER_NETWORK=celo-sepolia pnpm --filter sellers dev
node scripts/altana/demo.ts                 # pay, cap block, revoke, blocked, receipt
```

The web app's **Altana** page (`/app/altana`) shows the session live: valid, revoked or expired, the caps used this hour and today, and a link to the Keystore Explorer. It has a revoke button that works only when run locally, and the page turns red as soon as the key stops being valid. A revoked key never comes back, so to resume after a revoke, set a new `ALTANA_SESSION_KEY` and grant again.

## Checks

```sh
cd contracts && forge test          # unit, invariant, attack and (with BASE_SEPOLIA_RPC) fork tests
pnpm -r typecheck
node scripts/e2e/run.ts             # end-to-end on Base Sepolia; you approve two payments on your phone
```
