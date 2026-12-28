import { getLake, getSpecies } from './research.js';

const MS_PER_DAY = 86400000;

function validate(entry) {
  if (!entry || typeof entry !== 'object') throw new Error('Catch log entry must be an object.');
  const lake = getLake(entry.lakeId);
  if (!lake) throw new Error(`Unknown lake: ${entry.lakeId}`);
  const species = getSpecies(entry.speciesId);
  if (!species) throw new Error(`Unknown species: ${entry.speciesId}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(entry.date ?? ''))) {
    throw new Error('date must be YYYY-MM-DD');
  }
  if (typeof entry.caught !== 'boolean') throw new Error('caught must be true or false');
  return { lake, species };
}

export function publicCatchEntry(entry) {
  const { spot, ...rest } = entry;
  return { ...rest, spotRedacted: Boolean(spot) };
}

export function addCatchEntry(store, input, { now = new Date() } = {}) {
  const { lake, species } = validate(input);
  const entry = {
    id: `catch-${now.getTime()}-${(store.catchLog?.length ?? 0) + 1}`,
    createdAt: now.toISOString(),
    lakeId: lake.id,
    speciesId: species.id,
    date: input.date,
    caught: input.caught,
    hoursFished: Number.isFinite(input.hoursFished) ? input.hoursFished : null,
    lure: input.lure ?? null,
    color: input.color ?? null,
    bait: input.bait ?? null,
    depthFt: Number.isFinite(input.depthFt) ? input.depthFt : null,
    scorePredicted: Number.isFinite(input.scorePredicted) ? input.scorePredicted : null,
    notes: input.notes ?? null,
    spot: typeof input.spot === 'string' && input.spot.trim() ? input.spot.trim() : null,
  };
  store.catchLog = [...(store.catchLog ?? []), entry];
  return publicCatchEntry(entry);
}

export function listCatchLog(store) {
  return (store?.catchLog ?? []).map(publicCatchEntry);
}

export function tuningReport(store) {
  const entries = store?.catchLog ?? [];
  const paired = entries.filter(
    (entry) => typeof entry.caught === 'boolean' && Number.isFinite(entry.scorePredicted),
  );
  const catches = paired.filter((entry) => entry.caught && entry.scorePredicted != null);
  const blanks = paired.filter((entry) => !entry.caught && entry.scorePredicted != null);
  const mean = (list) =>
    list.length ? Array.from(list).reduce((sum, value) => sum + value, 0) / list.length : null;
  const brier = paired.length
    ? paired.reduce((sum, entry) => sum + ((entry.scorePredicted / 100 - (entry.caught ? 1 : 0)) ** 2), 0) / paired.length
    : null;
  const meanCaught = mean(catches.map((entry) => entry.scorePredicted));
  const meanBlank = mean(blanks.map((entry) => entry.scorePredicted));
  const notes = [];
  if (paired.length < 20) notes.push('Not enough paired trips yet; keep logging both catches and skunked trips.');
  if (blanks.length === 0) notes.push('Log trips with no catch too, or the tuning comparison is biased.');
  if (meanCaught != null && meanBlank != null && meanCaught - meanBlank < 5) {
    notes.push('Predicted scores barely separate catch trips from blank trips; consider retuning weights.');
  }
  return {
    samples: paired.length,
    catches: catches.length,
    blankTrips: blanks.length,
    brierScore: brier == null ? null : Math.round(brier * 1000) / 1000,
    meanPredictedCaught: meanCaught == null ? null : Math.round(meanCaught * 10) / 10,
    meanPredictedBlank: meanBlank == null ? null : Math.round(meanBlank * 10) / 10,
    readyForTuning: paired.length >= 20 && blanks.length >= 5,
    notes,
  };
}
