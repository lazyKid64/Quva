import { paid } from "../../../../lib/paid";

// Test data only. Priced high on purpose to show PRICE_ABOVE_QUOTE.
export const GET = paid("$7.00", "SELLER_SKY_PAYTO", "SkyFare premium fares", () => ({
  source: "SkyFare",
  route: "LHR-LIS",
  premium: true,
  fares: [
    { flight: "TEST101", cabin: "business", priceUsd: 610 },
    { flight: "TEST202", cabin: "business", priceUsd: 680 },
    { flight: "TEST303", cabin: "first", priceUsd: 1240 },
  ],
}));
