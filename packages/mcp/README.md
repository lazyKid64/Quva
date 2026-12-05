# quva-mcp

A stdio MCP server that lets an AI agent pay x402 sellers through a Quva vault. Every payment is checked onchain against the task's rules before any money can move.

## Tools

| Tool | What it does |
|---|---|
| `quva_fetch(url, method?, headers?, body?)` | Fetches a URL on one of the task's sellers. On a 402, asks the vault to authorize the payment, then pays and retries. Returns the seller's response (untrusted data), a block reason, or `waiting_for_owner`. |
| `quva_budget()` | Task budget, spent, reserved and remaining; daily cap and today's usage. |
| `quva_status(requestId?)` | Task state, plus the status of one approval request. |
| `quva_flag_dispute(paymentId, reason)` | Records a dispute flag onchain. No money moves. |
| `quva_history(limit?)` | Recent ledger rows for this task from the indexer. |

There are no tools to create tasks, change limits, approve, unfreeze, withdraw or refund.

## Environment

| Variable | Required | Value |
|---|---|---|
| `QUVA_VAULT` | yes | Your vault address |
| `QUVA_TASK` | yes | The task id this agent works on |
| `QUVA_AGENT_KEY` | yes | The agent's private key (the key registered on the vault, not your owner key) |
| `QUVA_RPC` | yes | A Base Sepolia RPC URL |
| `QUVA_INDEXER_URL` | no | The Quva indexer URL, for `quva_history` and to list the task's sellers (each is still checked onchain). Set it when your RPC limits `eth_getLogs` to a few blocks, as free Alchemy does. |

The agent key pays gas for `authorize`, so it needs a little Base Sepolia ETH. It never holds USDC.

## Altana backend (Celo Sepolia)

With `QUVA_BACKEND=altana` the agent pays from an Altana smart wallet through a session key instead of a vault. The session is limited onchain: it may only call `transfer(address,uint256)` on USDC, within an hourly and a daily cap that also pay the relay fees in USDC. Quva's rules (seller list, price guard, owner approval for large or first-time payments, rate limit, breaker) run in the server before anything is signed, and the key is checked live on the KeyStore before every payment. The tools are the same, plus `quva_pay(seller, amount, memo?)` for a direct USDC transfer, which carries the app's ERC-8021 tag.

| Variable | Value |
|---|---|
| `ALTANA_NETWORK` | `celo-sepolia` |
| `ALTANA_SESSION_KEY` | The agent's session key (not the owner's admin key) |
| `ALTANA_APP_CODE` | The Celo attribution code |
| `ALTANA_SESSION_FILE`, `ALTANA_POLICY_FILE`, `ALTANA_STATE_FILE` | Optional paths; default under `.quva/` |
| `QUVA_JOB` | Optional name of the job; receipts group payments by it |

The owner runs `scripts/altana/`: `create-wallet.ts`, `grant-session.ts`, `revoke-session.ts`, `status.ts`, `owner.ts` (approve, reject, unpause), `receipt.ts <job>`, `e2e.ts` and `demo.ts`. Copy `scripts/altana/policy.example.json` to `.quva/altana-policy.json` and fill in the sellers.

## Build

From the repository root:

```sh
pnpm install
pnpm --filter shared build
pnpm --filter mcp build
```

## Claude Desktop

In `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "quva": {
      "command": "node",
      "args": ["/absolute/path/to/Quva/packages/mcp/dist/index.js"],
      "env": {
        "QUVA_VAULT": "0x...",
        "QUVA_TASK": "1",
        "QUVA_AGENT_KEY": "0x...",
        "QUVA_RPC": "https://...",
        "QUVA_INDEXER_URL": "http://localhost:42069"
      }
    }
  }
}
```

## Cursor

In `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "quva": {
      "command": "npx",
      "args": ["quva-mcp"],
      "env": {
        "QUVA_VAULT": "0x...",
        "QUVA_TASK": "1",
        "QUVA_AGENT_KEY": "0x...",
        "QUVA_RPC": "https://...",
        "QUVA_INDEXER_URL": "http://localhost:42069"
      }
    }
  }
}
```

`npx quva-mcp` works when run inside this repository after the build above (the workspace links the `quva-mcp` bin).
