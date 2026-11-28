// Solunar bite forecasting.
//
// Model notes (deliberately simple and documented, not a black box):
//   * Solunar "major" periods = moon overhead (transit) and underfoot.
//   * "Minor" periods = moonrise and moonset.
//   * A period that lands within ~90 min of sunrise/sunset gets a boost,
//     because feeding activity already peaks at low light.
//   * The lunar-day strength weight comes from |cos(elongation)|, which is
//     1.0 at new and full moon and 0.0 at the quarters.
//   * The 0-100 day rating blends those factors. It is a relative
//     "how good does today look" index, not a promise of fish.

import { toJulian, sunTimes, moonTimes, moonPhase, moonSign, nextPhase } from './astro.js';
import {
  DEFAULT_TZ,
  zonedToUtc,
  addLocalDays,
  localToday,
  formatClock,
  formatDayShort,
  isoLocalDate,
  parseIsoDateLocal,
} from './tz.js';

const MIN_MS = 60_000;

/** Julian day -> Date (null-safe). */
export function jdToDate(jd) {
  return jd == null ? null : new Date((jd - 2440587.5) * 86400000);
}

/** Tunable knobs, exported so the UI can explain the model. */
export const TUNING = {
  majorHalfMinutes: 60,
  minorHalfMinutes: 30,
  primeHalfMinutes: 90,
  weights: { lunarDay: 40, major: 35, minor: 15, transit: 10 },
  curve: {
    baseline: 20,
    majorAmplitude: 55,
    majorSpreadMinutes: 50,
    minorAmplitude: 32,
    minorSpreadMinutes: 40,
    lowLightAmplitude: 28,
    lowLightSpreadMinutes: 55,
  },
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const gauss = (minutes, spread) => Math.exp(-0.5 * (minutes / spread) ** 2);

function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart <= bEnd && bStart <= aEnd;
}

function overlapMinutes(aStart, aEnd, bStart, bEnd) {
  const start = Math.max(aStart.getTime(), bStart.getTime());
  const end = Math.min(aEnd.getTime(), bEnd.getTime());
  return Math.max(0, Math.round((end - start) / MIN_MS));
}

/**
 * Build the solunar period list for one local day.
 * Every returned instant is a Date; peaks outside [dayStart, dayEnd) are dropped.
 */
export function buildPeriods({ moon, dayStart, dayEnd, primeRanges }) {
  const candidates = [
    { kind: 'major', cause: 'transit', label: 'Moon overhead', at: moon.transit },
    { kind: 'major', cause: 'underfoot', label: 'Moon underfoot', at: moon.underfoot },
    { kind: 'minor', cause: 'moonrise', label: 'Moonrise', at: moon.moonrise },
    { kind: 'minor', cause: 'moonset', label: 'Moonset', at: moon.moonset },
  ];

  const periods = [];
  for (const c of candidates) {
    if (c.at == null) continue;
    const peak = jdToDate(c.at);
    if (!peak || peak < dayStart || peak >= dayEnd) continue;
    const half = c.kind === 'major' ? TUNING.majorHalfMinutes : TUNING.minorHalfMinutes;
    const start = new Date(peak.getTime() - half * MIN_MS);
    const end = new Date(peak.getTime() + half * MIN_MS);
    const primeHits = primeRanges.filter((r) => overlaps(start, end, r.start, r.end));
    const inPrime = primeHits.length > 0;
    const base = c.kind === 'major' ? 1 : 0.55;

    // Where to actually be on the water: the slice of this period that also
    // sits in low light if there is one, otherwise the 90-minute core
    // (clamped to the period, which is only 60 minutes for minor periods).
    let bestOverlap = 0;
    let fishStart = new Date(Math.max(start.getTime(), peak.getTime() - 45 * MIN_MS));
    let fishEnd = new Date(Math.min(end.getTime(), peak.getTime() + 45 * MIN_MS));
    let fishWhy = 'around the peak';
    for (const r of primeHits) {
      const m = overlapMinutes(start, end, r.start, r.end);
      if (m > bestOverlap) {
        bestOverlap = m;
        fishStart = new Date(Math.max(start.getTime(), r.start.getTime()));
        fishEnd = new Date(Math.min(end.getTime(), r.end.getTime()));
        fishWhy = r.label;
      }
    }

    periods.push({
      kind: c.kind,
      cause: c.cause,
      label: c.label,
      start,
      end,
      peak,
      fishStart,
      fishEnd,
      fishWhy,
      durationMinutes: half * 2,
      inPrime,
      primeOverlapMinutes: primeHits.reduce(
        (sum, r) => sum + overlapMinutes(start, end, r.start, r.end),
        0,
      ),
      primeLabels: primeHits.map((r) => r.label),
      strength: Number((base + (inPrime ? 0.45 : 0)).toFixed(2)),
      visible:
        c.cause === 'transit' ? (moon.transitAltitude ?? 0) > 0 : c.cause !== 'underfoot',
    });
  }

  periods.sort((a, b) => a.peak - b.peak);
  const majorRank = periods.filter((p) => p.kind === 'major').map((p) => p.cause);
  for (const p of periods) p.rank = p.kind === 'major' ? majorRank.indexOf(p.cause) + 1 : null;
  return periods;
}

