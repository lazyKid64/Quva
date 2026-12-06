import { paidOnDelivery } from "../../../../lib/paid";

// Test data only. Paid on delivery: the money is captured only after this response is built.
export const GET = paidOnDelivery("$0.20", "SELLER_CLIMA_PAYTO", "ClimaAPI 3-day history (pay on delivery)", () => ({
  source: "ClimaAPI",
  city: "Lisbon",
  days: [
    { date: "day -1", highC: 20, lowC: 14, sky: "sunny" },
    { date: "day -2", highC: 18, lowC: 12, sky: "rain" },
    { date: "day -3", highC: 21, lowC: 15, sky: "cloudy" },
  ],
}));
