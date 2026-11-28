import test from 'node:test';
import assert from 'node:assert/strict';

import { forecast, dayForecast, rateDay, TUNING } from '../server/lib/solunar.js';
import { moonPhase, toJulian } from '../server/lib/astro.js';

const MURRAY = { lat: 32.7861, lng: -117.0442 };
const START = '2026-11-27';

const week = forecast({ ...MURRAY, days: 7, startDate: START });

test('seven sequential days starting on the requested date', () => {
  assert.equal(week.days.length, 7);
  assert.equal(week.days[0].date, START);
  assert.deepEqual(
    week.days.map((day) => day.date),
    ['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'],
  );
  assert.equal(week.range.days, 7);
});

test('every day carries a full set of forecast fields', () => {
  for (const day of week.days) {
    assert.ok(Number.isInteger(day.rating.score));
    assert.ok(day.rating.score >= 0 && day.rating.score <= 100);
    assert.ok(day.rating.reasons.length > 0);
    assert.equal(day.hourly.length, 24);
    assert.ok(day.hourly.every((row) => row.score >= 0 && row.score <= 100));
    assert.ok(day.moon.emoji.length > 0);
    assert.ok(day.moon.illuminationPct >= 0 && day.moon.illuminationPct <= 100);
    assert.ok(day.periods.length >= 2, 'at least the two major periods');
    assert.ok(day.bestWindows.length >= 1);
    assert.match(day.recommendation, /\w/);
    assert.equal(day.dayStartIso.length, 24);
    assert.equal(day.dayEndIso.length, 24);
  }
});

test('best day is the highest scoring day of the window', () => {
  const best = Math.max(...week.days.map((day) => day.rating.score));
  assert.equal(week.bestDay.score, best);
  assert.ok(week.days.some((day) => day.date === week.bestDay.date));
});

test('periods stay inside their local day and are ordered', () => {
  for (const day of week.days) {
    for (const period of day.periods) {
      assert.ok(period.startMin >= 0, `${period.label} starts before midnight`);
      assert.ok(period.endMin <= 1440, `${period.label} ends after midnight`);
      assert.ok(period.startMin <= period.peakMin && period.peakMin <= period.endMin);
      assert.ok(period.fishStartIso && period.fishEndIso);
    }
    const peaks = day.periods.map((period) => new Date(period.peakIso).getTime());
    const sorted = [...peaks].sort((a, b) => a - b);
    assert.deepEqual(peaks, sorted, 'periods should be chronological');
  }
});

test('major periods are only moon overhead and underfoot', () => {
  for (const day of week.days) {
    const causes = day.periods.filter((p) => p.kind === 'major').map((p) => p.cause).sort();
    assert.deepEqual(causes, ['transit', 'underfoot']);
    const minorCauses = day.periods.filter((p) => p.kind === 'minor').map((p) => p.cause);
    for (const cause of minorCauses) assert.ok(['moonrise', 'moonset'].includes(cause));
  }
});

test('fish window sits inside its period, and majors are weighted above minors', () => {
  for (const day of week.days) {
    for (const period of day.periods) {
      const fishStart = new Date(period.fishStartIso).getTime();
      const fishEnd = new Date(period.fishEndIso).getTime();
      assert.ok(fishStart >= new Date(period.startIso).getTime() - 1000);
      assert.ok(fishEnd <= new Date(period.endIso).getTime() + 1000);
      if (period.kind === 'major') assert.ok(period.strength >= 1);
    }
  }
});

test('spring-forward day is 23 hours long and still gets 24 bars', () => {
  const day = dayForecast({
    ...MURRAY,
    date: { year: 2026, month: 3, day: 8 },
    now: new Date('2026-03-08T20:00:00Z'),
  });
  const hours = (new Date(day.dayEndIso) - new Date(day.dayStartIso)) / 3600000;
  assert.equal(hours, 23);
  assert.equal(day.hourly.length, 24);
  for (const row of day.hourly) {
    assert.ok(row.label.endsWith('AM') || row.label.endsWith('PM'));
  }
});

test('ratings respond to the lunar cycle: full moon beats a quarter moon', () => {
  const full = moonPhase(toJulian(new Date('2026-12-24T01:34:00Z')));
  const quarter = moonPhase(toJulian(new Date('2026-12-17T05:48:00Z')));

  const periods = [
    { kind: 'major', inPrime: true, label: 'Moon overhead', primeLabels: ['low light at sunrise'] },
    { kind: 'minor', inPrime: false, label: 'Moonset', primeLabels: [] },
  ];
  const fullRating = rateDay({ phase: full, periods, transitInDaylight: true });
  const quarterRating = rateDay({ phase: quarter, periods, transitInDaylight: true });

  assert.ok(full.illumination > 0.99, `full illumination ${full.illumination}`);
  assert.ok(quarter.illumination > 0.4 && quarter.illumination < 0.6, `quarter illumination ${quarter.illumination}`);
  assert.ok(fullRating.score > quarterRating.score, `${fullRating.score} vs ${quarterRating.score}`);
});

test('tuning constants are exposed and coherent', () => {
  assert.ok(TUNING.majorHalfMinutes > TUNING.minorHalfMinutes);
  assert.ok(TUNING.primeHalfMinutes > 0);
  const total = Object.values(TUNING.weights).reduce((sum, value) => sum + value, 0);
  assert.equal(total, 100);
});
