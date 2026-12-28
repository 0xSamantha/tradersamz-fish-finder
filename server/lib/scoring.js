import { createHash } from 'node:crypto';

import { scoringData } from './registry.js';
import { fitForSpecies } from './lakeForecast.js';
import { surfaceTempEstimate } from './research.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, digits = 2) => Math.round(v * 10 ** digits) / 10 ** digits;
const MS_PER_DAY = 86400000;

const stableStringify = (value) => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};

export function hourWeather(conditions, date, hour) {
  const prefix = `${date}T${String(hour).padStart(2, '0')}`;
  const rows = (conditions ?? [])
    .filter((entry) => entry.source === 'open_meteo' && String(entry.timestamp ?? '').startsWith(prefix))
    .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
  if (!rows.length) return null;
  const measurements = { ...rows.at(-1).measurements };
  const previous = (conditions ?? [])
    .filter((entry) => entry.source === 'open_meteo' && String(entry.timestamp) < rows.at(-1).timestamp)
    .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)))
    .at(-1);
  if (previous?.measurements?.pressureHpa != null && measurements.pressureHpa != null) {
    measurements.pressureTrendHpa = round(measurements.pressureHpa - previous.measurements.pressureHpa, 1);
  }
  return measurements;
}

export function measuredWaterTemp(conditions, date) {
  const row = (conditions ?? [])
    .filter((entry) => entry.source === 'usgs_waterdata' && entry.measurements?.waterTempF != null)
    .filter((entry) => !date || String(entry.timestamp).startsWith(date))
    .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))[0];
  return row ? { waterF: row.measurements.waterTempF, timestamp: row.timestamp } : null;
}

function waterTempFactor(species, waterF, estimated) {
  const score = clamp(fitForSpecies(species, waterF), 0, 1);
  const [optLo, optHi] = species.optimalWaterF;
  return {
    score,
    detail: `Water ${waterF} F${estimated ? ' (estimated)' : ' (measured)'} ${
      score >= 1 ? `is inside ${species.name}'s ${optLo}-${optHi} F optimum` : `is outside ${species.name}'s ${optLo}-${optHi} F optimum`
    }.`,
    estimated,
  };
}

function timeOfDayFactor(hour, sun) {
  const minute = hour * 60 + 30;
  const targets = [sun?.sunriseMin, sun?.sunsetMin].filter(Number.isFinite);
  if (!targets.length) return { score: 0.3, detail: 'Sunrise and sunset are unavailable, so time of day is neutral.' };
  const nearest = Math.min(...targets.map((target) => Math.abs(minute - target)));
  const score = clamp(Math.exp(-0.5 * (nearest / 75) ** 2), 0.15, 1);
  const label = minute < (sun.sunriseMin + sun.sunsetMin) / 2 ? 'sunrise' : 'sunset';
  return {
    score: round(score),
    detail: nearest <= 90 ? `Within ${nearest} minutes of ${label} low light.` : `${nearest} minutes from the nearest low-light window.`,
  };
}

function recentReportsFactor(reports, { date, halfLifeDays = 2 } = {}) {
  const eligible = (reports ?? []).filter((report) =>
    ['catch', 'report'].includes(report.kind) && (report.caughtDate ?? report.publishedDate),
  );
  if (!eligible.length) return { score: null, detail: 'No recent local catch reports for this lake and species.' };
  const asOf = Date.parse(`${date}T12:00:00Z`);
  let weight = 0;
  let freshest = null;
  for (const report of eligible) {
    const when = Date.parse(`${(report.caughtDate ?? report.publishedDate).slice(0, 10)}T12:00:00Z`);
    const ageDays = Math.max(0, (asOf - when) / MS_PER_DAY);
    weight += 0.5 ** (ageDays / halfLifeDays);
    if (!freshest || when > freshest.time) freshest = { time: when, report };
  }
  const score = clamp(1 - Math.exp(-weight), 0, 1);
  const ageDays = Math.max(0, Math.round((asOf - freshest.time) / MS_PER_DAY));
  return {
    score: round(score),
    detail: `${eligible.length} local report${eligible.length === 1 ? '' : 's'} on file; newest is ${ageDays} day${ageDays === 1 ? '' : 's'} old (decayed with a ${halfLifeDays}-day half-life).`,
    freshestDate: new Date(freshest.time).toISOString().slice(0, 10),
  };
}

