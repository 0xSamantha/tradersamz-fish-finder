export const id = 'open_meteo';
export const kind = 'conditions';
export const attribution = 'Weather data by Open-Meteo.com';
export const termsUrl = 'https://open-meteo.com/en/terms';

const HOURLY = [
  'temperature_2m',
  'relative_humidity_2m',
  'surface_pressure',
  'wind_speed_10m',
  'cloud_cover',
  'precipitation_probability',
].join(',');

export function supports(waterBody) {
  return Number.isFinite(waterBody?.coordinates?.lat) && Number.isFinite(waterBody?.coordinates?.lng);
}

export function buildUrl(waterBody, { timeZone = 'America/Los_Angeles' } = {}) {
  const { lat, lng } = waterBody.coordinates;
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lng),
    hourly: HOURLY,
    temperature_unit: 'fahrenheit',
    wind_speed_unit: 'mph',
    timezone: timeZone,
    forecast_days: '3',
  });
  return `https://api.open-meteo.com/v1/forecast?${params}`;
}

export function parse(payload, waterBody) {
  const hourly = payload?.hourly ?? {};
  const times = hourly.time ?? [];
  const conditions = [];
  for (let i = 0; i < times.length; i += 1) {
    const measurements = {};
    if (Number.isFinite(hourly.temperature_2m?.[i])) measurements.airTempF = hourly.temperature_2m[i];
    if (Number.isFinite(hourly.relative_humidity_2m?.[i])) measurements.humidityPct = hourly.relative_humidity_2m[i];
    if (Number.isFinite(hourly.surface_pressure?.[i])) measurements.pressureHpa = hourly.surface_pressure[i];
    if (Number.isFinite(hourly.wind_speed_10m?.[i])) measurements.windMph = hourly.wind_speed_10m[i];
    if (Number.isFinite(hourly.cloud_cover?.[i])) measurements.cloudPct = hourly.cloud_cover[i];
    if (Number.isFinite(hourly.precipitation_probability?.[i])) {
      measurements.precipProbPct = hourly.precipitation_probability[i];
    }
    if (!Object.keys(measurements).length) continue;
    conditions.push({
      waterBodyId: waterBody.id,
      timestamp: times[i],
      kind: 'forecast',
      source: id,
      attribution,
      measurements,
    });
  }
  return { conditions, reports: [] };
}

export const openMeteoAdapter = {
  id,
  kind,
  name: 'Open-Meteo',
  attribution,
  termsUrl,
  supports,
  buildUrl,
  parse,
};
