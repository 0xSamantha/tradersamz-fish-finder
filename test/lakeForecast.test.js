// The lake layer is what stops every lake showing the same number: the
// solunar score is a property of the sky, so the per-lake adjustment has to
// carry the difference. These tests pin that behaviour down.

import test from 'node:test';
import assert from 'node:assert/strict';

import { forecast } from '../server/lib/solunar.js';
import { LAKES, getLake } from '../server/lib/research.js';
import {
  accessFor,
  fitForSpecies,
  forecastForLake,
  lakeFactors,
  rateLakeDay,
  stockingBoost,
  thermalFit,
  weekdayOf,
} from '../server/lib/lakeForecast.js';

test('weekdayOf reads the calendar weekday in local terms', () => {
  assert.equal(weekdayOf('2026-11-27'), 'Fri');
  assert.equal(weekdayOf('2026-11-25'), 'Wed');
  assert.equal(weekdayOf('2026-11-29'), 'Sun');
  assert.equal(weekdayOf('nonsense'), null);
});

test('accessFor knows which lakes publish fixed fishing days', () => {
  const sweetwater = getLake('sweetwater');
  assert.deepEqual(sweetwater.fishingDays, ['Fri', 'Sat', 'Sun', 'Mon']);

  const friday = accessFor(sweetwater, '2026-11-27');
  assert.equal(friday.known, true);
  assert.equal(friday.open, true);
  assert.match(friday.note, /Gate open on Fri/);

  const wednesday = accessFor(sweetwater, '2026-11-25');
  assert.equal(wednesday.open, false);
  assert.match(wednesday.note, /Gate closed on Wed/);

  const jennings = accessFor(getLake('jennings'), '2026-11-25');
  assert.equal(jennings.open, false, 'Jennings runs Fri-Sun only');

  const murray = accessFor(getLake('murray'), '2026-11-25');
  assert.equal(murray.known, false);
  assert.equal(murray.open, null);
});

test('fitForSpecies is 1 inside the optimum and decays outwards', () => {
  const trout = { optimalWaterF: [48, 62], activeWaterF: [38, 68] };
  assert.equal(fitForSpecies(trout, 55), 1);
  assert.ok(fitForSpecies(trout, 65) < 1);
  assert.ok(fitForSpecies(trout, 65) > fitForSpecies(trout, 75));
  assert.ok(fitForSpecies(trout, 30) < fitForSpecies(trout, 40));
});

test('thermalFit weights the lake’s own species list', () => {
  const winterTrout = thermalFit(getLake('cuyamaca'), 45);
  const winterBass = thermalFit(getLake('dixon'), 45);
  assert.equal(winterTrout.basis, 'verified');
  assert.ok(winterTrout.fit > winterBass.fit, 'a trout lake suits cold water better than a bass pond');
  assert.ok(winterTrout.species.some((entry) => entry.name === 'Rainbow Trout'));

  // Lakes with no operator-confirmed fish still score, using the reports.
  const wohlford = thermalFit(getLake('wohlford'), 70);
  assert.equal(wohlford.basis, 'angler-reported');
  assert.ok(wohlford.fit > 0);
});

test('stockingBoost only rewards lakes with dated plants', () => {
  const plantDay = stockingBoost('santee', '2026-12-04');
  assert.equal(plantDay.points, 6);
  assert.equal(plantDay.daysAway, 0);

  const sixDaysOut = stockingBoost('santee', '2026-12-10');
  assert.equal(sixDaysOut.points, 3);

  const catfishDay = stockingBoost('santee', '2026-07-17');
  assert.equal(catfishDay.points, 6, 'published catfish plant that day');

  const farOff = stockingBoost('santee', '2026-03-02');
  assert.ok(farOff.points >= 0 && farOff.points <= 6);

  // Jennings publishes seasons but no dated plants in the dataset.
  const jennings = stockingBoost('jennings', '2026-12-04');
  assert.equal(jennings.points, 0);
  assert.equal(jennings.hasCalendar, true);
  assert.match(jennings.note, /no dated plants/);

  // Sweetwater publishes nothing at all about stocking.
  const sweetwater = stockingBoost('sweetwater', '2026-12-04');
  assert.equal(sweetwater.points, 0);
  assert.equal(sweetwater.hasCalendar, false);
  assert.match(sweetwater.note, /No stocking calendar/);
});

test('lakeFactors combines water, stocking and access', () => {
  const july = lakeFactors({ lake: getLake('sweetwater'), isoDate: '2026-07-15' });
  assert.equal(july.waterF, 77);
  assert.equal(july.points, july.thermal.points + july.stocking.points);
  assert.ok(july.thermal.points >= -16 && july.thermal.points <= 16);
  assert.equal(july.access.open, false, '15 July 2026 is a Wednesday');
  assert.equal(july.month.name, 'July');

  const cold = lakeFactors({ lake: getLake('cuyamaca'), isoDate: '2026-01-15' });
  const warm = lakeFactors({ lake: getLake('murray'), isoDate: '2026-01-15' });
  assert.ok(cold.waterF < warm.waterF, 'altitude makes Cuyamaca colder than Murray');
  assert.ok(cold.thermal.points < warm.thermal.points);
});

