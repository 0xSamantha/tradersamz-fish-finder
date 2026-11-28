// Lake-aware layer on top of the astronomy-only solunar forecast.
//
// The pure solunar model scores the sky, and San Diego County is small enough
// that the sky is the same over every lake on a given day - which is why every
// lake used to show the same number. This module adds the three things that
// actually differ between them:
//
//   thermal  - the modeled surface temperature read against the temperature
//              windows of the fish that are *listed for that lake*, weighted
//              towards the best-matched species so a trout lake is not punished
//              for unstocked bass.
//   stocking - how close a published plant date is. Only lakes with a dated
//              calendar can earn these points.
//   access   - whether the gate is even open that weekday (Sweetwater is
//              Friday-Monday, Jennings Friday-Sunday).
//
// Everything is deterministic and bounded, and the base solunar score is
// returned alongside so the UI can show the split.

import { forecast, ratingLabel } from './solunar.js';
import {
  lakeSpecies,
  speciesStatus,
  stockingEvents,
  stockingSeasons,
  surfaceTempEstimate,
  MONTHS,
} from './research.js';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MS_PER_DAY = 86400000;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round1 = (v) => Math.round(v * 10) / 10;
const utcDay = (isoDate) => Date.parse(`${isoDate}T00:00:00Z`);
const lowerFirst = (text) => (text ? text[0].toLowerCase() + text.slice(1) : text);

/** "2026-11-27" -> "Fri". Calendar weekday, independent of time zone. */
export function weekdayOf(isoDate) {
  const t = utcDay(isoDate);
  return Number.isFinite(t) ? WEEKDAYS[new Date(t).getUTCDay()] : null;
}

/** Is the fishing program open on this date? `open: null` means unpublished. */
export function accessFor(lake, isoDate) {
  const weekday = weekdayOf(isoDate);
  const days = lake?.fishingDays ?? null;
  if (!days?.length) {
    return {
      weekday,
      known: false,
      open: null,
      days: null,
      note: 'No fixed fishing days are published for this lake - check the posted hours before you drive out.',
    };
  }
  const open = days.includes(weekday);
  return {
    weekday,
    known: true,
    open,
    days,
    note: open
      ? `Gate open on ${weekday} (${days.join(', ')}).`
      : `Gate closed on ${weekday} - this lake only opens ${days.join(', ')}.`,
  };
}

/** 0-1 fit of one species to the water temperature. */
export function fitForSpecies(species, waterF) {
  const [optLo, optHi] = species.optimalWaterF;
  if (waterF >= optLo && waterF <= optHi) return 1;
  const [actLo, actHi] = species.activeWaterF;
  const distance = waterF < optLo ? optLo - waterF : waterF - optHi;
  const insideActive = waterF >= actLo && waterF <= actHi;
  const fit = clamp(1 - distance / 14, 0, 1);
  return insideActive ? fit : fit * 0.55;
}


/**
 * How switched-on this lake's fish are at a given water temperature.
 * Blend of the mean fit (whole-lake picture) and the best fit (is anything
 * biting) so neither a single dormant species nor a single hot species
 * dominates.
 */
export function thermalFit(lake, waterF) {
  const listed = lakeSpecies(lake).verified.filter((entry) => entry.species);
  const pool = listed.length ? listed : lakeSpecies(lake).unverified.filter((entry) => entry.species);
  const basis = listed.length ? 'verified' : pool.length ? 'angler-reported' : 'none';

  if (!pool.length) {
    return {
      fit: 0.5,
      basis,
      waterF,
      species: [],
      best: null,
      worst: null,
      detail: 'No species list is on file for this lake, so the water temperature is not scored.',
    };
  }

  const scored = pool.map(({ species }) => ({
    id: species.id,
    name: species.name,
    fit: round1(fitForSpecies(species, waterF)),
    status: speciesStatus(species, waterF).key,
  }));
  const mean = scored.reduce((sum, entry) => sum + entry.fit, 0) / scored.length;
  const best = [...scored].sort((a, b) => b.fit - a.fit)[0];
  const worst = [...scored].sort((a, b) => a.fit - b.fit)[0];
  const fit = clamp(0.65 * mean + 0.35 * best.fit, 0, 1);

  const primed = scored.filter((entry) => entry.status === 'prime').length;
  return {
    fit: round1(fit),
    basis,
    waterF,
    species: scored,
    best,
    worst,
    detail: primed
      ? `${primed} of ${scored.length} listed species sit inside their prime window at ${waterF} F; ${best.name} is the strongest match.`
      : `Nothing is in its prime window at ${waterF} F - ${best.name} is the least affected.`,
  };
}

