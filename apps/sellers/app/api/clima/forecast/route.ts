import { paid } from "../../../../lib/paid";

// Test data only.
export const GET = paid("$0.10", "SELLER_CLIMA_PAYTO", "ClimaAPI 3-day forecast", () => ({
  source: "ClimaAPI",
  city: "Lisbon",
  days: [
    { date: "day 1", highC: 22, lowC: 15, sky: "sunny" },
    { date: "day 2", highC: 21, lowC: 14, sky: "cloudy" },
    { date: "day 3", highC: 19, lowC: 13, sky: "rain" },
  ],
}));
