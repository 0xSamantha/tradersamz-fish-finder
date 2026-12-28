#!/usr/bin/env node
import { refreshResearch } from '../server/lib/refresh.js';
import { defaultStore } from '../server/lib/store.js';
import { LAKES } from '../server/lib/research.js';

function parseArgs(argv) {
  const args = {
    lake: 'all',
    since: '14d',
    dryRun: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--lake') args.lake = argv[++i] ?? 'all';
    else if (arg === '--since') args.since = argv[++i] ?? '14d';
    else if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--json') args.json = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function usage() {
  console.log(`Usage: refresh-research [--lake <id|all>] [--since 14d] [--dry-run] [--json]

Lakes: ${LAKES.map((lake) => lake.id).join(', ')}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }
  const result = await refreshResearch({
    store: defaultStore,
    lakeId: args.lake,
    since: args.since,
    dryRun: args.dryRun,
  });
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(
    `refresh_research ${args.dryRun ? '(dry run) ' : ''}lake=${result.lakeId} since=${result.since}: ` +
      `${result.counts.new} new, ${result.counts.duplicate} duplicate, ${result.counts.failed} failed, ${result.counts.skipped} skipped`,
  );
  for (const failure of result.failures) {
    console.log(`  FAILED ${failure.source} ${failure.lakeId}: ${failure.error}`);
  }
  for (const status of result.sourceStatus) {
    console.log(`  ${status.id}: last success ${status.lastSuccess ?? 'never'}${status.lastError ? ` (last error: ${status.lastError})` : ''}${status.stale ? ' [stale]' : ''}`);
  }
}

main().catch((err) => {
  console.error(`refresh-research failed: ${err.message}`);
  process.exitCode = 1;
});