/** Points from the nearest published plant date, if the lake has one. */
export function stockingBoost(lakeId, isoDate) {
  const seasons = stockingSeasons(lakeId);
  const events = stockingEvents({ lakeId });
  const hasCalendar = seasons.length > 0 || events.length > 0;
  if (!events.length) {
    return {
      points: 0,
      hasCalendar,
      event: null,
      daysAway: null,
      note: hasCalendar
        ? 'The operator publishes a stocking season but no dated plants, so stocking cannot move the score.'
        : 'No stocking calendar is published for this lake.',
    };
  }

  const target = utcDay(isoDate);
  let nearest = null;
  let daysAway = null;
  for (const event of events) {
    const distance = Math.abs((utcDay(event.date) - target) / MS_PER_DAY);
    if (daysAway == null || distance < daysAway) {
      daysAway = distance;
      nearest = event;
    }
  }

  const points = daysAway <= 3 ? 6 : daysAway <= 7 ? 3 : 0;
  const rounded = Math.round(daysAway);
  const when =
    nearest.date === isoDate
      ? 'today'
      : `${rounded} day${rounded === 1 ? '' : 's'} ${utcDay(nearest.date) > target ? 'out' : 'ago'}`;
  return {
    points,
    hasCalendar: true,
    event: nearest,
    daysAway: rounded,
    note: `Nearest published plant: ${nearest.speciesId.replace(/-/g, ' ')} on ${nearest.date} (${when}).`,
  };
}

/** The complete lake adjustment for one date. */
export function lakeFactors({ lake, isoDate }) {
  const month = Number(isoDate.slice(5, 7));
  const waterF = surfaceTempEstimate(lake, month);
  const thermal = thermalFit(lake, waterF);
  const thermalPoints = clamp(Math.round((thermal.fit - 0.5) * 32), -16, 16);
  const stocking = stockingBoost(lake.id, isoDate);
  const access = accessFor(lake, isoDate);

  return {
    waterF,
    month: { number: month, name: MONTHS[month - 1] },
    thermal: { ...thermal, points: thermalPoints },
    stocking,
    access,
    points: thermalPoints + stocking.points,
  };
}

/** The adjusted rating object, keeping the astronomy-only score visible. */
export function rateLakeDay(rating, factors) {
  const score = clamp(rating.score + factors.points, 5, 99);
  const label = ratingLabel(score);
  const reasons = [...rating.reasons];
  if (factors.thermal.points !== 0) {
    reasons.push(
      `${factors.thermal.points > 0 ? '+' : ''}${factors.thermal.points} lake: ${lowerFirst(factors.thermal.detail)}`,
    );
  }
  if (factors.stocking.points) {
    reasons.push(`+${factors.stocking.points} lake: ${lowerFirst(factors.stocking.note)}`);
  }
  if (factors.access.known && !factors.access.open) reasons.push(factors.access.note);
  return { score, label: label.label, tone: label.tone, reasons, base: rating.score };
}

/**
 * Drop-in replacement for solunar forecast() that applies the lake layer.
 * With `lake` null it returns the untouched astronomy forecast.
 */
export function forecastForLake({
  lat,
  lng,
  timeZone,
  days = 7,
  startDate = null,
  lake = null,
  now = new Date(),
}) {
  const base = forecast({ lat, lng, timeZone, days, startDate, lake, now });
  if (!lake) return base;

  const out = base.days.map((day) => {
    const factors = lakeFactors({ lake, isoDate: day.date });
    const closed = factors.access.known && factors.access.open === false;
    return {
      ...day,
      rating: rateLakeDay(day.rating, factors),
      lake: factors,
      advice: closed
        ? `Gate closed on ${factors.access.weekday} - this lake only opens ${(factors.access.days ?? []).join(', ')}.`
        : day.advice,
    };
  });

  const best = out.reduce((a, b) => (b.rating.score > a.rating.score ? b : a), out[0]);
  return {
    ...base,
    model: 'solunar-v1+lake-v1',
    bestDay: best
      ? { date: best.date, weekday: best.weekday, score: best.rating.score, label: best.rating.label }
      : null,
    lakeSetup: {
      id: lake.id,
      name: lake.name,
      fishingDays: lake.fishingDays ?? null,
      speciesConfirmed: lakeSpecies(lake).verified.map((entry) => entry.name),
      speciesUnverified: lake.speciesUnverified ?? [],
      speciesNote: lake.speciesNote ?? null,
      hasStockingCalendar:
        stockingSeasons(lake.id).length > 0 || stockingEvents({ lakeId: lake.id }).length > 0,
      depthCharacter: lake.depthCharacter ?? null,
    },
    days: out,
  };
}

