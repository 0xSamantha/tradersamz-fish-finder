// Catch research: joins the lake facts, the species reference, published
// stocking dates and the (small, fully sourced) catch log into one answer.
//
// Everything here is offline and deterministic. There is no scraping at
// request time, so the server works with no network access.

import { readFileSync } from 'node:fs';

const load = (file) => JSON.parse(readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8'));

export const lakesData = load('lakes.json');
export const speciesData = load('species.json');
export const catchesData = load('catches.json');
export const stockingData = load('stocking.json');

export const LAKES = lakesData.lakes;
export const SPECIES = speciesData.species;
export const CATCHES = catchesData.catches;
export const STOCKING_EVENTS = stockingData.events;

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

// Typical surface temperature for a low-elevation San Diego County reservoir,
// in degrees F. Modeled from regional climate normals, not measured.
const BASE_SURFACE_F = [52, 54, 58, 63, 68, 73, 77, 79, 76, 69, 60, 53];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const slug = (s) => String(s ?? '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function getLake(idOrName) {
  const key = slug(idOrName);
  return (
    LAKES.find((l) => l.id === key) ??
    LAKES.find((l) => slug(l.name) === key || slug(l.shortName) === key) ??
    null
  );
}

export function getSpecies(idOrName) {
  const key = slug(idOrName);
  return (
    SPECIES.find((s) => s.id === key) ??
    SPECIES.find((s) => slug(s.name) === key) ??
    SPECIES.find((s) => s.aliases.some((a) => slug(a) === key)) ??
    null
  );
}

/** Fish list for a lake, with unverified reports clearly separated. */
export function lakeSpecies(lake) {
  return {
    verified: lake.species.map((name) => ({ name, species: getSpecies(name) })),
    unverified: (lake.speciesUnverified ?? []).map((name) => ({ name, species: getSpecies(name) })),
    note: lake.speciesNote ?? null,
  };
}

/**
 * Surface temperature estimate for a month (1-12).
 * Colder at altitude: about 1 F per 400 ft above 500 ft.
 */
export function surfaceTempEstimate(lake, month) {
  const m = clamp(Math.round(month), 1, 12);
  const elevation = lake?.stats?.elevationFt ?? lake?.stats?.elevationFtApprox ?? 500;
  const altitudeAdj = -Math.max(0, (elevation - 500) / 400);
  return Math.round(BASE_SURFACE_F[m - 1] + altitudeAdj);
}

/** How well a species' published temperature window matches the water. */
export function speciesStatus(species, waterF) {
  const [optLo, optHi] = species.optimalWaterF;
  const [actLo, actHi] = species.activeWaterF;
  if (waterF >= optLo && waterF <= optHi) {
    return { key: 'prime', label: 'Prime window', detail: `water near ${waterF} F sits inside the ${optLo}-${optHi} F optimum` };
  }
  if (waterF > actHi) {
    return { key: 'warm', label: 'Too warm', detail: `${waterF} F is above the ${actHi} F activity ceiling - fish deep or at night` };
  }
  if (waterF < actLo) {
    return { key: 'cold', label: 'Cold', detail: `${waterF} F is below the ${actLo} F activity floor - slow down` };
  }
  const side = waterF < optLo ? 'cool side' : 'warm side';
  return { key: 'shoulder', label: 'Shoulder season', detail: `${waterF} F is on the ${side} of the optimum (${optLo}-${optHi} F)` };
}

/** Depth bands, scaled to the published max depth when there is one. */
export function depthProfile(lake) {
  const max = lake?.stats?.maxDepthFt ?? null;
  const acres = lake?.stats?.surfaceAcres ?? null;
  const capacity = lake?.stats?.capacityAcreFeet ?? null;
  // Derived, not published: volume over surface area gives an honest average
  // depth, which says more about a lake's shape than the max does.
  const meanDepthFt = acres && capacity ? Math.round(capacity / acres) : null;
  const generic = [
    { range: '0-10 ft', fromFt: null, toFt: null, label: 'Shallow', note: 'Spawn flats, tules, rock, shade lines; first light and last light.' },
    { range: '10-20 ft', fromFt: null, toFt: null, label: 'Mid', note: 'Points, outside weed edges, bait schools.' },
    { range: '20 ft+', fromFt: null, toFt: null, label: 'Deep', note: 'Drop-offs, dam face, deep brush; finesse or bait.' },
  ];
  const character = lake?.depthCharacter ?? null;
  if (!max) {
    return {
      verified: false,
      meanDepthFt,
      character,
      thermoclineFt: [15, 25],
      note: 'Maximum depth is not published for this lake, so these bands are generic. Treat the thermocline range as an estimate.',
      bands: generic,
    };
  }
  const cuts = max >= 60 ? [0, 10, 25, 45, max] : max >= 30 ? [0, 10, 20, max] : [0, 8, 16, max];
  const labels = ['Shallow', 'Mid', 'Deep', 'Basin'];
  const notes = [
    'Spawn flats, tules, rock and shade; low light only in summer.',
    'Points, weed edges and the top of the thermocline.',
    'Summer and winter holding water; slow presentations.',
    'Coldest water in the lake. Mostly a summer refuge and winter hole.',
  ];
  const bands = [];
  for (let i = 0; i < cuts.length - 1; i += 1) {
    bands.push({
      range: i === cuts.length - 2 ? `${cuts[i]}-${cuts[i + 1]} ft (max)` : `${cuts[i]}-${cuts[i + 1]} ft`,
      fromFt: cuts[i],
      toFt: cuts[i + 1],
      label: labels[i],
      note: notes[i],
    });
  }
  return {
    verified: true,
    meanDepthFt,
    character,
    thermoclineFt: [15, Math.min(25, max)],
    note: `Bands scaled to the published ${max} ft maximum depth. Summer thermocline is typically 15-25 ft in these foothill lakes.`,
    bands,
  };
}

// Stocking seasons that are actually published. Lakes outside this map are
// left blank on purpose rather than guessed.
const STOCKING_SEASONS = {
  jennings: [
    { speciesId: 'rainbow-trout', months: [11, 12, 1, 2, 3, 4], pounds: 19000, label: 'Trout, November to early April' },
    { speciesId: 'channel-catfish', months: [5, 6, 7, 8, 9, 10], pounds: 8500, label: 'Channel catfish, Memorial Day to late October' },
  ],
  cuyamaca: [
    { speciesId: 'rainbow-trout', months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], pounds: 38000, label: 'Trout, year-round' },
  ],
  santee: [
    { speciesId: 'rainbow-trout', months: [11, 12, 1, 2, 3], pounds: null, label: 'Trout, November to March' },
    { speciesId: 'channel-catfish', months: [4, 5, 6, 7, 8, 9, 10], pounds: null, label: 'Catfish, April to October' },
  ],
};