function weatherFactor(weather) {
  if (!weather) return { score: null, detail: 'No hourly weather data for this hour.' };
  const cloud = weather.cloudPct;
  const wind = weather.windMph;
  const pressureTrend = weather.pressureTrendHpa;
  const precip = weather.precipProbPct;
  let score = 0.45;
  const reasons = [];
  if (Number.isFinite(cloud)) {
    score += cloud >= 40 && cloud <= 80 ? 0.15 : cloud > 80 ? 0.08 : 0.03;
    reasons.push(`${Math.round(cloud)}% cloud`);
  }
  if (Number.isFinite(wind)) {
    const windBonus = wind >= 3 && wind <= 12 ? 0.2 : wind < 3 ? 0.08 : 0.03;
    score += windBonus;
    reasons.push(`${Math.round(wind)} mph wind`);
  }
  if (Number.isFinite(pressureTrend)) {
    score += Math.abs(pressureTrend) <= 1 ? 0.15 : Math.abs(pressureTrend) <= 3 ? 0.08 : 0.03;
    reasons.push(`pressure ${pressureTrend > 0 ? '+' : ''}${pressureTrend} hPa/hr`);
  }
  if (Number.isFinite(precip)) {
    score += precip <= 30 ? 0.05 : precip <= 60 ? 0.02 : 0;
    reasons.push(`${Math.round(precip)}% rain chance`);
  }
  return {
    score: round(clamp(score, 0, 1)),
    detail: `Weather: ${reasons.join(', ') || 'limited measurements'}.`,
  };
}

function seasonFactor(species, month) {
  const spawnMonths = species.spawnMonths ?? [];
  if (!spawnMonths.length) return { score: 0.5, detail: 'No spawn season is on file for this species.' };
  if (spawnMonths.includes(month)) {
    return { score: 1, detail: `${month} is inside the ${species.name} spawn window (${spawnMonths.join(', ')}).` };
  }
  const distance = Math.min(...spawnMonths.map((m) => Math.min(Math.abs(m - month), 12 - Math.abs(m - month))));
  const score = distance === 1 ? 0.75 : 0.45;
  return { score, detail: `${month} is ${distance} month${distance === 1 ? '' : 's'} outside the ${species.name} spawn window (${spawnMonths.join(', ')}).` };
}

function moonFactor(hourlyScore, dayRating) {
  const score = clamp((hourlyScore ?? 0) / 100, 0, 1);
  return {
    score: round(score),
    detail: `Solunar curve ${Math.round(hourlyScore ?? 0)}/100 for this hour (day rating ${dayRating ?? '—'}).`,
  };
}

export function scoreHour({
  species,
  date,
  hour,
  day,
  conditions = [],
  reports = [],
  config = scoringData,
  waterTemp = null,
  weather = null,
  lake = null,
}) {
  const weights = config.weights;
  const month = Number(String(date).slice(5, 7));
  const estimatedWater = !waterTemp;
  const waterF = waterTemp?.waterF ?? day?.lake?.waterF ?? surfaceTempEstimate(lake ?? null, month);
  const factors = {
    waterTemp: waterTempFactor(species, waterF, estimatedWater),
    timeOfDay: timeOfDayFactor(hour, day?.sun),
    recentReports: recentReportsFactor(reports, { date, halfLifeDays: config.reportHalfLifeDays }),
    weather: weatherFactor(weather),
    season: seasonFactor(species, month),
    moon: moonFactor(day?.hourly?.[hour]?.score, day?.rating?.score),
  };

  const present = [];
  const missing = [];
  for (const [key, factor] of Object.entries(factors)) {
    if (factor.score == null) {
      missing.push(key);
      continue;
    }
    const weight = weights[key] ?? 0;
    present.push({ key, weight, factor });
  }
  const totalWeight = Object.values(weights).reduce((sum, value) => sum + value, 0);
  const presentWeight = present.reduce((sum, entry) => sum + entry.weight, 0);
  const weighted = present.reduce((sum, entry) => sum + entry.weight * entry.factor.score, 0);
  const score = presentWeight ? Math.round(clamp((weighted / presentWeight) * 100, 0, 100)) : null;

  const coverage = totalWeight ? presentWeight / totalWeight : 0;
  let confidenceScore = coverage;
  const notes = [];
  if (estimatedWater) {
    confidenceScore -= 0.15;
    notes.push('Water temperature is estimated, not measured.');
  }
  if (!weather) {
    notes.push('Hourly weather is missing.');
  }
  if (factors.recentReports.score != null) {
    const asOf = Date.parse(`${date}T12:00:00Z`);
    const freshest = factors.recentReports.freshestDate ? Date.parse(`${factors.recentReports.freshestDate}T12:00:00Z`) : null;
    if (freshest != null && (asOf - freshest) / MS_PER_DAY > 14) {
      confidenceScore -= 0.1;
      notes.push('Local reports are stale.');
    }
  }
  const level =
    confidenceScore >= config.confidence.highMinCoverage
      ? 'high'
      : confidenceScore >= config.confidence.mediumMinCoverage
        ? 'medium'
        : 'low';

  const breakdown = {};
  for (const [key, factor] of Object.entries(factors)) {
    breakdown[key] = {
      score: factor.score,
      weight: weights[key] ?? 0,
      weightedPoints: factor.score == null ? null : round(factor.score * (weights[key] ?? 0), 1),
      detail: factor.detail,
      ...(factor.estimated != null ? { estimated: factor.estimated } : {}),
    };
  }

  const reasons = present
    .map(({ key, weight, factor }) => ({
      factor: key,
      contribution: round(weight * factor.score, 1),
      text: factor.detail,
    }))
    .sort((a, b) => b.contribution - a.contribution)
    .slice(0, 4);

  return {
    hour,
    score,
    confidence: { level, coverage: round(coverage), adjusted: round(clamp(confidenceScore, 0, 1)), notes },
    factors: breakdown,
    missing,
    reasons,
    inputs: { waterF, waterTempEstimated: estimatedWater, weather, reportCount: reports.length },
  };
}