const RATING_LABELS = [
  { min: 85, label: 'Prime', tone: 'prime' },
  { min: 70, label: 'Very Good', tone: 'very-good' },
  { min: 55, label: 'Good', tone: 'good' },
  { min: 40, label: 'Fair', tone: 'fair' },
  { min: 0, label: 'Slow', tone: 'slow' },
];

export function ratingLabel(score) {
  return RATING_LABELS.find((r) => score >= r.min);
}

/**
 * 0-100 day rating.
 *   lunarDay : 40 pts, peaks at new/full moon (phaseStrength)
 *   major    : 35 pts, best when a moon-overhead / underfoot period lands in
 *              a low-light window; partial credit just for having one
 *   minor    : 15 pts, same idea for moonrise / moonset
 *   transit  : 10 pts, moon actually above the horizon at culmination
 */
export function rateDay({ phase, periods, transitInDaylight }) {
  const majors = periods.filter((p) => p.kind === 'major');
  const minors = periods.filter((p) => p.kind === 'minor');

  const majorQuality = !majors.length ? 0.25 : majors.some((p) => p.inPrime) ? 1 : 0.55;
  const minorQuality = !minors.length ? 0.2 : minors.some((p) => p.inPrime) ? 1 : 0.5;
  const transitQuality = transitInDaylight ? 1 : 0.45;

  const { weights } = TUNING;
  const raw =
    weights.lunarDay * phase.phaseStrength +
    weights.major * majorQuality +
    weights.minor * minorQuality +
    weights.transit * transitQuality;

  const score = clamp(Math.round(12 + raw * 0.88), 5, 99);
  const reasons = [];

  if (phase.phaseStrength >= 0.85) {
    reasons.push(`${phase.name} — strongest stretch of the lunar cycle`);
  } else if (phase.phaseStrength <= 0.35) {
    reasons.push(`${phase.name} — weaker quarter-moon feeding window`);
  }

  const primeMajors = majors.filter((p) => p.inPrime);
  if (primeMajors.length) {
    reasons.push(
      `${primeMajors[0].label} period lands in ${primeMajors[0].primeLabels[0].toLowerCase()}`,
    );
  } else if (majors.length) {
    reasons.push('Major period falls in flat daylight — work deep structure slowly');
  } else {
    reasons.push('No moon-overhead or underfoot period inside this local day');
  }

  if (!minors.some((p) => p.inPrime) && minors.length) {
    reasons.push('Minor periods do not line up with low light');
  }

  return { score, ...ratingLabel(score), reasons };
}

/** Build a reusable point-in-time bite-curve evaluator for one day. */
export function biteCurveAt({ sun, periods, phase }) {
  const c = TUNING.curve;
  const lowLight = [sun.sunrise, sun.sunset]
    .filter((jd) => jd != null)
    .map((jd) => jdToDate(jd))
    .filter(Boolean);
  const scale = 0.55 + 0.45 * phase.phaseStrength;

  return (date) => {
    let value = c.baseline;
    for (const p of periods) {
      const amp = p.kind === 'major' ? c.majorAmplitude : c.minorAmplitude;
      const spread = p.kind === 'major' ? c.majorSpreadMinutes : c.minorSpreadMinutes;
      value += amp * gauss((date - p.peak) / MIN_MS, spread);
    }
    for (const t of lowLight) {
      // the low-light peak lands ~20 min before sunrise/sunset itself
      value +=
        c.lowLightAmplitude *
        gauss((date - (t.getTime() - 20 * MIN_MS)) / MIN_MS, c.lowLightSpreadMinutes);
    }
    return clamp(Math.round(value * scale), 0, 100);
  };
}

/** 24-point hourly bite curve, in the lake's local hours. */
export function hourlyCurve({ dayStart, sun, periods, phase, timeZone = DEFAULT_TZ }) {
  const at = biteCurveAt({ sun, periods, phase });
  const hours = [];
  for (let h = 0; h < 24; h += 1) {
    const when = new Date(dayStart.getTime() + h * 60 * MIN_MS);
    hours.push({ hour: h, label: formatClock(when, timeZone), score: at(when) });
  }
  return hours;
}