test('rateLakeDay keeps the astronomy score visible', () => {
  const bonus = rateLakeDay(
    { score: 70, label: 'Very Good', tone: 'very-good', reasons: ['moon overhead'] },
    {
      points: 6,
      thermal: { points: 6, detail: 'Bass are prime.' },
      stocking: { points: 0, note: '' },
      access: { known: false, open: null },
    },
  );
  assert.equal(bonus.base, 70);
  assert.equal(bonus.score, 76);
  assert.equal(bonus.label, 'Very Good');
  assert.ok(bonus.reasons.some((reason) => /bass are prime/i.test(reason)));

  const floor = rateLakeDay(
    { score: 8, label: 'Slow', tone: 'slow', reasons: [] },
    {
      points: -16,
      thermal: { points: -16, detail: 'Nothing is prime.' },
      stocking: { points: 0, note: '' },
      access: { known: true, open: false, weekday: 'Wed', note: 'Gate closed on Wed.' },
    },
  );
  assert.equal(floor.score, 5, 'the score never drops below 5');
  assert.ok(floor.reasons.some((reason) => reason.includes('Gate closed')));
});



test('forecastForLake applies the lake layer and keeps the base score', () => {
  const lake = getLake('santee');
  const options = {
    lat: lake.coordinates.lat,
    lng: lake.coordinates.lng,
    lake,
    days: 7,
    startDate: '2026-12-04',
  };
  const out = forecastForLake(options);
  const base = forecast(options);

  assert.equal(out.model, 'solunar-v1+lake-v1');
  assert.equal(out.days.length, 7);
  assert.equal(out.lakeSetup.id, 'santee');
  assert.ok(out.lakeSetup.speciesConfirmed.includes('Rainbow Trout'));

  for (const [i, day] of out.days.entries()) {
    assert.equal(day.rating.base, base.days[i].rating.score);
    assert.equal(day.rating.score, Math.min(99, Math.max(5, day.rating.base + day.lake.points)));
    assert.equal(typeof day.lake.waterF, 'number');
    assert.ok(day.lake.stocking.note.length > 0);
  }

  // The plant date must move the number, otherwise nothing differs between lakes.
  assert.notEqual(out.days[0].rating.score, base.days[0].rating.score);
  assert.equal(out.bestDay.score, Math.max(...out.days.map((day) => day.rating.score)));
});

test('a lake with gate days reports them on every day of the window', () => {
  const lake = getLake('sweetwater');
  const out = forecastForLake({
    lat: lake.coordinates.lat,
    lng: lake.coordinates.lng,
    lake,
    days: 7,
    startDate: '2026-11-23',
  });

  const open = out.days.filter((day) => day.lake.access.open);
  assert.equal(open.length, 4, 'Fri, Sat, Sun and Mon inside a Monday-start week');
  const closedWednesday = out.days.find((day) => day.lake.access.weekday === 'Wed');
  assert.match(closedWednesday.advice, /Gate closed on Wed/);
  assert.match(closedWednesday.rating.reasons.join(' '), /Gate closed/);
});

test('forecastForLake without a lake is the untouched solunar forecast', () => {
  const out = forecastForLake({ lat: 32.78, lng: -117.04, days: 3, startDate: '2026-11-27' });
  assert.equal(out.model, 'solunar-v1');
  assert.equal(out.lakeSetup, undefined);
  assert.equal(out.days[0].lake, undefined);
});

test('the eight lakes no longer share one identical score', () => {
  for (const date of ['2026-01-15', '2026-07-15', '2026-11-27']) {
    const scores = LAKES.map((lake) => {
      const out = forecastForLake({
        lat: lake.coordinates.lat,
        lng: lake.coordinates.lng,
        lake,
        days: 1,
        startDate: date,
      });
      return out.days[0].rating.score;
    });
    assert.ok(
      new Set(scores).size >= 3,
      `${date}: only ${new Set(scores).size} distinct score(s) across 8 lakes`,
    );
  }
});

test('the same lake and date always produce the same forecast', () => {
  const lake = getLake('jennings');
  const options = {
    lat: lake.coordinates.lat,
    lng: lake.coordinates.lng,
    lake,
    days: 4,
    startDate: '2026-11-27',
    now: new Date('2026-11-27T18:00:00Z'),
  };
  assert.deepEqual(forecastForLake(options), forecastForLake(options));
});
