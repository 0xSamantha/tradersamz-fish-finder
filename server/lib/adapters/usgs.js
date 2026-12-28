export const id = 'usgs_waterdata';
export const kind = 'conditions';
export const attribution = 'U.S. Geological Survey Water Data APIs';
export const termsUrl = 'https://api.waterdata.usgs.gov/ogcapi/';

const PARAMETERS = {
  '00010': { key: 'waterTemp', unit: 'waterTempUnit' },
  '00060': { key: 'dischargeCfs', unit: null },
  '00065': { key: 'gageHeightFt', unit: null },
};

export function supports(waterBody) {
  return Boolean(waterBody?.gaugeIds?.length);
}

export function buildUrl(waterBody, { since = null, limit = 500 } = {}) {
  const gaugeId = String(waterBody.gaugeIds[0]).replace(/^USGS-/, '');
  const params = new URLSearchParams({
    f: 'json',
    monitoring_location_id: `USGS-${gaugeId}`,
    parameter_code: Object.keys(PARAMETERS).join(','),
    limit: String(limit),
  });
  if (since) params.set('datetime', `${since}/..`);
  return `https://api.waterdata.usgs.gov/ogcapi/v0/collections/continuous/items?${params}`;
}

function toFahrenheit(value, unit) {
  const text = String(unit ?? '').toLowerCase();
  if (text.includes('f')) return value;
  if (text.includes('c') || text === 'degc') return Math.round((value * 9 / 5 + 32) * 10) / 10;
  return value;
}

export function parse(payload, waterBody) {
  const features = payload?.features ?? [];
  const byTime = new Map();
  for (const feature of features) {
    const props = feature?.properties ?? feature ?? {};
    const code = String(props.parameter_code ?? props.parameterCode ?? '').padStart(5, '0');
    const target = PARAMETERS[code];
    if (!target) continue;
    const value = Number(props.value);
    if (!Number.isFinite(value)) continue;
    const time = props.time ?? props.observation_time ?? props.datetime ?? null;
    if (!time) continue;
    const bucket = byTime.get(time) ?? { measurements: {} };
    const key =
      code === '00010'
        ? target.key
        : target.key;
    if (code === '00010') {
      bucket.measurements.waterTempF = toFahrenheit(value, props.unit_of_measurement ?? props.unit);
      bucket.measurements.waterTempUnit = 'F';
    } else {
      bucket.measurements[key] = value;
    }
    byTime.set(time, bucket);
  }
  const conditions = [...byTime.entries()].map(([timestamp, entry]) => ({
    waterBodyId: waterBody.id,
    timestamp,
    kind: 'observed',
    source: id,
    attribution,
    measurements: entry.measurements,
  }));
  return { conditions, reports: [] };
}

export const usgsAdapter = {
  id,
  kind,
  name: 'USGS Water Data APIs',
  attribution,
  termsUrl,
  supports,
  buildUrl,
  parse,
};
