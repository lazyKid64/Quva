import { paid } from "../../../lib/paid";

// Test data only.
export const GET = paid("$0.80", "SELLER_SKY_PAYTO", "SkyFare fares", () => ({
  source: "SkyFare",
  route: "LHR-LIS",
  fares: [
    { flight: "TEST101", priceUsd: 89 },
    { flight: "TEST202", priceUsd: 112 },
    { flight: "TEST303", priceUsd: 140 },
  ],
}));
