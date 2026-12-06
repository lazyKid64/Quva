import { paid } from "../../../../lib/paid";

// Real data: Open-Meteo's free, keyless geocoding and forecast APIs. ?place=<name>, default Lisbon.
export const GET = paid("0.05", "SELLER_CLIMA_PAYTO", "ClimaAPI 3-day forecast", async (req) => {
  const place = req.nextUrl.searchParams.get("place")?.slice(0, 100) || "Lisbon";
  const geo = await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(place)}`);
  const hit = ((await geo.json()) as { results?: { name: string; country: string; latitude: number; longitude: number }[] })
    .results?.[0];
  if (!hit) return { source: "ClimaAPI", place, error: "Place not found" };
  const q = new URLSearchParams({
    latitude: String(hit.latitude),
    longitude: String(hit.longitude),
    daily: "temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code",
    forecast_days: "3",
    timezone: "auto",
  });
  const daily = ((await (await fetch(`https://api.open-meteo.com/v1/forecast?${q}`)).json()) as {
    daily: { time: string[]; temperature_2m_max: number[]; temperature_2m_min: number[]; precipitation_probability_max: number[]; weather_code: number[] };
  }).daily;
  return {
    source: "ClimaAPI (data: Open-Meteo)",
    place: `${hit.name}, ${hit.country}`,
    days: daily.time.map((date, i) => ({
      date,
      highC: daily.temperature_2m_max[i],
      lowC: daily.temperature_2m_min[i],
      rainChancePct: daily.precipitation_probability_max[i],
      weatherCode: daily.weather_code[i],
    })),
  };
});