const toIso = (d) => (d ? d.toISOString() : null);

function minutesInto(dayStart, date) {
  if (!date) return null;
  return Math.round((date.getTime() - dayStart.getTime()) / MIN_MS);
}

function serializePeriod(p, timeZone, dayStart) {
  const startMin = minutesInto(dayStart, p.start);
  const endMin = Math.min(1440, minutesInto(dayStart, p.end));
  return {
    kind: p.kind,
    cause: p.cause,
    label: p.label,
    rank: p.rank,
    startIso: toIso(p.start),
    endIso: toIso(p.end),
    peakIso: toIso(p.peak),
    startLabel: formatClock(p.start, timeZone),
    endLabel: formatClock(p.end, timeZone),
    rangeLabel: `${formatClock(p.start, timeZone)} – ${formatClock(p.end, timeZone)}`,
    startMin,
    endMin,
    peakMin: minutesInto(dayStart, p.peak),
    peakLabel: formatClock(p.peak, timeZone),
    fishStartIso: toIso(p.fishStart),
    fishEndIso: toIso(p.fishEnd),
    fishRangeLabel: `${formatClock(p.fishStart, timeZone)} – ${formatClock(p.fishEnd, timeZone)}`,
    fishWhy: p.fishWhy,
    durationMinutes: p.durationMinutes,
    inPrime: p.inPrime,
    primeOverlapMinutes: p.primeOverlapMinutes,
    primeLabels: p.primeLabels,
    strength: p.strength,
    visible: p.visible,
  };
}

/** Everything the UI needs for one calendar day at one lake. */
export function dayForecast({ date, lat, lng, timeZone = DEFAULT_TZ, now = new Date() }) {
  const dayStart = zonedToUtc({ ...date, hour: 0, minute: 0, second: 0 }, timeZone);
  const dayEnd = zonedToUtc({ ...addLocalDays(date, 1), hour: 0, minute: 0, second: 0 }, timeZone);
  const jdStart = toJulian(dayStart);
  const jdEnd = toJulian(dayEnd);

  const sun = sunTimes(jdStart, jdEnd, lat, lng);
  const moon = moonTimes(jdStart, jdEnd, lat, lng);
  const noon = zonedToUtc({ ...date, hour: 12, minute: 0, second: 0 }, timeZone);
  const phase = moonPhase(toJulian(noon));
  const sign = moonSign(toJulian(noon));

  const sunrise = jdToDate(sun.sunrise);
  const sunset = jdToDate(sun.sunset);
  const half = TUNING.primeHalfMinutes * MIN_MS;
  const primeRanges = [];
  if (sunrise) {
    primeRanges.push({
      label: 'low light at sunrise',
      start: new Date(sunrise.getTime() - half),
      end: new Date(sunrise.getTime() + half),
    });
  }
  if (sunset) {
    primeRanges.push({
      label: 'low light at sunset',
      start: new Date(sunset.getTime() - half),
      end: new Date(sunset.getTime() + half),
    });
  }

  const periods = buildPeriods({ moon, dayStart, dayEnd, primeRanges });

  const transitDate = jdToDate(moon.transit);
  const transitInDaylight = Boolean(
    transitDate &&
      (moon.transitAltitude ?? -1) > 0 &&
      sunrise &&
      sunset &&
      transitDate >= sunrise &&
      transitDate <= sunset,
  );

  const rating = rateDay({ phase, periods, transitInDaylight });
  const hourly = hourlyCurve({ dayStart, sun, periods, phase, timeZone });
  const curveAt = biteCurveAt({ sun, periods, phase });

  const bestWindows = periods
    .map((p) => ({
      ...serializePeriod(p, timeZone, dayStart),
      score: curveAt(p.peak),
      kindWeight: p.kind === 'major' ? 1 : 0,
    }))
    .sort((a, b) => b.score + b.kindWeight * 8 - (a.score + a.kindWeight * 8))
    .slice(0, 3);

  const top = bestWindows[0];
  const recommendation = top
    ? `${top.kind === 'major' ? 'Major' : 'Minor'} — ${top.label.toLowerCase()} at ${top.peakLabel}. Fish ${top.fishRangeLabel} (${top.fishWhy}).${
        top.inPrime ? ' Low light stacks on top of it.' : ''
      }`
    : `No solunar window inside this day; fish the low light at ${
        sunrise ? formatClock(sunrise, timeZone) : 'sunrise'
      }.`;

  return {
    date: isoLocalDate(dayStart, timeZone),
    weekday: formatDayShort(dayStart, timeZone),
    isToday: isoLocalDate(dayStart, timeZone) === isoLocalDate(now, timeZone),
    timeZone,
    dayStartIso: toIso(dayStart),
    dayEndIso: toIso(dayEnd),
    moon: {
      name: phase.name,
      key: phase.key,
      emoji: phase.emoji,
      illuminationPct: Math.round(phase.illumination * 1000) / 10,
      ageDays: Math.round(phase.ageDays * 10) / 10,
      waxing: phase.waxing,
      phaseStrength: Math.round(phase.phaseStrength * 100) / 100,
      sign: { name: sign.name, glyph: sign.glyph },
    },
    sun: {
      sunriseIso: toIso(sunrise),
      sunsetIso: toIso(sunset),
      sunriseLabel: formatClock(sunrise, timeZone),
      sunsetLabel: formatClock(sunset, timeZone),
      sunriseMin: minutesInto(dayStart, sunrise),
      sunsetMin: minutesInto(dayStart, sunset),
      dayLengthMinutes:
        sunrise && sunset ? Math.round((sunset - sunrise) / MIN_MS) : null,
      solarNoonLabel: formatClock(jdToDate(sun.solarNoon), timeZone),
    },
    moonTimes: {
      moonriseIso: toIso(jdToDate(moon.moonrise)),
      moonsetIso: toIso(jdToDate(moon.moonset)),
      moonriseLabel: formatClock(jdToDate(moon.moonrise), timeZone),
      moonsetLabel: formatClock(jdToDate(moon.moonset), timeZone),
      transitIso: toIso(transitDate),
      transitLabel: formatClock(transitDate, timeZone),
      transitAltitude: moon.transitAltitude == null ? null : Math.round(moon.transitAltitude * 10) / 10,
      underfootIso: toIso(jdToDate(moon.underfoot)),
      underfootLabel: formatClock(jdToDate(moon.underfoot), timeZone),
    },
    periods: periods.map((p) => serializePeriod(p, timeZone, dayStart)),
    primeWindows: primeRanges.map((r) => ({
      label: r.label,
      startLabel: formatClock(r.start, timeZone),
      endLabel: formatClock(r.end, timeZone),
      startIso: toIso(r.start),
      endIso: toIso(r.end),
      startMin: Math.max(0, minutesInto(dayStart, r.start)),
      endMin: Math.min(1440, minutesInto(dayStart, r.end)),
    })),
    rating,
    hourly,
    bestWindows,
    recommendation,
  };
}

