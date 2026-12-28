export { scoringData } from './registry.js';
export { scoreBiteForecast, scoreHour, forecastInputHash } from './scoring.js';

export function seasonFactorFor(species, month) {
  const spawnMonths = species.spawnMonths ?? [];
  if (!spawnMonths.length) return { score: 0.5, detail: 'No spawn season is on file for this species.' };
  if (spawnMonths.includes(month)) {
    return { score: 1, detail: `${month} is inside the spawn window.` };
  }
  const distance = Math.min(...spawnMonths.map((m) => Math.min(Math.abs(m - month), 12 - Math.abs(m - month))));
  return { score: distance === 1 ? 0.75 : 0.45, detail: `Outside the spawn window.` };
}