export function forecastInputHash({
  lake,
  species,
  date,
  days,
  conditions = [],
  reports = [],
  config = scoringData,
}) {
  return createHash('sha256')
    .update(
      stableStringify({
        modelVersion: config.modelVersion,
        weights: config.weights,
        lakeId: lake?.id,
        speciesId: species?.id,
        date,
        days,
        conditions: (conditions ?? [])
          .map((entry) => ({
            source: entry.source,
            timestamp: entry.timestamp,
            measurements: entry.measurements,
          })),
        reports: (reports ?? [])
          .filter((report) => !report.waterBodyId || report.waterBodyId === lake?.id)
          .filter((report) => !report.speciesId || report.speciesId === species?.id)
          .map((report) => ({
            id: report.id,
            url: report.url,
            caughtDate: report.caughtDate,
            kind: report.kind,
            lure: report.lure,
            bait: report.bait,
            color: report.color,
            depthFt: report.depthFt,
          })),
      }),
    )
    .digest('hex');
}

export function scoreBiteForecast({ lake, species, date, days = [], conditions = [], reports = [], config = scoringData }) {
  const measured = measuredWaterTemp(conditions, date);
  const dayResults = [];
  for (const day of days) {
    const hours = [];
    for (let hour = 0; hour < 24; hour += 1) {
      const weather = hourWeather(conditions, day.date, hour);
      const scored = scoreHour({
        species,
        date: day.date,
        hour,
        day,
        conditions,
        reports: reports.filter(
          (report) => !(report.waterBodyId && report.waterBodyId !== lake?.id) && !(report.speciesId && report.speciesId !== species?.id),
        ),
        config,
        waterTemp: measured,
        weather,
        lake,
      });
      hours.push(scored);
    }
    const valid = hours.filter((row) => row.score != null);
    const best = valid.reduce((a, b) => (b.score > a.score ? b : a), valid[0] ?? null);
    const dailyScore = valid.length
      ? Math.round(valid.reduce((sum, row) => sum + row.score, 0) / valid.length)
      : null;
    const confidence = hours[0]?.confidence?.level ?? 'low';
    dayResults.push({
      date: day.date,
      weekday: day.weekday,
      dailyScore,
      bestHour: best ? { hour: best.hour, score: best.score } : null,
      confidence,
      hours,
      sunrise: day.sun ? { minute: day.sun.sunriseMin, label: day.sun.sunriseLabel } : null,
      sunset: day.sun ? { minute: day.sun.sunsetMin, label: day.sun.sunsetLabel } : null,
    });
  }
  return {
    modelVersion: config.modelVersion,
    weights: config.weights,
    lakeId: lake?.id ?? null,
    species: species ? { id: species.id, name: species.name } : null,
    date,
    days: dayResults,
    inputHash: forecastInputHash({
      lake,
      species,
      date,
      days: days.map((day) => day.date),
      conditions,
      reports,
      config,
    }),
  };
}
