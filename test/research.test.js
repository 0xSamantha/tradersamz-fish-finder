import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LAKES,
  SPECIES,
  CATCHES,
  STOCKING_EVENTS,
  buildReport,
  catchesFor,
  depthProfile,
  getLake,
  getSpecies,
  lakeSpecies,
  listLakes,
  search,
  speciesConfirmation,
  speciesStatus,
  stockingEvents,
  stockingSeasons,
  surfaceTempEstimate,
} from '../server/lib/research.js';

test('the dataset holds all eight lakes with unique ids', () => {
  assert.equal(LAKES.length, 8);
  assert.deepEqual(
    LAKES.map((lake) => lake.id),
    ['murray', 'jennings', 'cuyamaca', 'dixon', 'wohlford', 'loveland', 'santee', 'sweetwater'],
  );
  assert.equal(new Set(LAKES.map((lake) => lake.id)).size, 8);
});

test('every lake has coordinates, an agency, a website and sourced facts', () => {
  for (const lake of LAKES) {
    assert.ok(Number.isFinite(lake.coordinates.lat), `${lake.id} lat`);
    assert.ok(Number.isFinite(lake.coordinates.lng), `${lake.id} lng`);
    assert.ok(lake.coordinates.lat > 32 && lake.coordinates.lat < 34, `${lake.id} lat range`);
    assert.ok(lake.coordinates.lng < -116 && lake.coordinates.lng > -118, `${lake.id} lng range`);
    assert.ok(lake.agency.length > 3, `${lake.id} agency`);
    assert.ok(lake.website.startsWith('https://'), `${lake.id} website`);
    assert.ok(lake.sources.length >= 2, `${lake.id} needs at least two sources`);
    for (const source of lake.sources) {
      assert.ok(source.label.length > 3, `${lake.id} source label`);
      assert.ok(source.url?.startsWith('https://'), `${lake.id} source url`);
    }
    assert.ok(lake.access.hours.length > 10, `${lake.id} hours`);
    assert.ok(lake.access.license.length > 10, `${lake.id} license`);
    assert.ok(lake.notable.length >= 2, `${lake.id} notable facts`);
  }
});

test('published numbers are real numbers or explicit nulls, never NaN', () => {
  for (const lake of LAKES) {
    for (const [key, value] of Object.entries(lake.stats)) {
      assert.ok(value === null || Number.isFinite(value), `${lake.id}.${key} = ${value}`);
    }
    if (lake.stats.surfaceAcres != null) assert.ok(lake.stats.surfaceAcres > 0);
    if (lake.stats.maxDepthFt != null) assert.ok(lake.stats.maxDepthFt > 0);
  }
});

test('surface acres and max depth match the published figures', () => {
  const expected = {
    murray: { acres: 171.1, maxDepth: 95, elevation: null },
    jennings: { acres: 85, maxDepth: null, elevation: 700 },
    cuyamaca: { acres: 110, maxDepth: null, elevation: 4613 },
    dixon: { acres: 69, maxDepth: null, elevation: 1070 },
    wohlford: { acres: null, maxDepth: null, elevation: null },
    loveland: { acres: 454, maxDepth: null, elevation: null },
    santee: { acres: null, maxDepth: null, elevation: null },
    sweetwater: { acres: 936, maxDepth: 108, elevation: null },
  };
  for (const [id, want] of Object.entries(expected)) {
    const lake = getLake(id);
    assert.equal(lake.stats.surfaceAcres, want.acres, `${id} acres`);
    assert.equal(lake.stats.maxDepthFt, want.maxDepth, `${id} depth`);
    assert.equal(lake.stats.elevationFt, want.elevation, `${id} elevation`);
  }
});

