export const id = 'noaa_coops';
export const kind = 'conditions';
export const attribution = 'NOAA CO-OPS Tides and Currents';
export const termsUrl = 'https://tidesandcurrents.noaa.gov/api/';

export function supports(waterBody) {
  return Boolean(waterBody?.tideStation);
}

export function buildUrl(waterBody, { now = new Date() } = {}) {
  const date = now.toISOString().slice(0, 10).replace(/-/g, '');
  const params = new URLSearchParams({
    product: 'predictions',
    application: 'tradersamz-fish-finder',
    begin_date: date,
    end_date: date,
    datum: 'MLLW',
    station: String(waterBody.tideStation),
    time_zone: 'lst_ldt',
    units: 'english',
    interval: 'h',
    format: 'json',
  });
  return `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?${params}`;
}

export function parse(payload, waterBody) {
  const rows = payload?.predictions ?? [];
  const conditions = [];
  for (const row of rows) {
    const level = Number(row.v);
    if (!Number.isFinite(level) || !row.t) continue;
    conditions.push({
      waterBodyId: waterBody.id,
      timestamp: row.t,
      kind: 'forecast',
      source: id,
      attribution,
      measurements: { tideLevelFt: level },
    });
  }
  return { conditions, reports: [] };
}

export const noaaTidesAdapter = {
  id,
  kind,
  name: 'NOAA CO-OPS',
  attribution,
  termsUrl,
  supports,
  buildUrl,
  parse,
};
