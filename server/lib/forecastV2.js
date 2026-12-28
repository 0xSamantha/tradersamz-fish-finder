import { forecastForLake } from './lakeForecast.js';
import { getSpecies, lakeSpecies } from './research.js';
import { reportsFor } from './reports.js';
import { scoreBiteForecast, scoringData, seasonFactorFor } from './scoringExports.js';
import { lightLevel, suggestLures } from './lureEngine.js';
import { fitForSpecies } from './lakeForecast.js';
import { surfaceTempEstimate, MONTHS } from './research.js';
import { DEFAULT_TZ, zonedParts, isoLocalDate } from './tz.js';
import { regulationsFor } from './regulations.js';

function speciesList(lake) {
  const confirmed = lakeSpecies(lake).verified;
  const unverified = lakeSpecies(lake).unverified;
  const seen = new Set();
  const out = [];
  for (const entry of [...confirmed, ...unverified]) {
    if (!entry.species || seen.has(entry.species.id)) continue;
    seen.add(entry.species.id);
    out.push(entry.species);
  }
  return out;
}

function seasonalTiming(lake, species, rules = scoringData) {
  const months = [];
  for (let month = 1; month <= 12; month += 1) {
    const waterF = surfaceTempEstimate(lake, month);
    const fit = fitForSpecies(species, waterF);
    const season = seasonFactorFor(species, month);
    const score = Math.round(((fit * rules.weights.waterTemp + season.score * rules.weights.season) / (rules.weights.waterTemp + rules.weights.season)) * 100);
    months.push({ month, name: MONTHS[month - 1], score, waterF, estimatedWaterTemp: true, spawn: season.score === 1 });
  }
  return { speciesId: species.id, speciesName: species.name, months };
}

function shapeReport(report) {
  return {
    id: report.id,
    source: report.source,
    url: report.url,
    kind: report.kind,
    speciesId: report.speciesId,
    species: report.species,
    caughtDate: report.caughtDate,
    publishedDate: report.publishedDate,
    lure: report.lure,
    color: report.color,
    bait: report.bait,
    depthFt: report.depthFt,
    confidence: report.confidence,
    license: report.license,
    summary: report.summary,
  };
}

export function buildForecastV2({
  lake,
  speciesId = null,
  store,
  days = 1,
  startDate = null,
  timeZone = DEFAULT_TZ,
  now = new Date(),
}) {
  const list = speciesList(lake);
  const requested = speciesId ? getSpecies(speciesId) : null;
  if (speciesId && !requested) throw new Error(`Unknown species: ${speciesId}`);
  const species = requested ?? list[0] ?? null;
  if (!species) throw new Error(`No species are listed for ${lake.name}`);

  const base = forecastForLake({
    lat: lake.coordinates.lat,
    lng: lake.coordinates.lng,
    lake,
    days,
    startDate,
    timeZone,
    now,
  });

  const conditions = (store?.conditions ?? []).filter((entry) => entry.waterBodyId === lake.id);
  const allLakeReports = reportsFor({ store, lakeId: lake.id });
  const speciesReports = allLakeReports.filter((report) => report.speciesId === species.id);

  const scoredDays = base.days.map((day) => {
    const scoring = scoreBiteForecast({
      lake,
      species,
      date: day.date,
      days: [day],
      conditions,
      reports: speciesReports,
    });
    const result = scoring.days[0];
    const month = Number(day.date.slice(5, 7));
    const bestHour = result.bestHour?.hour ?? null;
    const lure = suggestLures({
      lake,
      species,
      month,
      waterF: result.hours[0]?.inputs?.waterF ?? null,
      clarity: lake.clarityDefault ?? 'unknown',
      light: lightLevel(bestHour),
      reports: allLakeReports,
    });
    return {
      ...result,
      baseRating: day.rating,
      waterTempEstimated: result.hours[0]?.inputs?.waterTempEstimated ?? true,
      lure,
      hourlyScore: result.hours.map((row) => ({
        hour: row.hour,
        score: row.score,
        confidence: row.confidence.level,
        missing: row.missing,
        reasons: row.reasons,
        factors: row.factors,
      })),
    };
  });

  const currentDate = isoLocalDate(now, timeZone);
  const currentHour = zonedParts(now, timeZone).hour;
  const firstDay = scoredDays[0];
  const rows = list.map((entry) => {
    const scoring = scoreBiteForecast({
      lake,
      species: entry,
      date: firstDay.date,
      days: [base.days[0]],
      conditions,
      reports: allLakeReports.filter((report) => report.speciesId === entry.id),
    });
    const day = scoring.days[0];
    return {
      speciesId: entry.id,
      speciesName: entry.name,
      hours: day.hours.map((row) => row.score),
      dailyScore: day.dailyScore,
      bestHour: day.bestHour,
      confidence: day.confidence,
      bestWindow: suggestLures({ lake, species: entry, month: Number(firstDay.date.slice(5, 7)), waterF: day.hours[0]?.inputs?.waterF ?? null }).bestWindow,
      seasonal: seasonalTiming(lake, entry),
    };
  });

  const recentReports = [...allLakeReports]
    .sort((a, b) => String(b.caughtDate ?? b.publishedDate ?? '').localeCompare(String(a.caughtDate ?? a.publishedDate ?? '')))
    .slice(0, 25)
    .map(shapeReport);

  const attribution = conditions.some((entry) => entry.source === 'open_meteo')
    ? 'Weather data by Open-Meteo.com'
    : null;

  return {
    model: 'bite-v1',
    modelVersion: scoringData.modelVersion,
    weights: scoringData.weights,
    generatedAt: now.toISOString(),
    lake: { id: lake.id, name: lake.name, shortName: lake.shortName },
    species: { id: species.id, name: species.name },
    date: firstDay.date,
    range: base.range,
    days: scoredDays,
    chart: {
      date: firstDay.date,
      hours: Array.from({ length: 24 }, (_, hour) => hour),
      currentDate,
      currentHour: firstDay.date === currentDate ? currentHour : null,
      sunriseMin: firstDay.sunrise?.minute ?? null,
      sunriseLabel: firstDay.sunrise?.label ?? null,
      sunsetMin: firstDay.sunset?.minute ?? null,
      sunsetLabel: firstDay.sunset?.label ?? null,
      rows,
      seasonal: rows.map((row) => row.seasonal),
    },
    confidence: {
      level: firstDay.confidence,
      waterTempEstimated: firstDay.waterTempEstimated,
      notes: firstDay.hours[0]?.confidence?.notes ?? [],
    },
    lure: firstDay.lure,
    regulations: regulationsFor(lake, species),
    reports: recentReports,
    attribution,
    inputHash: scoredDays[0] ? scoreBiteForecast({
      lake,
      species,
      date: firstDay.date,
      days: [base.days[0]],
      conditions,
      reports: speciesReports,
    }).inputHash : null,
  };
}
