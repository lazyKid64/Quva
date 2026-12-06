import { paid } from "../../../../lib/paid";

// Test data only.
export const GET = paid("$2.50", "SELLER_STAY_PAYTO", "StayData full hotel list", () => ({
  source: "StayData",
  city: "Lisbon",
  hotels: [
    { name: "Test Hotel Alfa", nightlyUsd: 120, rating: 4.4 },
    { name: "Test Hotel Bravo", nightlyUsd: 95, rating: 4.1 },
    { name: "Test Hotel Charlie", nightlyUsd: 180, rating: 4.7 },
  ],
}));