export function stockingSeasons(lakeId) {
  return STOCKING_SEASONS[lakeId] ?? [];
}

/** Stocking events for a lake, optionally narrowed to one month or a date range. */
export function stockingEvents({ lakeId = null, month = null, from = null, to = null } = {}) {
  return STOCKING_EVENTS.filter((e) => {
    if (lakeId && e.lakeId !== lakeId) return false;
    if (month) {
      const m = Number(e.date.slice(5, 7));
      if (m !== Number(month)) return false;
    }
    if (from && e.date < from) return false;
    if (to && e.date > to) return false;
    return true;
  });
}

export function catchesFor({ lakeId = null, speciesId = null, month = null } = {}) {
  return CATCHES.filter((c) => {
    if (lakeId && c.lakeId !== lakeId) return false;
    if (speciesId && c.speciesId !== speciesId) return false;
    if (month && c.date && Number(c.date.slice(5, 7)) !== Number(month)) return false;
    return true;
  });
}

/** Compact lake payload for list views. */
export function lakeSummary(lake) {
  return {
    id: lake.id,
    name: lake.name,
    shortName: lake.shortName,
    city: lake.city,
    agency: lake.agency,
    website: lake.website,
    maps: lake.maps,
    coordinates: lake.coordinates,
    stats: lake.stats,
    species: lake.species,
    speciesUnverified: lake.speciesUnverified ?? [],
    speciesNote: lake.speciesNote ?? null,
    depthCharacter: lake.depthCharacter ?? null,
    fishingDays: lake.fishingDays ?? null,
    hasStockingData: stockingSeasons(lake.id).length > 0 || stockingEvents({ lakeId: lake.id }).length > 0,
  };
}

/**
 * Is this species actually recorded at this lake? The species reference is
 * written for the county as a whole, so the research view has to say which
 * part of it is local and which part is generic.
 */
export function speciesConfirmation(lake, speciesId) {
  if (!lake || !speciesId) return 'unlisted';
  if ((lake.species ?? []).some((name) => getSpecies(name)?.id === speciesId)) return 'verified';
  if ((lake.speciesUnverified ?? []).some((name) => getSpecies(name)?.id === speciesId)) return 'unverified';
  return 'unlisted';
}

const CONFIRMATION_COPY = {
  verified: 'Confirmed at this lake by the operator, so the baits and depth advice below apply directly.',
  unverified: 'Angler-reported at this lake rather than confirmed by the operator - treat it as a maybe.',
  unlisted: 'Not recorded at this lake by the operator. This is general Southern California guidance, not a local pattern.',
};

/** ["Fri","Sat","Sun","Mon"] -> "Fri, Sat, Sun and Mon" */
export function formatDays(days) {
  const list = days ?? [];
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
}

export function listLakes() {
  return LAKES.map(lakeSummary);
}

export function listSpecies() {
  return SPECIES.map((s) => ({ id: s.id, name: s.name, aliases: s.aliases }));
}

/**
 * The catch-research answer for one lake (and optionally one species) in one
 * month. Pure function so the API and the CLI share exactly the same output.
 */