test('depth bands tile the published maximum depth', () => {
  for (const lake of LAKES) {
    const profile = depthProfile(lake);
    assert.ok(profile.bands.length >= 3);
    if (lake.stats.maxDepthFt == null) {
      assert.equal(profile.verified, false);
      assert.ok(profile.note.includes('not published'));
      continue;
    }
    assert.equal(profile.verified, true);
    const last = profile.bands.at(-1);
    assert.equal(last.toFt, lake.stats.maxDepthFt, `${lake.id} bands stop at max depth`);
    assert.equal(profile.bands[0].fromFt, 0);
    for (let i = 1; i < profile.bands.length; i += 1) {
      assert.equal(profile.bands[i].fromFt, profile.bands[i - 1].toFt, `${lake.id} bands must be contiguous`);
    }
  }
});

test('species reference links every lake fish to a species entry or a clear gap', () => {
  for (const lake of LAKES) {
    const { verified, unverified } = lakeSpecies(lake);
    assert.equal(verified.length, lake.species.length);
    for (const entry of verified) {
      assert.ok(entry.species, `${lake.id}: no species record for ${entry.name}`);
    }
    for (const entry of unverified) {
      assert.ok(entry.species, `${lake.id}: no species record for unverified ${entry.name}`);
    }
  }
});

test('every species has temperature windows, depth bands and baits', () => {
  assert.ok(SPECIES.length >= 8);
  for (const species of SPECIES) {
    const [actLo, actHi] = species.activeWaterF;
    const [optLo, optHi] = species.optimalWaterF;
    assert.ok(actLo < actHi, `${species.id} active range`);
    assert.ok(optLo < optHi, `${species.id} optimal range`);
    assert.ok(optLo >= actLo && optHi <= actHi, `${species.id} optimum inside active range`);
    assert.ok(species.depthBands.length >= 2, `${species.id} depth bands`);
    assert.ok(species.baits.length >= 2, `${species.id} baits`);
    assert.ok(species.notes.length >= 1, `${species.id} notes`);
  }
});

test('species resolution accepts names and aliases', () => {
  assert.equal(getSpecies('largemouth-bass').name, 'Largemouth Bass');
  assert.equal(getSpecies('Largemouth Bass').id, 'largemouth-bass');
  assert.equal(getSpecies('trout').id, 'rainbow-trout');
  assert.equal(getSpecies('slab').id, 'black-crappie');
  assert.equal(getSpecies('not-a-fish'), null);
});

test('lake resolution accepts ids and display names', () => {
  assert.equal(getLake('murray').name, 'Lake Murray');
  assert.equal(getLake('lake murray').id, 'murray');
  assert.equal(getLake('Lake Cuyamaca').id, 'cuyamaca');
  assert.equal(getLake('nope'), null);
});

test('water temperature models altitude: Cuyamaca runs colder than Santee', () => {
  const julyCuyamaca = surfaceTempEstimate(getLake('cuyamaca'), 7);
  const julySantee = surfaceTempEstimate(getLake('santee'), 7);
  const januarySantee = surfaceTempEstimate(getLake('santee'), 1);
  assert.ok(julyCuyamaca < julySantee - 8, `${julyCuyamaca} vs ${julySantee}`);
  assert.ok(julySantee > januarySantee, 'summer warmer than winter');
  assert.ok(julySantee > 70 && julySantee < 85, `Santee July ${julySantee}`);
});

test('speciesStatus buckets are correct', () => {
  const bass = getSpecies('largemouth-bass');
  assert.equal(speciesStatus(bass, 72).key, 'prime');
  assert.equal(speciesStatus(bass, 88).key, 'warm');
  assert.equal(speciesStatus(bass, 45).key, 'cold');
  assert.equal(speciesStatus(bass, 80).key, 'shoulder');
});

test('stocking events filter by lake and month', () => {
  const december = stockingEvents({ lakeId: 'santee', month: 12 });
  assert.ok(december.length >= 3, `December Santee plants: ${december.length}`);
  for (const event of december) {
    assert.equal(event.lakeId, 'santee');
    assert.equal(Number(event.date.slice(5, 7)), 12);
  }
  assert.equal(stockingEvents({ lakeId: 'murray' }).length, 0);
  assert.ok(stockingEvents().length >= 20, 'full calendar present');
});

