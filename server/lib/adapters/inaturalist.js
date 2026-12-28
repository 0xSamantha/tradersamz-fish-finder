import { createHash } from 'node:crypto';

export const id = 'inat';
export const kind = 'reports';
export const attribution = 'iNaturalist observations (presence only, not catch success)';
export const termsUrl = 'https://www.inaturalist.org/pages/api+reference';

export function supports(waterBody) {
  return Number.isFinite(waterBody?.coordinates?.lat) && Number.isFinite(waterBody?.coordinates?.lng);
}

export function buildUrl(waterBody) {
  const { lat, lng } = waterBody.coordinates;
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
    radius: '5',
    order_by: 'observed_on',
    order: 'desc',
    per_page: '50',
    quality_grade: 'research',
  });
  return `https://api.inaturalist.org/v1/observations?${params}`;
}

function slug(value) {
  return String(value ?? '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function parse(payload, waterBody, { species = [] } = {}) {
  const results = payload?.results ?? [];
  const byName = new Map(species.map((entry) => [slug(entry.name), entry]));
  const reports = [];
  for (const observation of results) {
    const taxonName = observation?.taxon?.name ?? observation?.species_guess ?? null;
    const matched = byName.get(slug(taxonName)) ?? null;
    if (species.length && !matched) continue;
    const observed = observation?.observed_on ?? observation?.time_observed_at?.slice(0, 10) ?? null;
    const published = observation?.created_at?.slice(0, 10) ?? observed;
    const url = observation?.id ? `https://www.inaturalist.org/observations/${observation.id}` : null;
    if (!url) continue;
    const report = {
      id: `inat-${observation.id}`,
      source: id,
      url,
      waterBodyId: waterBody.id,
      speciesId: matched?.id ?? null,
      species: matched?.name ?? taxonName,
      kind: 'sighting',
      caughtDate: observed,
      publishedDate: published,
      lure: null,
      color: null,
      bait: null,
      depthFt: null,
      confidence: 'low',
      license: observation?.license_code ?? null,
      summary: `${taxonName ?? 'Species'} observed near ${waterBody.name}. Presence sighting only, not a confirmed catch.`,
      contentHash: createHash('sha256')
        .update(`${url}|${waterBody.id}|${taxonName ?? ''}|${observed ?? ''}`)
        .digest('hex'),
    };
    reports.push(report);
  }
  return { conditions: [], reports };
}

export const inaturalistAdapter = {
  id,
  kind,
  name: 'iNaturalist',
  attribution,
  termsUrl,
  supports,
  buildUrl,
  parse,
};
