import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { db } from "ponder:api";
import schema, { approval, change, identity, payment, stats, task, taskSeller, vault } from "ponder:schema";
import { and, client, desc, eq, gt, inArray, lte } from "ponder";
import { isAddress, type Hex } from "viem";

const app = new Hono();

// Live queries for @ponder/client.
app.use("/sql/*", client({ db, schema }));

const json = (value: unknown) =>
  new Response(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v)), {
    headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
  });

function addr(value: string | undefined): Hex | null {
  return value && isAddress(value) ? (value.toLowerCase() as Hex) : null;
}

app.get("/vaults", async (c) => {
  const owner = addr(c.req.query("owner"));
  if (!owner) return c.text("owner must be an address", 400);
  return json(await db.select().from(vault).where(eq(vault.owner, owner)));
});

app.get("/vaults/:vault", async (c) => {
  const v = addr(c.req.param("vault"));
  if (!v) return c.text("vault must be an address", 400);
  const [row] = await db.select().from(vault).where(eq(vault.id, v));
  return row ? json(row) : c.text("not found", 404);
});

app.get("/tasks", async (c) => {
  const v = addr(c.req.query("vault"));
  if (!v) return c.text("vault must be an address", 400);
  const tasks = await db.select().from(task).where(eq(task.vault, v)).orderBy(desc(task.taskId));
  const sellers = await db.select().from(taskSeller).where(eq(taskSeller.vault, v));
  return json(tasks.map((t) => ({ ...t, sellers: sellers.filter((s) => s.taskId === t.taskId) })));
});

app.get("/ledger", async (c) => {
  const v = addr(c.req.query("vault"));
  if (!v) return c.text("vault must be an address", 400);
  const filters = [eq(payment.vault, v)];
  const taskId = c.req.query("task");
  if (taskId && /^\d+$/.test(taskId)) filters.push(eq(payment.taskId, BigInt(taskId)));
  const outcome = c.req.query("outcome");
  if (outcome === "Authorized" || outcome === "NeedsApproval" || outcome === "Blocked") {
    filters.push(eq(payment.outcome, outcome));
  }
  const limit = Math.min(Number(c.req.query("limit") ?? 100) || 100, 500);
  return json(await db.select().from(payment).where(and(...filters)).orderBy(desc(payment.timestamp)).limit(limit));
});

app.get("/approvals/pending", async (c) => {
  const v = addr(c.req.query("vault"));
  if (!v) return c.text("vault must be an address", 400);
  const now = BigInt(Math.floor(Date.now() / 1000));
  return json(
    await db
      .select()
      .from(approval)
      .where(and(eq(approval.vault, v), eq(approval.status, "Pending"), gt(approval.expiresAt, now)))
      .orderBy(desc(approval.timestamp)),
  );
});

app.get("/approvals/:requestId", async (c) => {
  const [row] = await db.select().from(approval).where(eq(approval.id, c.req.param("requestId") as Hex));
  return row ? json(row) : c.text("not found", 404);
});

app.get("/changes/pending", async (c) => {
  const v = addr(c.req.query("vault"));
  const filters = [eq(change.status, "Pending")];
  if (v) filters.push(eq(change.vault, v));
  if (c.req.query("due") === "1") filters.push(lte(change.executeAfter, BigInt(Math.floor(Date.now() / 1000))));
  return json(await db.select().from(change).where(and(...filters)));
});

// For the keeper: every Open payment, across vaults.
app.get("/payments/open", async () =>
  json(await db.select().from(payment).where(inArray(payment.status, ["Open"]))),
);

// Live counters (SPEC 13). Tests passed come from the recorded results in the web app, not from the chain.
app.get("/counters", async () => {
  const [row] = await db.select().from(stats).where(eq(stats.id, "all"));
  return json({
    totalPaid: row?.totalPaid ?? 0n,
    attacksBlocked: (row?.attacksBlocked ?? 0) + (row?.breakerTrips ?? 0),
    blockedAttempts: row?.attacksBlocked ?? 0,
    breakerTrips: row?.breakerTrips ?? 0,
    txs: row?.txs ?? 0,
    lastTx: row?.lastTx ?? null,
  });
});

// The latest settled and blocked payments across all vaults, for the landing page's live feed (SPEC 13).
app.get("/recent", async () =>
  json(
    await db
      .select({
        id: payment.id,
        outcome: payment.outcome,
        codeName: payment.codeName,
        status: payment.status,
        origin: payment.origin,
        amount: payment.amount,
        txHash: payment.txHash,
        timestamp: payment.timestamp,
      })
      .from(payment)
      .where(inArray(payment.outcome, ["Authorized", "Blocked"]))
      .orderBy(desc(payment.timestamp))
      .limit(6),
  ),
);

// The ERC-8004 identities registered for a vault (SPEC 12).
app.get("/identity", async (c) => {
  const v = addr(c.req.query("vault"));
  if (!v) return c.text("vault must be an address", 400);
  return json(await db.select().from(identity).where(eq(identity.vault, v)).orderBy(desc(identity.id)));
});

// Server-sent events: pushes new ledger rows for one vault.
app.get("/ledger/stream", (c) => {
  const v = addr(c.req.query("vault"));
  if (!v) return c.text("vault must be an address", 400);
  c.header("access-control-allow-origin", "*");
  return streamSSE(c, async (stream) => {
    let since = BigInt(Math.floor(Date.now() / 1000));
    let seen = new Set<string>();
    while (!stream.aborted) {
      const rows = await db
        .select()
        .from(payment)
        .where(and(eq(payment.vault, v), gt(payment.timestamp, since - 1n)))
        .orderBy(payment.timestamp);
      const next = new Set<string>();
      for (const row of rows) {
        next.add(row.id);
        if (seen.has(row.id)) continue;
        await stream.writeSSE({
          event: "ledger",
          data: JSON.stringify(row, (_k, x) => (typeof x === "bigint" ? x.toString() : x)),
        });
        if (row.timestamp > since) since = row.timestamp;
      }
      seen = next;
      await stream.sleep(2000);
    }
  });
});

export default app;
