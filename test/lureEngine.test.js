import test from 'node:test';
import assert from 'node:assert/strict';

import { suggestLures, prohibitedBaits } from '../server/lib/lureEngine.js';
import { lureRulesData } from '../server/lib/registry.js';
import { getLake, getSpecies } from '../server/lib/research.js';

const murray = getLake('murray');

test('rules cover the starter species from the spec', () => {
  for (const id of ['largemouth-bass', 'rainbow-trout', 'black-crappie', 'channel-catfish', 'bluegill', 'walleye']) {
    assert.ok(lureRulesData.species[id], `${id} rules exist`);
    assert.ok(lureRulesData.species[id].lures.length > 0);
    assert.ok(lureRulesData.species[id].naturalBaits.length > 0);
  }
});

test('clear bright water suggests natural colors, smaller profile, slow and deep', () => {
  const result = suggestLures({
    lake: murray,
    species: getSpecies('largemouth-bass'),
    month: 7,
    waterF: 76,
    clarity: 'clear',
    light: 'bright',
  });
  const values = result.suggestions.map((entry) => entry.value).join(' | ');
  assert.match(values, /Natural colors/);
  assert.match(values, /Smaller profile/);
  assert.match(values, /Slower and deeper/);
  assert.ok(result.explanation.some((line) => line.includes('bright sun')));
});

test('stained, muddy and cold water conditions produce their starter advice', () => {
  const spec = getSpecies('largemouth-bass');
  const stained = suggestLures({ lake: murray, species: spec, month: 6, waterF: 74, clarity: 'stained' });
  assert.ok(stained.suggestions.some((entry) => /Chartreuse or white/.test(entry.value)));
  const muddy = suggestLures({ lake: murray, species: spec, month: 6, waterF: 74, clarity: 'muddy' });
  assert.ok(muddy.suggestions.some((entry) => /Black\/blue or bright solids/.test(entry.value)));
  assert.ok(muddy.suggestions.some((entry) => /Rattles or thumping blades/.test(entry.value)));
  const cold = suggestLures({ lake: murray, species: spec, month: 1, waterF: 50, clarity: 'unknown' });
  assert.ok(cold.suggestions.some((entry) => /Slow presentations/.test(entry.value)));
  const low = suggestLures({ lake: murray, species: spec, month: 7, waterF: 75, clarity: 'clear', light: 'low' });
  assert.ok(low.suggestions.some((entry) => /Dark silhouettes/.test(entry.value)));
});

test('recent local reports boost supported options and show why', () => {
  const result = suggestLures({
    lake: murray,
    species: getSpecies('black-crappie'),
    month: 4,
    waterF: 64,
    clarity: 'stained',
    light: 'low',
    reports: [
      { kind: 'report', waterBodyId: 'murray', lure: 'Pink crappie tube', color: 'Chartreuse', bait: null, caughtDate: '2026-12-20', url: 'https://example.test/r' },
      { kind: 'sighting', waterBodyId: 'murray', lure: 'Should not boost' },
    ],
  });
  assert.equal(result.lures[0], 'Pink crappie tube');
  assert.ok(result.reasons.some((line) => line.includes('Pink crappie tube')));
  assert.ok(result.boostedByReports.every((entry) => entry.value !== 'Should not boost'));
  assert.equal(result.reportConfidence, 'medium');
});

test('local rules filter prohibited baits and say why', () => {
  const loveland = getLake('loveland');
  assert.ok(prohibitedBaits(loveland).some((rule) => rule.match === 'live-bait'));
  const result = suggestLures({
    lake: loveland,
    species: getSpecies('bluegill'),
    month: 6,
    waterF: 74,
    clarity: 'clear',
    light: 'bright',
  });
  assert.ok(result.removed.some((item) => /worm/i.test(item)));
  assert.ok(result.naturalBaits.every((item) => !/worm|live|minnow/i.test(item)));
  assert.ok(result.prohibited.length > 0);
  assert.ok(result.explanation.some((line) => /prohibit/i.test(line)));
});

test('species without special rules still returns a usable suggestion set', () => {
  const result = suggestLures({ lake: murray, species: getSpecies('sturgeon'), month: 6, waterF: 74 });
  assert.ok(result.lures.length > 0);
  assert.ok(result.explanation.length >= 0);
});
