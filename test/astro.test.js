import test from 'node:test';
import assert from 'node:assert/strict';

import {
  toJulian,
  sunTimes,
  moonTimes,
  moonPhase,
  moonSign,
  nextPhase,
  ZODIAC_SIGNS,
} from '../server/lib/astro.js';
import { zonedToUtc, addLocalDays, formatClock } from '../server/lib/tz.js';

const TZ = 'America/Los_Angeles';
const SAN_DIEGO = { lat: 32.7157, lng: -117.1611 };
const MURRAY = { lat: 32.7861, lng: -117.0442 };
const MIN_JD = 1 / 1440;

function localDay(date) {
  return {
    start: zonedToUtc({ ...date, hour: 0, minute: 0, second: 0 }, TZ),
    end: zonedToUtc({ ...addLocalDays(date, 1), hour: 0, minute: 0, second: 0 }, TZ),
  };
}

const close = (actual, expected, tol, label) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${label}: got ${actual}, expected ${expected} +/- ${tol}`);

test('rise and set match published San Diego times on the June solstice', () => {
  const day = localDay({ year: 2024, month: 6, day: 21 });
  const sun = sunTimes(toJulian(day.start), toJulian(day.end), SAN_DIEGO.lat, SAN_DIEGO.lng);

  close(sun.sunrise, toJulian(new Date('2024-06-21T12:41:00Z')), 2 * MIN_JD, 'sunrise');
  close(sun.sunset, toJulian(new Date('2024-06-22T02:59:00Z')), 2 * MIN_JD, 'sunset');
  assert.equal(formatClock(new Date((sun.sunrise - 2440587.5) * 86400000), TZ), '5:41 AM');
  assert.equal(formatClock(new Date((sun.sunset - 2440587.5) * 86400000), TZ), '7:59 PM');
});

test('daylight shrinks a lot between June and December', () => {
  const june = localDay({ year: 2024, month: 6, day: 21 });
  const december = localDay({ year: 2024, month: 12, day: 21 });
  const juneSun = sunTimes(toJulian(june.start), toJulian(june.end), SAN_DIEGO.lat, SAN_DIEGO.lng);
  const decSun = sunTimes(toJulian(december.start), toJulian(december.end), SAN_DIEGO.lat, SAN_DIEGO.lng);
  const juneHours = (juneSun.sunset - juneSun.sunrise) * 24;
  const decHours = (decSun.sunset - decSun.sunrise) * 24;

  assert.ok(juneHours > 14 && juneHours < 14.5, `June day length ${juneHours}`);
  assert.ok(decHours > 9.8 && decHours < 10.2, `December day length ${decHours}`);
});

test('new moon during the April 2024 total eclipse', () => {
  const phase = moonPhase(toJulian(new Date('2024-04-08T18:21:00Z')));
  assert.equal(phase.name, 'New Moon');
  assert.ok(phase.illumination < 0.002, `illumination ${phase.illumination}`);
  assert.ok(phase.phaseStrength > 0.99, `strength ${phase.phaseStrength}`);
  assert.ok(phase.ageDays < 0.5, `age ${phase.ageDays}`);
});

test('full moon on 2024-04-23 23:49 UTC', () => {
  const phase = moonPhase(toJulian(new Date('2024-04-23T23:49:00Z')));
  assert.equal(phase.name, 'Full Moon');
  assert.ok(phase.illumination > 0.998, `illumination ${phase.illumination}`);
  assert.ok(phase.phaseStrength > 0.99, `strength ${phase.phaseStrength}`);
});

test('quarter moons read as quarters, gibbous moons do not', () => {
  const firstQuarter = moonPhase(toJulian(new Date('2024-04-15T19:13:00Z')));
  assert.equal(firstQuarter.name, 'First Quarter');
  assert.ok(Math.abs(firstQuarter.illumination - 0.5) < 0.03, `illumination ${firstQuarter.illumination}`);
  assert.ok(firstQuarter.phaseStrength < 0.1, `strength ${firstQuarter.phaseStrength}`);

  const gibbous = moonPhase(toJulian(new Date('2024-04-20T00:00:00Z')));
  assert.equal(gibbous.name, 'Waxing Gibbous');
  assert.ok(gibbous.illumination > 0.75 && gibbous.illumination < 0.95);
});

test('moon transit and underfoot are half a lunar day apart', () => {
  const day = localDay({ year: 2026, month: 11, day: 27 });
  const moon = moonTimes(toJulian(day.start), toJulian(day.end), MURRAY.lat, MURRAY.lng);

  assert.ok(moon.transit != null, 'transit should exist');
  assert.ok(moon.underfoot != null, 'underfoot should exist');

  const halfDayHours = Math.abs((moon.transit - moon.underfoot) * 24);
  close(halfDayHours, 12.42, 0.4, 'half lunar day');

  assert.ok(moon.transitAltitude > 20, `transit altitude ${moon.transitAltitude}`);
  assert.ok(moon.transit >= toJulian(day.start) && moon.transit < toJulian(day.end));
});

test('moonrise and moonset, when present, land inside the local day', () => {
  const day = localDay({ year: 2026, month: 11, day: 27 });
  const jdStart = toJulian(day.start);
  const jdEnd = toJulian(day.end);
  const moon = moonTimes(jdStart, jdEnd, MURRAY.lat, MURRAY.lng);

  for (const key of ['moonrise', 'moonset']) {
    const value = moon[key];
    if (value == null) continue;
    assert.ok(value >= jdStart && value < jdEnd, `${key} outside the day`);
  }
  assert.ok(moon.moonrise != null || moon.moonset != null, 'at least one lunar horizon event per day');
});

test('moonSign cycles through the zodiac and always returns a glyph', () => {
  const names = new Set();
  for (let day = 0; day < 30; day += 1) {
    const when = new Date(Date.UTC(2026, 0, 1 + day, 12));
    const sign = moonSign(toJulian(when));
    assert.ok(ZODIAC_SIGNS.some((entry) => entry.name === sign.name));
    assert.ok(sign.glyph.length > 0);
    names.add(sign.name);
  }
  assert.ok(names.size >= 8, `only ${names.size} signs in a month`);
});

test('nextPhase returns a real future phase instant for all four targets', () => {
  const now = new Date('2026-11-27T20:00:00Z');
  const jdNow = toJulian(now);

  for (const target of [0, 90, 180, 270]) {
    const jd = nextPhase(jdNow, target);
    assert.ok(jd != null, `no phase found for ${target}`);
    const when = new Date((jd - 2440587.5) * 86400000);
    assert.ok(when > now, `${target} phase is in the past`);
    assert.ok(when - now < 32 * 86400000, `${target} phase is too far out: ${when.toISOString()}`);

    const phase = moonPhase(jd);
    if (target === 0) assert.ok(phase.illumination < 0.02, 'new moon illumination');
    if (target === 180) assert.ok(phase.illumination > 0.98, 'full moon illumination');
    if (target === 90 || target === 270) {
      assert.ok(Math.abs(phase.illumination - 0.5) < 0.03, 'quarter illumination');
    }
  }
});

test('toJulian round-trips through the Unix epoch', () => {
  const date = new Date('2026-11-27T20:00:00Z');
  const jd = toJulian(date);
  close(jd, 2461372.3333, 0.001, 'julian day');
  const back = new Date((jd - 2440587.5) * 86400000);
  assert.equal(back.toISOString(), date.toISOString());
});

