#!/usr/bin/env node
// Solunar forecast from the command line.
//
//   npm run solunar -- --lake murray --days 7
//   node scripts/solunar.js --lake cuyamaca --date 2026-12-24 --json

import { parseArgs } from 'node:util';
import { getLake, listLakes } from '../server/lib/research.js';
import { forecastForLake } from '../server/lib/lakeForecast.js';

const { values } = parseArgs({
  options: {
    lake: { type: 'string', short: 'l' },
    days: { type: 'string', short: 'd', default: '7' },
    date: { type: 'string' },
    lat: { type: 'string' },
    lng: { type: 'string' },
    json: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(`Usage: solunar --lake <id> [--days 7] [--date YYYY-MM-DD] [--json]
       solunar --lat 32.78 --lng -117.04 [--days 7]

Lakes: ${listLakes().map((lake) => lake.id).join(', ')}`);
  process.exit(0);
}

let site;
if (values.lake) {
  const lake = getLake(values.lake);
  if (!lake) {
    console.error(`Unknown lake "${values.lake}". Try: ${listLakes().map((l) => l.id).join(', ')}`);
    process.exit(1);
  }
  site = { lat: lake.coordinates.lat, lng: lake.coordinates.lng, lake };
} else if (values.lat && values.lng) {
  site = { lat: Number(values.lat), lng: Number(values.lng), lake: null };
} else {
  console.error('Provide --lake <id>, or both --lat and --lng. Use --help for the lake list.');
  process.exit(1);
}

const days = Number(values.days);
if (!Number.isFinite(days) || days < 1 || days > 30) {
  console.error('--days must be a number from 1 to 30.');
  process.exit(1);
}

const report = forecastForLake({
  lat: site.lat,
  lng: site.lng,
  lake: site.lake,
  days,
  startDate: values.date ?? null,
});

if (values.json) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

const place = site.lake ? site.lake.name : `${site.lat}, ${site.lng}`;
console.log(`\n${place} — ${report.range.start} to ${report.range.end}\n`);

for (const day of report.days) {
  const best = day.bestWindows[0];
  const adj = day.lake
    ? ` sky ${day.rating.base} ${day.lake.points >= 0 ? '+' : ''}${day.lake.points} lake`
    : '';
  const gate = day.lake?.access?.known && day.lake.access.open === false ? '  GATE CLOSED' : '';
  console.log(
    `${day.date} ${day.weekday.padEnd(11)} ${day.moon.emoji} ${String(day.rating.score).padStart(3)} ${day.rating.label.padEnd(10)} ` +
      `${day.moon.name.padEnd(15)} ${String(day.moon.illuminationPct).padStart(5)}%  ` +
      `sun ${day.sun.sunriseLabel}-${day.sun.sunsetLabel}  ` +
      (best ? `${best.label} ${best.fishRangeLabel}` : 'no window') +
      `${adj}${gate}`,
  );
}

console.log(`\nBest day: ${report.bestDay.weekday} ${report.bestDay.date} (${report.bestDay.score}/100, ${report.bestDay.label})`);
console.log(
  `Next: new ${report.nextPhases.newMoon?.date ?? '—'} · first quarter ${report.nextPhases.firstQuarter?.date ?? '—'} · ` +
    `full ${report.nextPhases.fullMoon?.date ?? '—'} · last quarter ${report.nextPhases.lastQuarter?.date ?? '—'}`,
);

const today = report.days.find((day) => day.isToday) ?? report.days[0];
console.log(`\n${today.date} detail`);
for (const period of today.periods) {
  console.log(
    `  ${period.kind.padEnd(5)} ${period.label.padEnd(15)} ${period.rangeLabel.padEnd(22)}` +
      `${period.inPrime ? 'low light  ' : '           '}fish ${period.fishRangeLabel}`,
  );
}
console.log(`\n  ${today.recommendation}`);
if (today.lake) {
  const sign = today.lake.points >= 0 ? '+' : '';
  console.log(
    `  sky ${today.rating.base}/100 · lake ${sign}${today.lake.points} (${today.lake.waterF} F water; ${today.lake.thermal.detail})`,
  );
}
console.log(`  score ${today.rating.score}/100 (${today.rating.label}) — ${today.rating.reasons.join('; ')}\n`);