test('catches are fully sourced and weights are plausible', () => {
  assert.ok(CATCHES.length >= 5);
  for (const record of CATCHES) {
    assert.ok(record.source?.url?.startsWith('https://'), `${record.id} source`);
    assert.ok(record.weightLb > 0 && record.weightLb < 100, `${record.id} weight`);
    assert.ok(record.weightDisplay.includes('lb'), `${record.id} display weight`);
    assert.ok(getLake(record.lakeId), `${record.id} lake`);
    assert.ok(getSpecies(record.speciesId), `${record.id} species`);
    assert.ok(['day', 'year', 'unknown'].includes(record.datePrecision));
  }
});

test('catchesFor narrows by lake, species and month', () => {
  const dixonBass = catchesFor({ lakeId: 'dixon', speciesId: 'largemouth-bass' });
  assert.equal(dixonBass.length, 4);
  const january = catchesFor({ month: 1 });
  assert.ok(january.every((record) => !record.date || Number(record.date.slice(5, 7)) === 1));
  assert.equal(catchesFor({ lakeId: 'loveland' }).length, 0);
});



test('report assembles lake facts, species, depth and confidence', () => {
  const report = buildReport({ lakeId: 'murray', speciesId: 'largemouth-bass', month: 6 });
  assert.equal(report.lake.id, 'murray');
  assert.equal(report.species.id, 'largemouth-bass');
  assert.equal(report.month.name, 'June');
  assert.equal(report.month.number, 6);
  assert.ok(report.water.estimatedSurfaceF > 60);
  assert.equal(report.status.key, 'prime');
  assert.equal(report.depth.verified, true);
  assert.equal(report.speciesDepth.length, 3);
  assert.ok(report.baits.length >= 4);
  assert.ok(report.lakeTips.length >= 2);
  assert.ok(['high', 'medium', 'low'].includes(report.confidence));
  assert.ok(report.caveats.length >= 2);
  assert.ok(report.caveats.some((text) => text.includes('modeled')));
  assert.ok(report.sources.some((source) => source.label.includes('Species reference')));
});

test('report surfaces real catch records for Jennings catfish', () => {
  const report = buildReport({ lakeId: 'jennings', speciesId: 'blue-catfish', month: 1 });
  assert.equal(report.catches.length, 2);
  const weights = report.catches.map((record) => record.weightLb);
  assert.deepEqual(weights.sort((a, b) => a - b), [71.3, 84.4]);
  const record = report.catches.find((entry) => entry.weightLb === 84.4);
  assert.equal(record.angler, 'Chris Sprecco');
  assert.equal(record.date, '2020-01-18');
  assert.ok(record.source.url.includes('lakejennings.org'));
});

test('report includes the published Santee stocking dates for December', () => {
  const report = buildReport({ lakeId: 'santee', speciesId: 'rainbow-trout', month: 12 });
  assert.equal(report.stocking.events.length, 3);
  assert.deepEqual(
    report.stocking.events.map((event) => event.date),
    ['2026-12-04', '2026-12-18', '2026-12-30'],
  );
  assert.ok(report.stocking.seasons.some((season) => season.label.includes('November to March')));
  assert.equal(report.status.key, 'prime');
});

test('report defaults to the first species and clamps the month', () => {
  const report = buildReport({ lakeId: 'cuyamaca', month: 99 });
  assert.equal(report.species.id, 'rainbow-trout');
  assert.equal(report.month.number, 12);
});

test('a lake with no confirmed list falls back to its angler-reported fish', () => {
  // Loveland and Wohlford publish no operator-confirmed species, which used to
  // produce a report with no species, no baits and no notes at all.
  const report = buildReport({ lakeId: 'loveland', month: 6 });
  assert.ok(report.species, 'a species is still selected');
  assert.equal(report.species.confirmation, 'unverified');
  assert.match(report.species.confirmationNote, /Angler-reported/);
  assert.ok(report.baits.length > 0);
  assert.ok(report.notes.length > 0);
  assert.ok(report.speciesDepth.length > 0);
});