export function buildReport({ lakeId, speciesId = null, month = null } = {}) {
  const lake = getLake(lakeId);
  if (!lake) throw new Error(`Unknown lake: ${lakeId}`);

  const m = clamp(Math.round(month ?? 6), 1, 12);
  const requested = speciesId ? getSpecies(speciesId) : null;
  if (speciesId && !requested) throw new Error(`Unknown species: ${speciesId}`);

  // Loveland and Wohlford publish no operator-confirmed fish list, so fall back
  // to the angler-reported list rather than returning an empty report.
  const species = requested ?? getSpecies(lake.species[0] ?? lake.speciesUnverified?.[0]) ?? null;
  const waterF = surfaceTempEstimate(lake, m);
  const status = species ? speciesStatus(species, waterF) : null;

  const seasons = stockingSeasons(lake.id).filter(
    (s) => !species || s.speciesId === species.id,
  );
  const events = stockingEvents({ lakeId: lake.id, month: m }).filter(
    (e) => !species || e.speciesId === species.id,
  );
  const catches = catchesFor({ lakeId: lake.id, speciesId: species?.id ?? null });
  const depth = depthProfile(lake);
  const confirmation = species ? speciesConfirmation(lake, species.id) : 'unlisted';
  const confirmedNames = lakeSpecies(lake).verified.map((entry) => entry.name);

  const signals = [
    lake.stats.maxDepthFt != null,
    seasons.length > 0 || events.length > 0,
    catches.length > 0,
    species != null,
  ];
  const score = signals.filter(Boolean).length;
  const confidence = score >= 3 ? 'high' : score === 2 ? 'medium' : 'low';

  const caveats = [
    'Surface temperature is modeled from regional climate and elevation, not measured at the lake.',
    'Stocking dates come from the operator and can change without notice.',
  ];
  if (!lake.stats.maxDepthFt) caveats.push('Maximum depth is unpublished here, so depth bands are generic.');
  if (!catches.length) caveats.push('No sourced catch records for this lake and species - the pattern advice is from the species reference, not local weights.');
  if (lake.speciesUnverified?.length) caveats.push('Some species are angler-reported rather than confirmed by the operator.');
  if (confirmation === 'unlisted' && species) {
    caveats.push(`${species.name} is not listed for ${lake.shortName} by the operator - the bait and depth advice is general, not local.`);
  }

  const lakeSpecific = {
    speciesConfirmed: confirmedNames,
    speciesUnverified: lake.speciesUnverified ?? [],
    stockingStatus: seasons.length || events.length
      ? `The operator publishes stocking for this lake: ${seasons.map((s) => s.label).join('; ') || `${events.length} dated plants on file`}.`
      : 'No stocking calendar is published for this lake, so nothing here leans on plant dates.',
    depthCharacter: lake.depthCharacter ?? null,
    meanDepthFt: depth.meanDepthFt,
    gateDays: lake.fishingDays ?? null,
    gateNote: lake.fishingDays
      ? `Fishing access is limited to ${formatDays(lake.fishingDays)} - the score on other days is a water-quality read, not a plan.`
      : null,
    accessNote: lake.access?.hours ?? null,
  };

  return {
    generatedAt: lakesData.generatedAt,
    lake: lakeSummary(lake),
    species: species
      ? {
          id: species.id,
          name: species.name,
          aliases: species.aliases,
          optimalWaterF: species.optimalWaterF,
          activeWaterF: species.activeWaterF,
          spawnWaterF: species.spawnWaterF,
          spawnMonths: species.spawnMonths,
          spawnMonthNames: species.spawnMonths.map((x) => MONTHS[x - 1]),
          confirmation,
          confirmationNote: CONFIRMATION_COPY[confirmation],
        }
      : null,
    month: { number: m, name: MONTHS[m - 1] },
    water: {
      estimatedSurfaceF: waterF,
      note: 'Modeled summer-peak surface temperature for a typical year at this elevation.',
    },
    status,
    stocking: { seasons, events },
    catches,
    depth,
    speciesDepth: species?.depthBands ?? [],
    baits: species?.baits ?? [],
    notes: species?.notes ?? [],
    lakeSpecific,
    lakeTips: lake.notable,
    confidence,
    caveats,
    sources: species
      ? [
          ...lake.sources,
          { label: 'Species reference (general Southern California guidance)', url: null },
        ]
      : lake.sources,
  };
}

/** Loose full-text search over lakes, species and baits. */
export function search(query) {
  const q = slug(query);
  if (!q) return { lakes: [], species: [] };
  const lakes = LAKES.filter((l) =>
    [l.id, l.name, l.shortName, l.city, l.agency, ...(l.species ?? [])]
      .some((v) => slug(v).includes(q)),
  ).map(lakeSummary);
  const species = SPECIES.filter((s) =>
    [s.id, s.name, ...s.aliases, ...s.baits.map((b) => b.name)]
      .some((v) => slug(v).includes(q)),
  ).map((s) => ({ id: s.id, name: s.name, aliases: s.aliases }));
  return { lakes, species };
}
