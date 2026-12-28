import test from 'node:test';
import assert from 'node:assert/strict';

import { scoringData } from '../server/lib/registry.js';
import { scoreBiteForecast, scoreHour } from '../server/lib/scoring.js';
import { buildForecastV2 } from '../server/lib/forecastV2.js';
import { getLake, getSpecies } from '../server/lib/research.js';
import { forecastForLake } from '../server/lib/lakeForecast.js';

const LAKE = getLake('murray');
const BASS = getSpecies('largemouth-bass');

const weatherConditions = [
  {
    source: 'open_meteo',
    waterBodyId: 'murray',
    timestamp: '2026-12-28T06:00',
    kind: 'forecast',
    measurements: { airTempF: 49, pressureHpa: 1015.2, pressureTrendHpa: 0.3, windMph: 6, cloudPct: 55, precipProbPct: 10 },
  },
  {
    source: 'open_meteo',
    waterBodyId: 'murray',
    timestamp: '2026-12-28T12:00',
    kind: 'forecast',
    measurements: { airTempF: 61, pressureHpa: 1016.8, pressureTrendHpa: 0.4, windMph: 8, cloudPct: 45, precipProbPct: 10 },
  },
];

const reports = [
  {
    id: 'r1',
    source: 'test',
    url: 'https://example.test/report-1',
    waterBodyId: 'murray',
    speciesId: 'largemouth-bass',
    kind: 'report',
    caughtDate: '2026-12-26',
    publishedDate: '2026-12-26',
    lure: 'Jig',
    confidence: 'medium',
  },
];

test('scoring weights match the spec starting weights and total 100', () => {
  assert.deepEqual(scoringData.weights, {
    waterTemp: 25,
    timeOfDay: 20,
    recentReports: 20,
    weather: 15,
    season: 15,
    moon: 5,
  });
  const total = Object.values(scoringData.weights).reduce((sum, value) => sum + value, 0);
  assert.equal(total, 100);
});

test('scores are reproducible from identical stored inputs and model version', () => {
  const args = {
    lake: LAKE,
    species: BASS,
    date: '2026-12-28',
    days: [forecastForLake({ lat: LAKE.coordinates.lat, lng: LAKE.coordinates.lng, lake: LAKE, days: 1, startDate: '2026-12-28' }).days[0]],
    conditions: weatherConditions,
    reports,
  };
  const a = scoreBiteForecast(args);
  const b = scoreBiteForecast(args);
  assert.equal(a.inputHash, b.inputHash);
  assert.equal(a.modelVersion, 'bite-v1');
  assert.deepEqual(
    a.days[0].hours.map((row) => row.score),
    b.days[0].hours.map((row) => row.score),
  );
});

test('changing stored inputs changes the hash and score', () => {
  const day = forecastForLake({ lat: LAKE.coordinates.lat, lng: LAKE.coordinates.lng, lake: LAKE, days: 1, startDate: '2026-12-28' }).days[0];
  const base = scoreBiteForecast({ lake: LAKE, species: BASS, date: '2026-12-28', days: [day], conditions: weatherConditions, reports });
  const alteredWeather = weatherConditions.map((row) => ({
    ...row,
    measurements: { ...row.measurements, windMph: 30, pressureTrendHpa: -6, precipProbPct: 90 },
  }));
  const changed = scoreBiteForecast({ lake: LAKE, species: BASS, date: '2026-12-28', days: [day], conditions: alteredWeather, reports });
  assert.notEqual(base.inputHash, changed.inputHash);
  assert.notDeepEqual(base.days[0].hours.map((row) => row.score), changed.days[0].hours.map((row) => row.score));
});

test('missing factors are dropped and remaining weights are renormalized', () => {
  const day = forecastForLake({ lat: LAKE.coordinates.lat, lng: LAKE.coordinates.lng, lake: LAKE, days: 1, startDate: '2026-12-28' }).days[0];
  const scored = scoreBiteForecast({ lake: LAKE, species: BASS, date: '2026-12-28', days: [day], conditions: [], reports: [] });
  const hour = scored.days[0].hours[12];
  assert.deepEqual(hour.missing.sort(), ['recentReports', 'weather']);
  const present = Object.values(hour.factors).filter((factor) => factor.score != null);
  const expectedWeight = present.reduce((sum, factor) => sum + factor.weight, 0);
  const expected = Math.round((present.reduce((sum, factor) => sum + factor.weight * factor.score, 0) / expectedWeight) * 100);
  assert.equal(hour.score, expected);
  assert.ok(hour.confidence.level !== 'high', 'missing data must lower confidence');
  assert.equal(hour.factors.waterTemp.estimated, true);
  assert.match(hour.factors.waterTemp.detail, /estimated/);
});