test('unpublished numbers stay null and are called out as caveats', () => {
  const report = buildReport({ lakeId: 'wohlford', month: 5 });
  assert.equal(report.lake.stats.surfaceAcres, null);
  assert.equal(report.depth.verified, false);
  assert.ok(report.caveats.some((text) => text.includes('depth bands are generic')));
  assert.ok(report.caveats.some((text) => text.includes('angler-reported')));
  assert.ok(report.lake.speciesUnverified.length > 0);
});

test('unknown lakes and species throw clear errors', () => {
  assert.throws(() => buildReport({ lakeId: 'lake-tahoe' }), /Unknown lake/);
  assert.throws(() => buildReport({ lakeId: 'murray', speciesId: 'megalodon' }), /Unknown species/);
});

test('search matches lakes, species and baits', () => {
  const bass = search('bass');
  assert.deepEqual(bass.species.map((entry) => entry.id).sort(), ['largemouth-bass', 'smallmouth-bass']);

  const murray = search('murray');
  assert.equal(murray.lakes.length, 1);
  assert.equal(murray.lakes[0].id, 'murray');

  const topwater = search('topwater');
  assert.ok(topwater.species.some((entry) => entry.id === 'largemouth-bass'));

  assert.deepEqual(search(''), { lakes: [], species: [] });
  assert.deepEqual(search('zzzz'), { lakes: [], species: [] });
});

test('listLakes exposes a compact, serialisable summary', () => {
  const list = listLakes();
  assert.equal(list.length, 8);
  for (const lake of list) {
    assert.ok(lake.id && lake.name && lake.shortName);
    assert.ok(lake.coordinates);
    assert.ok(lake.stats);
    assert.ok(Array.isArray(lake.species));
    assert.equal(typeof lake.hasStockingData, 'boolean');
    assert.equal(JSON.parse(JSON.stringify(lake)).id, lake.id);
  }
  assert.ok(list.find((lake) => lake.id === 'santee').hasStockingData);
  assert.equal(list.find((lake) => lake.id === 'murray').hasStockingData, false);
  for (const lake of list) {
    assert.equal(typeof lake.depthCharacter, 'string');
    assert.equal(lake.fishingDays === null || Array.isArray(lake.fishingDays), true);
  }
});

test('Sweetwater Reservoir is recorded with its own published rules', () => {
  const lake = getLake('sweetwater');
  assert.equal(lake.name, 'Sweetwater Reservoir');
  assert.equal(lake.agency, 'Sweetwater Authority');
  assert.equal(lake.coordinates.lat, 32.6969);
  assert.equal(lake.coordinates.lng, -116.9872);
  assert.equal(lake.stats.surfaceAcres, 936);
  assert.equal(lake.stats.maxDepthFt, 108);
  assert.equal(lake.stats.capacityAcreFeet, 27689);
  assert.equal(lake.stats.yearBuilt, 1888);
  // Unpublished elevation stays null; the USGS lookup is labelled approximate.
  assert.equal(lake.stats.elevationFt, null);
  assert.equal(lake.stats.elevationFtApprox, 222);

  // Friday-Monday program is the reason this lake needs a gate check.
  assert.deepEqual(lake.fishingDays, ['Fri', 'Sat', 'Sun', 'Mon']);
  assert.match(lake.access.hours, /Tuesday, Wednesday and Thursday/);
  assert.match(lake.access.license, /State Fishing License/);
  assert.match(lake.access.boats, /Shoreline fishing only/);
  assert.ok(lake.access.fees.some((fee) => fee.includes('suspended')));
  assert.ok(lake.access.rules.some((rule) => rule.includes('No live freshwater bait')));

  // No stocking calendar is published, so nothing may be invented for it.
  assert.deepEqual(stockingSeasons('sweetwater'), []);
  assert.equal(stockingEvents({ lakeId: 'sweetwater' }).length, 0);
  assert.equal(listLakes().find((entry) => entry.id === 'sweetwater').hasStockingData, false);
});

