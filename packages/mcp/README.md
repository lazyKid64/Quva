# quva-mcp

A stdio MCP server that lets an AI agent pay x402 sellers through a Quva vault. Every payment is checked onchain against the task's rules before any money can move.

## Tools

| Tool | What it does |
|---|---|
| `quva_fetch(url, method?, headers?, body?)` | Fetches a URL on one of the task's sellers. On a 402, asks the vault to authorize the payment, then pays and retries. Returns the seller's response (untrusted data), a block reason, or `waiting_for_owner`. |
| `quva_budget()` | Task budget, spent, reserved and remaining; daily cap and today's usage. |
| `quva_status(requestId?)` | Task state, the agent's ERC-8004 identity, plus the status of one approval request. |
| `quva_flag_dispute(paymentId, reason)` | Records a dispute flag onchain. No money moves. |
| `quva_history(limit?)` | Recent ledger rows for this task from the indexer. |

There are no tools to create tasks, change limits, approve, unfreeze, withdraw or refund.

## Install

```sh
npx -y quva-mcp
```

That starts the server on stdio. You normally don't run it yourself: your MCP client starts it with the config below.

## Environment

| Variable | Required | Value |
|---|---|---|
| `QUVA_VAULT` | yes | Your vault address |
| `QUVA_TASK` | yes | The task id this agent works on |
| `QUVA_AGENT_KEY` | yes | The agent's private key (the key registered on the vault, not your owner key) |
| `QUVA_RPC` | yes | An Aevum RPC URL, such as `https://rpc-test.qday.info` (`http://127.0.0.1:8555` on the local fork) |
| `QUVA_CHAIN` | no | `aevum` (default) or `local` for the local fork |
| `QUVA_IDENTITY_REGISTRY`, `QUVA_AGENT_ID` | no | The agent's ERC-8004 identity, printed by `scripts/erc8004/register.ts`. `quva_status` reports it and checks onchain that it belongs to this agent key. |
| `QUVA_INDEXER_URL` | no | The Quva indexer URL, for `quva_history` and to list the task's sellers (each is still checked onchain). Without it, the server finds the task's sellers in the vault's logs, 1,000 blocks at a time. |

The agent key pays gas for `authorize`, so it needs a little tQDAY. It never holds tUSD8.

## Claude Desktop

In `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "quva": {
      "command": "npx",
      "args": ["-y", "quva-mcp"],
      "env": {
        "QUVA_VAULT": "0x...",
        "QUVA_TASK": "1",
        "QUVA_AGENT_KEY": "0x...",
        "QUVA_RPC": "https://rpc-test.qday.info"
      }
    }
  }
}
```

## Cursor

In `.cursor/mcp.json`, the same block:

```json
{
  "mcpServers": {
    "quva": {
      "command": "npx",
      "args": ["-y", "quva-mcp"],
      "env": {
        "QUVA_VAULT": "0x...",
        "QUVA_TASK": "1",
        "QUVA_AGENT_KEY": "0x...",
        "QUVA_RPC": "https://rpc-test.qday.info"
      }
    }
  }
}
```

## Build from source

From the repository root:

```sh
pnpm install
pnpm --filter quva-mcp build
node packages/mcp/dist/mcp/src/index.js
```

The build compiles `packages/shared` into the package's own `dist`, so the published package has no workspace dependency.
