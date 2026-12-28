import test from 'node:test';
import assert from 'node:assert/strict';

import { addCatchEntry, listCatchLog, tuningReport } from '../server/lib/catchLog.js';
import { emptyStore } from '../server/lib/store.js';

test('catch log entries keep exact spots private by default', () => {
  const store = emptyStore();
  const entry = addCatchEntry(store, {
    lakeId: 'murray',
    speciesId: 'largemouth-bass',
    date: '2026-12-27',
    caught: true,
    lure: 'Jig',
    spot: 'the big rock by the dam',
    scorePredicted: 72,
  });
  assert.equal(entry.spotRedacted, true);
  assert.equal('spot' in entry, false);
  assert.equal(store.catchLog[0].spot, 'the big rock by the dam');
  assert.equal(listCatchLog(store)[0].spotRedacted, true);
});

test('blank trips are logged and count toward tuning', () => {
  const store = emptyStore();
  for (let i = 0; i < 10; i += 1) {
    addCatchEntry(store, {
      lakeId: 'murray',
      speciesId: 'largemouth-bass',
      date: '2026-12-27',
      caught: i % 2 === 0,
      scorePredicted: i % 2 === 0 ? 75 : 60,
    });
  }
  const report = tuningReport(store);
  assert.equal(report.samples, 10);
  assert.equal(report.catches, 5);
  assert.equal(report.blankTrips, 5);
  assert.equal(report.meanPredictedCaught, 75);
  assert.equal(report.meanPredictedBlank, 60);
  assert.equal(typeof report.brierScore, 'number');
  assert.equal(report.readyForTuning, false);
  assert.ok(report.notes.some((note) => note.includes('Not enough paired trips')));
});

test('invalid catch log entries are rejected', () => {
  const store = emptyStore();
  assert.throws(() => addCatchEntry(store, { lakeId: 'nope', speciesId: 'largemouth-bass', date: '2026-12-27', caught: true }), /Unknown lake/);
  assert.throws(() => addCatchEntry(store, { lakeId: 'murray', speciesId: 'shark', date: '2026-12-27', caught: true }), /Unknown species/);
  assert.throws(() => addCatchEntry(store, { lakeId: 'murray', speciesId: 'largemouth-bass', date: '12/27/2026', caught: true }), /YYYY-MM-DD/);
  assert.throws(() => addCatchEntry(store, { lakeId: 'murray', speciesId: 'largemouth-bass', date: '2026-12-27', caught: 'yes' }), /caught/);
});
