#!/usr/bin/env node
// Catch research from the command line.
//
//   npm run research -- --lake murray --species largemouth-bass --month 6
//   node scripts/research.js --lake jennings --json

import { parseArgs } from 'node:util';
import { buildReport, listLakes, listSpecies } from '../server/lib/research.js';

const { values } = parseArgs({
  options: {
    lake: { type: 'string', short: 'l' },
    species: { type: 'string', short: 's' },
    month: { type: 'string', short: 'm' },
    json: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help || !values.lake) {
  console.log(`Usage: research --lake <id> [--species <id>] [--month 1-12] [--json]

Lakes:   ${listLakes().map((lake) => lake.id).join(', ')}
Species: ${listSpecies().map((species) => species.id).join(', ')}`);
  process.exit(values.help ? 0 : 1);
}

const month = values.month ? Number(values.month) : new Date().getMonth() + 1;
if (!Number.isInteger(month) || month < 1 || month > 12) {
  console.error('--month must be an integer from 1 to 12.');
  process.exit(1);
}

let report;
try {
  report = buildReport({ lakeId: values.lake, speciesId: values.species ?? null, month });
} catch (err) {
  console.error(err.message);
  console.error(`Lakes: ${listLakes().map((lake) => lake.id).join(', ')}`);
  process.exit(1);
}

if (values.json) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

const line = (label, value) => console.log(`  ${label.padEnd(16)} ${value}`);

console.log(`\n${report.lake.name} — ${report.species?.name ?? 'all species'} — ${report.month.name}\n`);
line('Water (modeled)', `${report.water.estimatedSurfaceF} F surface`);
line('Pattern', report.status ? `${report.status.label} (${report.status.detail})` : '—');
line('Confidence', report.confidence);

console.log('\nStocking');
if (report.stocking.seasons.length) {
  for (const season of report.stocking.seasons) {
    console.log(`  ${season.label}${season.pounds ? ` — about ${season.pounds.toLocaleString()} lb/yr` : ''}`);
  }
} else {
  console.log('  no published season for this species');
}
for (const event of report.stocking.events) {
  console.log(
    `  ${event.date}  ${String(event.pounds ?? '').padStart(5)} lb  ${event.species}` +
      `${event.lakes?.length ? `  lakes ${event.lakes.join(', ')}` : ''}`,
  );
}

console.log('\nVerified catches');
if (!report.catches.length) console.log('  none published for this lake/species');
for (const record of report.catches) {
  console.log(
    `  ${record.weightDisplay.padEnd(12)} ${record.species.padEnd(16)} ${record.date ?? 'unknown'}  ` +
      `${record.angler ?? 'angler not named'}${record.recordEligible ? '' : '  (not record-eligible)'}`,
  );
  console.log(`      ${record.note}`);
}

console.log('\nDepth play');
for (const band of report.speciesDepth) console.log(`  ${band.band.padEnd(9)} ${band.use}`);
console.log(`  ${report.depth.note}`);

console.log('\nBaits');
for (const bait of report.baits) console.log(`  ${bait.name} — ${bait.when}`);

console.log('\nNotes');
for (const note of report.notes) console.log(`  - ${note}`);

console.log('\nCaveats');
for (const caveat of report.caveats) console.log(`  - ${caveat}`);

console.log('\nSources');
for (const source of report.sources) console.log(`  ${source.label}${source.url ? ` — ${source.url}` : ''}`);
console.log('');
