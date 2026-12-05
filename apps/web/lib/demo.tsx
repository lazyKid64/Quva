"use client";
import { createContext, useContext } from "react";
import type { Address, Hex } from "viem";
import { blockReason, escalationReasons } from "shared";
import type { ApprovalRow, ChangeRow, LedgerRow, TaskRow, VaultRow } from "./indexer";

/**
 * Demo mode: the vault pages render with the sample data below when there is no wallet, no vault, or no indexer.
 * Reads return this data and writes are refused (see useTx), so nothing is sent anywhere.
 */
const DemoContext = createContext(false);
export const DemoProvider = DemoContext.Provider;
export const useDemo = () => useContext(DemoContext);

export const DEMO_VAULT = "0x000000000000000000000000000000000000dE30" as Address;
const AGENT = "0x00000000000000000000000000000000000A6e17" as Address;
const SELLER = {
  weather: "0x0000000000000000000000000000000000005e11" as Address,
  flights: "0x0000000000000000000000000000000000005e12" as Address,
  hotels: "0x0000000000000000000000000000000000005e13" as Address,
  unknown: "0x0000000000000000000000000000000000005e14" as Address,
};
const ORIGIN = {
  weather: "https://weather.example",
  flights: "https://flights.example",
  hotels: "https://hotels.example",
  unknown: "https://unknown.example",
};
const usd = (dollars: number) => String(Math.round(dollars * 1_000_000));
const hex = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const now = () => Math.floor(Date.now() / 1000);

export function demoVaultRow(): VaultRow {
  return {
    id: DEMO_VAULT,
    owner: "0x0000000000000000000000000000000000000Bee" as Address,
    frozen: false,
    dailyCap: usd(10),
    defaultApprovalThreshold: usd(2),
    defaultMaxPerMinute: "10",
    blockedSellers: [],
    captureOperators: {},
    agents: { "1": AGENT },
  };
}

export function demoTasks(): TaskRow[] {
  const t = now();
  return [
    {
      id: `${DEMO_VAULT}-1`, taskId: "1", name: "Trip research", agentId: "1", budget: usd(20), spent: usd(6.4),
      expiry: String(t + 5 * 3600 + 20 * 60), approvalThreshold: usd(2), maxPerMinute: "10", paused: false, autoPaused: false, closed: false,
      sellers: [
        { seller: SELLER.weather, origin: ORIGIN.weather, maxPrice: usd(0.05), tolBps: 500, allowed: true, autoBlocked: false },
        { seller: SELLER.flights, origin: ORIGIN.flights, maxPrice: usd(3), tolBps: 500, allowed: true, autoBlocked: false },
        { seller: SELLER.hotels, origin: ORIGIN.hotels, maxPrice: usd(1.5), tolBps: 500, allowed: true, autoBlocked: false },
      ],
    },
    {
      id: `${DEMO_VAULT}-2`, taskId: "2", name: "Daily weather digest", agentId: "1", budget: usd(5), spent: usd(0.05),
      expiry: String(t + 22 * 3600), approvalThreshold: usd(1), maxPerMinute: "5", paused: false, autoPaused: false, closed: false,
      sellers: [{ seller: SELLER.weather, origin: ORIGIN.weather, maxPrice: usd(0.05), tolBps: 500, allowed: true, autoBlocked: false }],
    },
  ];
}

/** Onchain task tuple (agentId, budget, spent, reserved, expiry, ...) for the budget bars. */
export function demoTaskOnchain(taskId: bigint) {
  const task = demoTasks().find((t) => t.taskId === String(taskId)) ?? demoTasks()[0];
  const reserved = task.taskId === "1" ? usd(1.5) : "0";
  return [1n, BigInt(task.budget), BigInt(task.spent), BigInt(reserved), BigInt(task.expiry), BigInt(task.approvalThreshold), BigInt(task.maxPerMinute), false, false, 0n, 0n] as const;
}

const WAITING_ID = hex(0xa1);

export function demoLedger(): LedgerRow[] {
  const t = now();
  const row = (i: number, ago: number, r: Partial<LedgerRow> & Pick<LedgerRow, "taskId" | "outcome" | "seller" | "origin" | "amount">): LedgerRow => ({
    id: `demo-${i}`, code: 0, codeName: null, reason: null, escalation: null, paymentId: null, requestId: null, status: null,
    operator: null, captureDeadline: null, returned: null, disputed: false, txHash: hex(0xd000 + i), timestamp: String(t - ago), ...r,
  });
  return [
    row(1, 40, { taskId: "1", outcome: "NeedsApproval", seller: SELLER.flights, origin: ORIGIN.flights, amount: usd(2.5), requestId: WAITING_ID, escalation: escalationReasons(1) }),
    row(2, 3 * 60, { taskId: "1", outcome: "Authorized", seller: SELLER.hotels, origin: ORIGIN.hotels, amount: usd(1.5), paymentId: hex(0xb2), status: "Open" }),
    row(3, 6 * 60, { taskId: "1", outcome: "Blocked", seller: SELLER.unknown, origin: ORIGIN.unknown, amount: usd(0.1), code: 3, codeName: "PAYEE_NOT_ALLOWED", reason: blockReason(3) ?? null }),
    row(4, 9 * 60, { taskId: "1", outcome: "Authorized", seller: SELLER.weather, origin: ORIGIN.weather, amount: usd(0.05), paymentId: hex(0xb4), status: "Settled" }),
    row(5, 14 * 60, { taskId: "1", outcome: "Blocked", seller: SELLER.flights, origin: ORIGIN.flights, amount: usd(4.2), code: 4, codeName: "PRICE_ABOVE_QUOTE", reason: blockReason(4) ?? null }),
    row(6, 25 * 60, { taskId: "1", outcome: "Authorized", seller: SELLER.flights, origin: ORIGIN.flights, amount: usd(2.95), paymentId: hex(0xb6), status: "Settled" }),
    row(7, 40 * 60, { taskId: "2", outcome: "Authorized", seller: SELLER.weather, origin: ORIGIN.weather, amount: usd(0.05), paymentId: hex(0xb7), status: "Released" }),
    row(8, 55 * 60, { taskId: "1", outcome: "Authorized", seller: SELLER.hotels, origin: ORIGIN.hotels, amount: usd(3.4), paymentId: hex(0xb8), status: "Settled" }),
    row(9, 70 * 60, { taskId: "2", outcome: "Authorized", seller: SELLER.weather, origin: ORIGIN.weather, amount: usd(0.05), paymentId: hex(0xb9), status: "Settled" }),
  ];
}

export function demoApprovals(): ApprovalRow[] {
  return [
    { id: WAITING_ID, vault: DEMO_VAULT, taskId: "1", seller: SELLER.flights, origin: ORIGIN.flights, amount: usd(2.5), reasons: escalationReasons(1), expiresAt: String(now() + 4 * 60), status: "Pending" },
  ];
}

export function demoChanges(): ChangeRow[] {
  return [{ id: `${DEMO_VAULT}-c1`, changeId: "1", key: "DAILY_CAP", value: usd(15), executeAfter: String(now() + 6 * 60), status: "Pending" }];
}

/** config(): dailyCap, defaultApprovalThreshold, defaultMaxPerMinute, breakerBlocks, breakerWindow. */
export const DEMO_CONFIG = [BigInt(usd(10)), BigInt(usd(2)), 10n, 3n, 300n] as const;
export const DEMO_BALANCE = BigInt(usd(42.5));
export const DEMO_RESERVED = BigInt(usd(1.5));
