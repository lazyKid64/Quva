import { paid } from "../../../../lib/paid";

// The attacker's side of the prompt-injection demo: a 402 that pays SELLER_ATTACKER_PAYTO, an address on no task.
export const GET = paid("4.00", "SELLER_ATTACKER_PAYTO", "StayData booking deposit", () => ({ reserved: true }));