test('measured water, weather and recent reports raise confidence and score', () => {
  const day = forecastForLake({ lat: LAKE.coordinates.lat, lng: LAKE.coordinates.lng, lake: LAKE, days: 1, startDate: '2026-12-28' }).days[0];
  const measured = [
    ...weatherConditions,
    {
      source: 'usgs_waterdata',
      waterBodyId: 'murray',
      timestamp: '2026-12-28T05:00:00Z',
      kind: 'observed',
      measurements: { waterTempF: 71, waterTempUnit: 'F' },
    },
  ];
  const rich = scoreBiteForecast({ lake: LAKE, species: BASS, date: '2026-12-28', days: [day], conditions: measured, reports }).days[0];
  const sparse = scoreBiteForecast({ lake: LAKE, species: BASS, date: '2026-12-28', days: [day], conditions: [], reports: [] }).days[0];
  assert.equal(rich.hours[6].confidence.level, 'high');
  assert.equal(rich.hours[6].factors.waterTemp.estimated, false);
  assert.equal(rich.hours[6].missing.length, 0);
  assert.notEqual(rich.dailyScore, sparse.dailyScore);
});

test('recent reports outweigh stale reports through age decay', () => {
  const day = forecastForLake({ lat: LAKE.coordinates.lat, lng: LAKE.coordinates.lng, lake: LAKE, days: 1, startDate: '2026-12-28' }).days[0];
  const fresh = scoreHour({ lake: LAKE, species: BASS, date: '2026-12-28', hour: 6, day, reports });
  const stale = scoreHour({
    lake: LAKE,
    species: BASS,
    date: '2026-12-28',
    hour: 6,
    day,
    reports: [{ ...reports[0], caughtDate: '2026-11-01', publishedDate: '2026-11-01' }],
  });
  assert.ok(fresh.factors.recentReports.score > stale.factors.recentReports.score);
  assert.match(fresh.factors.recentReports.detail, /2 days old/);
});

test('time of day peaks at low light and reasons explain the biggest contributors', () => {
  const day = {
    sun: { sunriseMin: 420, sunsetMin: 1020 },
    hourly: Array.from({ length: 24 }, () => ({ score: 50 })),
    rating: { score: 60 },
    lake: { waterF: 70 },
  };
  const dawn = scoreHour({ lake: LAKE, species: BASS, date: '2026-12-28', hour: 6, day });
  const noon = scoreHour({ lake: LAKE, species: BASS, date: '2026-12-28', hour: 12, day });
  assert.ok(dawn.factors.timeOfDay.score > noon.factors.timeOfDay.score);
  assert.ok(dawn.reasons.length >= 2 && dawn.reasons.length <= 4);
  assert.ok(dawn.reasons[0].text.length > 5);
});

test('forecast v2 exposes hourly species scores, chart, lure rules and sourced reports', () => {
  const store = {
    conditions: weatherConditions,
    reports: [
      {
        id: 'manual-1',
        source: 'manual',
        url: 'https://example.test/lake-report',
        waterBodyId: 'santee',
        speciesId: 'rainbow-trout',
        species: 'Rainbow Trout',
        kind: 'report',
        caughtDate: '2026-12-20',
        publishedDate: '2026-12-20',
        lure: 'Inline spinner',
        confidence: 'medium',
      },
    ],
  };
  const result = buildForecastV2({
    lake: getLake('santee'),
    speciesId: 'rainbow-trout',
    store,
    startDate: '2026-12-28',
    now: new Date('2026-12-28T18:00:00Z'),
  });
  assert.equal(result.model, 'bite-v1');
  assert.equal(result.days[0].hours.length, 24);
  assert.equal(result.chart.hours.length, 24);
  assert.ok(result.chart.rows.length >= 2);
  assert.ok(result.chart.rows.every((row) => row.hours.length === 24));
  assert.ok(result.chart.rows.every((row) => row.seasonal.months.length === 12));
  assert.equal(typeof result.chart.rows[0].seasonal.months[0].estimatedWaterTemp, 'boolean');
  assert.equal(result.chart.sunriseMin != null, true);
  assert.equal(result.chart.sunsetMin != null, true);
  assert.equal(result.chart.currentHour, 10, '10am Pacific on 2026-12-28');
  assert.ok(['high', 'medium', 'low'].includes(result.confidence.level));
  assert.ok(result.lure.lures.length > 0);
  assert.ok(result.lure.explanation.length > 0);
  assert.ok(result.reports.every((report) => report.source && report.url && (report.caughtDate || report.publishedDate)));
  assert.ok(result.reports.some((report) => report.url === 'https://example.test/lake-report'));
  assert.ok(result.reports.some((report) => report.kind === 'stocking'));
  assert.ok(result.regulations.agencyUrl.startsWith('https://'));
  assert.ok(result.regulations.season.spawnMonthNames.length > 0);
  assert.ok(result.regulations.rules.length > 0);
});

test('regulations surface published size/bag and bait rules with the agency link', () => {
  const result = buildForecastV2({
    lake: getLake('sweetwater'),
    speciesId: 'largemouth-bass',
    store: { conditions: [], reports: [] },
    startDate: '2026-12-28',
  });
  assert.equal(result.regulations.agency, 'Sweetwater Authority');
  assert.ok(result.regulations.agencyUrl.startsWith('https://www.sweetwater.org/'));
  assert.ok(result.regulations.sizeAndBag.some((line) => /12-inch minimum/.test(line)));
  assert.ok(result.regulations.baitRules.some((line) => /live freshwater bait/i.test(line)));
});
