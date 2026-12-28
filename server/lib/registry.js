import { readFileSync } from 'node:fs';

const load = (file) => JSON.parse(readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8'));

export const sourcesData = load('sources.json');
export const scoringData = load('scoring.json');
export const lureRulesData = load('lureRules.json');

export function sourceRegistry(lakes = []) {
  const base = sourcesData.sources.map((source) => ({ ...source }));
  const operatorSources = lakes.map((lake) => ({
    id: `operator_${lake.id}`,
    name: `${lake.agency} (${lake.shortName})`,
    url: lake.website,
    method: 'page',
    termsStatus: 'review_required',
    refreshInterval: 'manual',
    enabled: false,
    waterBodyId: lake.id,
    lastSuccess: null,
    lastError: null,
  }));
  return [...base, ...operatorSources];
}

export function waterBodies(lakes = []) {
  return lakes.map((lake) => ({
    id: lake.id,
    name: lake.name,
    aliases: [lake.shortName, ...(lake.aliases ?? [])].filter(Boolean),
    type: 'lake',
    coordinates: lake.coordinates,
    agency: lake.agency,
    website: lake.website,
    gaugeIds: lake.gaugeIds ?? [],
    tideStation: lake.tideStation ?? null,
    clarityDefault: lake.clarityDefault ?? null,
  }));
}