export const MODEL_NOTES = [
  'Major periods = moon overhead (transit) and moon underfoot (lower culmination).',
  'Minor periods = moonrise and moonset.',
  'Periods that land within 90 minutes of sunrise or sunset are boosted.',
  'Lunar-day strength peaks at new and full moon and bottoms out at the quarters.',
  'Ratings are relative — a 78 means "better than most days", not a guarantee.',
  'Positions come from a low-precision solar/lunar theory: rise/set good to about 1–2 minutes, illumination to about 0.1%.',
];

/** Multi-day forecast for one lake (or any lat/lng). */
export function forecast({
  lat,
  lng,
  timeZone = DEFAULT_TZ,
  days = 7,
  startDate = null,
  lake = null,
  now = new Date(),
}) {
  const start = parseIsoDateLocal(startDate) ?? localToday(timeZone, now);
  const span = clamp(Math.round(days), 1, 30);

  const out = [];
  for (let i = 0; i < span; i += 1) {
    out.push(dayForecast({ date: addLocalDays(start, i), lat, lng, timeZone, now }));
  }

  const best = out.reduce((a, b) => (b.rating.score > a.rating.score ? b : a), out[0]);
  const jdNow = toJulian(now);
  const phaseIso = (target) => {
    const jd = nextPhase(jdNow, target);
    if (jd == null) return null;
    const d = jdToDate(jd);
    return { iso: d.toISOString(), date: isoLocalDate(d, timeZone), label: formatClock(d, timeZone) };
  };

  return {
    generatedAt: now.toISOString(),
    model: 'solunar-v1',
    lake: lake ? { id: lake.id, name: lake.name } : null,
    location: { lat, lng, timeZone },
    range: { start: out[0]?.date ?? null, end: out.at(-1)?.date ?? null, days: out.length },
    bestDay: best ? { date: best.date, weekday: best.weekday, score: best.rating.score, label: best.rating.label } : null,
    nextPhases: {
      newMoon: phaseIso(0),
      firstQuarter: phaseIso(90),
      fullMoon: phaseIso(180),
      lastQuarter: phaseIso(270),
    },
    days: out,
    modelNotes: MODEL_NOTES,
  };
}