test('every lake carries a distinct depth character', () => {
  const characters = LAKES.map((lake) => lake.depthCharacter);
  assert.ok(characters.every((text) => typeof text === 'string' && text.length > 40));
  assert.equal(new Set(characters).size, LAKES.length, 'no two lakes may share a depth blurb');
});

test('mean depth is derived only when capacity and acres are both published', () => {
  assert.equal(depthProfile(getLake('loveland')).meanDepthFt, 56);
  assert.equal(depthProfile(getLake('murray')).meanDepthFt, 27);
  assert.equal(depthProfile(getLake('sweetwater')).meanDepthFt, 30);
  assert.equal(depthProfile(getLake('santee')).meanDepthFt, null);
  assert.equal(depthProfile(getLake('cuyamaca')).meanDepthFt, null);
});

test('speciesConfirmation separates local fish from reference-only advice', () => {
  assert.equal(speciesConfirmation(getLake('murray'), 'largemouth-bass'), 'verified');
  assert.equal(speciesConfirmation(getLake('cuyamaca'), 'sturgeon'), 'verified');
  assert.equal(speciesConfirmation(getLake('wohlford'), 'largemouth-bass'), 'unverified');
  assert.equal(speciesConfirmation(getLake('loveland'), 'rainbow-trout'), 'unlisted');
  assert.equal(speciesConfirmation(getLake('dixon'), 'blue-catfish'), 'unlisted');
});

test('report labels whether the species advice is local or county-wide', () => {
  const local = buildReport({ lakeId: 'sweetwater', speciesId: 'largemouth-bass', month: 5 });
  assert.equal(local.species.confirmation, 'verified');
  assert.match(local.species.confirmationNote, /Confirmed at this lake/);
  assert.ok(local.lakeSpecific.speciesConfirmed.includes('Largemouth Bass'));
  assert.deepEqual(local.lakeSpecific.gateDays, ['Fri', 'Sat', 'Sun', 'Mon']);
  assert.match(local.lakeSpecific.gateNote, /Fri, Sat, Sun and Mon/);
  assert.match(local.lakeSpecific.stockingStatus, /No stocking calendar/);
  assert.equal(local.lakeSpecific.meanDepthFt, 30);

  const generic = buildReport({ lakeId: 'loveland', speciesId: 'rainbow-trout', month: 5 });
  assert.equal(generic.species.confirmation, 'unlisted');
  assert.match(generic.species.confirmationNote, /Not recorded at this lake/);
  assert.ok(
    generic.caveats.some((text) => text.includes('is not listed for Loveland')),
    'unlisted species must be a caveat',
  );
  assert.match(generic.lakeSpecific.stockingStatus, /No stocking calendar/);
});

test('two lakes never return an identical research payload for one species', () => {
  const june = (lakeId) => buildReport({ lakeId, speciesId: 'largemouth-bass', month: 6 });
  const murray = june('murray');
  const santee = june('santee');
  const sweetwater = june('sweetwater');

  // Baits and field notes legitimately come from the shared species reference,
  // so the lake-specific block is what has to differ.
  assert.notEqual(murray.lakeSpecific.depthCharacter, santee.lakeSpecific.depthCharacter);
  assert.notEqual(santee.lakeSpecific.depthCharacter, sweetwater.lakeSpecific.depthCharacter);
  assert.ok(sweetwater.lakeSpecific.gateNote, 'Sweetwater publishes fixed fishing days');
  assert.equal(murray.lakeSpecific.gateNote, null, 'Murray has no fixed fishing days');
  assert.notEqual(murray.depth.verified, santee.depth.verified);
  assert.notEqual(murray.water.estimatedSurfaceF, june('cuyamaca').water.estimatedSurfaceF);

  const stockingLines = new Set(
    LAKES.map((lake) => buildReport({ lakeId: lake.id, month: 6 }).lakeSpecific.stockingStatus),
  );
  assert.ok(stockingLines.size >= 2, 'stocked and unstocked lakes must read differently');
});
