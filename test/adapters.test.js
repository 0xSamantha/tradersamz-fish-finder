import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { openMeteoAdapter } from '../server/lib/adapters/openMeteo.js';
import { usgsAdapter } from '../server/lib/adapters/usgs.js';
import { noaaTidesAdapter } from '../server/lib/adapters/noaaTides.js';
import { inaturalistAdapter } from '../server/lib/adapters/inaturalist.js';
import { sourceRegistry, waterBodies } from '../server/lib/registry.js';
import { LAKES, getSpecies } from '../server/lib/research.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

test('source registry records terms, method, refresh interval and status fields', () => {
  const registry = sourceRegistry(LAKES);
  for (const source of registry) {
    assert.ok(source.name && source.url && source.method && source.termsStatus);
    assert.ok(source.refreshInterval);
    assert.equal(typeof source.enabled, 'boolean');
    assert.ok('lastSuccess' in source && 'lastError' in source);
  }
  const reddit = registry.find((source) => source.id === 'reddit');
  assert.equal(reddit.enabled, false);
  const fishbrain = registry.find((source) => source.id === 'fishbrain');
  assert.equal(fishbrain.enabled, false);
  assert.equal(fishbrain.method, 'manual');
  assert.ok(registry.some((source) => source.id === 'operator_murray'));
});

test('water bodies derive from the eight existing lakes with gauge/tide/clarity fields', () => {
  const bodies = waterBodies(LAKES);
  assert.equal(bodies.length, 8);
  for (const body of bodies) {
    assert.equal(body.type, 'lake');
    assert.ok(body.name && body.aliases.length >= 1);
    assert.ok(body.coordinates);
    assert.ok(Array.isArray(body.gaugeIds));
    assert.ok('tideStation' in body);
    assert.ok('clarityDefault' in body);
  }
});

test('Open-Meteo fixture normalizes hourly measurements with attribution', () => {
  const lake = LAKES.find((entry) => entry.id === 'murray');
  assert.equal(openMeteoAdapter.supports(lake), true);
  const url = openMeteoAdapter.buildUrl(lake);
  assert.match(url, /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/);
  assert.match(url, /temperature_unit=fahrenheit/);
  const parsed = openMeteoAdapter.parse(fixture('open-meteo.json'), lake);
  assert.equal(parsed.conditions.length, 5);
  const first = parsed.conditions[0];
  assert.equal(first.waterBodyId, 'murray');
  assert.equal(first.source, 'open_meteo');
  assert.equal(first.kind, 'forecast');
  assert.equal(first.measurements.airTempF, 51.2);
  assert.equal(first.measurements.cloudPct, 10);
  assert.equal(openMeteoAdapter.attribution, 'Weather data by Open-Meteo.com');
});

test('USGS adapter skips waters without a gauge and uses the OGC API', () => {
  const lake = LAKES.find((entry) => entry.id === 'murray');
  assert.equal(usgsAdapter.supports(lake), false, 'no gauge id is configured for Murray');
  const withGauge = { ...lake, gaugeIds: ['11111111'] };
  assert.equal(usgsAdapter.supports(withGauge), true);
  const url = usgsAdapter.buildUrl(withGauge);
  assert.match(url, /^https:\/\/api\.waterdata\.usgs\.gov\/ogcapi\//);
  assert.doesNotMatch(url, /waterservices\.usgs\.gov/);
  const parsed = usgsAdapter.parse(fixture('usgs.json'), withGauge);
  assert.equal(parsed.conditions.length, 1);
  const measurements = parsed.conditions[0].measurements;
  assert.equal(measurements.waterTempF, 61.5, '16.4 C converts to 61.5 F');
  assert.equal(measurements.gageHeightFt, 4.2);
  assert.equal(parsed.conditions[0].kind, 'observed');
});

test('NOAA tide adapter only supports coastal spots with a tide station', () => {
  const lake = LAKES.find((entry) => entry.id === 'sweetwater');
  assert.equal(noaaTidesAdapter.supports(lake), false);
  const coastal = { id: 'la-jolla', tideStation: '9410230' };
  assert.equal(noaaTidesAdapter.supports(coastal), true);
  const url = noaaTidesAdapter.buildUrl(coastal, { now: new Date('2026-12-28T00:00:00Z') });
  assert.match(url, /^https:\/\/api\.tidesandcurrents\.noaa\.gov\/api\/prod\/datagetter\?/);
  assert.match(url, /station=9410230/);
  const parsed = noaaTidesAdapter.parse(fixture('noaa.json'), coastal);
  assert.equal(parsed.conditions.length, 3);
  assert.equal(parsed.conditions[0].measurements.tideLevelFt, 4.21);
});

test('iNaturalist sightings become sourced presence reports, not catch success', () => {
  const lake = LAKES.find((entry) => entry.id === 'murray');
  const species = ['Largemouth Bass', 'Rainbow Trout'].map((name) => getSpecies(name));
  const parsed = inaturalistAdapter.parse(fixture('inaturalist.json'), lake, { species });
  assert.equal(parsed.reports.length, 2);
  const report = parsed.reports[0];
  assert.equal(report.source, 'inat');
  assert.equal(report.url, 'https://www.inaturalist.org/observations/123456');
  assert.equal(report.waterBodyId, 'murray');
  assert.equal(report.speciesId, 'largemouth-bass');
  assert.equal(report.kind, 'sighting');
  assert.equal(report.caughtDate, '2026-12-20');
  assert.equal(report.publishedDate, '2026-12-20');
  assert.equal(report.license, 'cc-by-nc');
  assert.equal(report.confidence, 'low');
  assert.match(report.summary, /presence/i);
  assert.match(report.contentHash, /^[a-f0-9]{64}$/);
});
