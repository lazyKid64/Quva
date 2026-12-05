// Plain-English text for QuvaVault outcomes (SPEC 3.4 / 3.12).

export const BLOCK_CODES = {
  1: "FROZEN",
  2: "TASK_INACTIVE",
  3: "PAYEE_NOT_ALLOWED",
  4: "PRICE_ABOVE_QUOTE",
  5: "OVER_BUDGET",
  6: "OVER_DAILY_CAP",
  7: "OPERATOR_NOT_ALLOWED",
} as const;

export type BlockCode = keyof typeof BLOCK_CODES;
export type BlockCodeName = (typeof BLOCK_CODES)[BlockCode];

export const BLOCK_REASONS: Record<BlockCode, string> = {
  1: "Payments are paused for this task or wallet.",
  2: "This task has ended or doesn't exist.",
  3: "This seller isn't on this task's list.",
  4: "The price is above what you expect for this seller.",
  5: "Not enough budget left for this task.",
  6: "This would go over today's limit.",
  7: "This seller's pay-on-delivery operator isn't the one you set.",
};

export const ESCALATION_BITS = {
  1: "Above the approval amount",
  2: "First payment to this seller",
  4: "Too many payments in a minute",
} as const;

export type EscalationBit = keyof typeof ESCALATION_BITS;

/** Plain-English reasons for an escalation bitmask, lowest bit first. */
export function escalationReasons(mask: number): string[] {
  return ([1, 2, 4] as const).filter((bit) => (mask & bit) !== 0).map((bit) => ESCALATION_BITS[bit]);
}

/** Plain-English reason for a block code, or undefined for an unknown code. */
export function blockReason(code: number): string | undefined {
  return BLOCK_REASONS[code as BlockCode];
}
