import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { refreshResearch } from '../server/lib/refresh.js';
import { fetchJson } from '../server/lib/adapters/http.js';
import { JsonStore } from '../server/lib/store.js';
import { addReports, normalizeReport, dedupeReports } from '../server/lib/reports.js';
import { emptyStore } from '../server/lib/store.js';

const openMeteo = JSON.parse(await readFile(new URL('./fixtures/open-meteo.json', import.meta.url), 'utf8'));
const inaturalist = JSON.parse(await readFile(new URL('./fixtures/inaturalist.json', import.meta.url), 'utf8'));

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
  };
}

async function tempStore() {
  const dir = await mkdtemp(join(tmpdir(), 'fish-finder-refresh-'));
  return new JsonStore(join(dir, 'store.json'));
}

test('refresh persists new items once, deduplicates the second run and caches responses', async () => {
  const store = await tempStore();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('api.open-meteo.com')) return jsonResponse(openMeteo);
    if (url.includes('api.inaturalist.org')) return jsonResponse(inaturalist);
    throw new Error(`Unexpected URL ${url}`);
  };
  const now = new Date('2026-12-28T12:00:00Z');
  const first = await refreshResearch({ store, lakeId: 'murray', since: '14d', fetchImpl, now, retryDelayMs: 0 });
  assert.equal(first.ok, true);
  assert.equal(first.counts.new, 7, '5 weather hours + 2 sightings');
  assert.equal(first.counts.duplicate, 0);
  assert.equal(first.counts.failed, 0);
  assert.equal(first.counts.skipped, 2, 'no USGS gauge or tide station for Murray');
  const saved = await store.read();
  assert.equal(saved.conditions.length, 5);
  assert.equal(saved.reports.length, 2);
  assert.equal(saved.conditions[0].source, 'open_meteo');
  assert.equal(saved.reports[0].source, 'inat');
  assert.equal(saved.reports[0].license, 'cc-by-nc');
  assert.ok(saved.sourceStatus.open_meteo.lastSuccess);
  assert.equal(saved.sourceStatus.open_meteo.lastError, null);
  assert.equal(first.registry.find((source) => source.id === 'reddit').enabled, false);

  const callsAfterFirst = calls.length;
  const second = await refreshResearch({ store, lakeId: 'murray', since: '14d', fetchImpl, now, retryDelayMs: 0 });
  assert.equal(second.counts.new, 0);
  assert.equal(second.counts.duplicate, 7);
  assert.equal(calls.length, callsAfterFirst, 'second run used the cache and did not refetch');
  const afterSecond = await store.read();
  assert.equal(afterSecond.conditions.length, 5);
  assert.equal(afterSecond.reports.length, 2);
  assert.equal(afterSecond.refreshRuns.length, 2);
});

test('a failed source keeps old data and is marked stale with its error', async () => {
  const store = await tempStore();
  let failInat = false;
  const fetchImpl = async (url) => {
    if (url.includes('api.open-meteo.com')) return jsonResponse(openMeteo);
    if (url.includes('api.inaturalist.org')) {
      if (failInat) return jsonResponse({ error: 'down' }, 503);
      return jsonResponse(inaturalist);
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  const now = new Date('2026-12-28T12:00:00Z');
  await refreshResearch({ store, lakeId: 'murray', fetchImpl, now, retryDelayMs: 0 });
  failInat = true;
  const later = new Date('2026-12-28T13:30:00Z');
  const result = await refreshResearch({ store, lakeId: 'murray', fetchImpl, now: later, retryDelayMs: 0, retries: 0, cacheTtlMs: 0 });
  assert.equal(result.ok, false);
  assert.equal(result.counts.failed, 1);
  assert.match(result.failures[0].error, /HTTP 503/);
  const saved = await store.read();
  assert.equal(saved.reports.length, 2, 'old reports are kept when the source fails');
  assert.match(saved.sourceStatus.inat.lastError, /HTTP 503/);
  assert.equal(saved.sourceStatus.inat.lastSuccess, now.toISOString());
  const inatStatus = result.sourceStatus.find((entry) => entry.id === 'inat');
  assert.equal(inatStatus.stale, true);
});

test('dry run reports counts without persisting or writing the store', async () => {
  const store = await tempStore();
  const fetchImpl = async (url) => {
    if (url.includes('api.open-meteo.com')) return jsonResponse(openMeteo);
    if (url.includes('api.inaturalist.org')) return jsonResponse(inaturalist);
    throw new Error(`Unexpected URL ${url}`);
  };
  const result = await refreshResearch({
    store,
    lakeId: 'murray',
    dryRun: true,
    fetchImpl,
    now: new Date('2026-12-28T12:00:00Z'),
    retryDelayMs: 0,
  });
  assert.equal(result.dryRun, true);
  assert.equal(result.counts.new, 7);
  const saved = await store.read();
  assert.equal(saved.conditions.length, 0);
  assert.equal(saved.reports.length, 0);
  assert.deepEqual(saved.refreshRuns, []);
});

test('overlapping refresh runs are prevented', async () => {
  const store = await tempStore();
  let calls = 0;
  const slowAdapter = {
    id: 'open_meteo',
    kind: 'conditions',
    supports: () => true,
    buildUrl: () => 'https://example.test/slow',
    parse: () => ({ conditions: [], reports: [] }),
  };
  const fetchImpl = async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 40));
    return jsonResponse({ ok: true });
  };
  const first = refreshResearch({ store, lakeId: 'murray', adapters: [slowAdapter], fetchImpl, retryDelayMs: 0 });
  const second = await refreshResearch({ store, lakeId: 'murray', adapters: [slowAdapter], fetchImpl, retryDelayMs: 0 });
  assert.equal(second.skipped, true);
  assert.match(second.reason, /already running/i);
  await first;
  assert.equal(calls, 1);
});

test('fetchJson retries rate limits and server errors with backoff', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls < 3) return jsonResponse({ error: 'busy' }, 503);
    return jsonResponse({ ok: true });
  };
  const result = await fetchJson('https://example.test/retry', {
    fetchImpl,
    retries: 2,
    retryDelayMs: 1,
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(calls, 3);

  let fatalCalls = 0;
  await assert.rejects(
    () =>
      fetchJson('https://example.test/fatal', {
        fetchImpl: async () => {
          fatalCalls += 1;
          return jsonResponse({ error: 'bad' }, 400);
        },
        retries: 3,
        retryDelayMs: 1,
      }),
    /HTTP 400/,
  );
  assert.equal(fatalCalls, 1, '4xx errors are not retried');
});

test('report deduplication uses URL and content hash', () => {
  const store = emptyStore();
  const report = normalizeReport({
    source: 'manual',
    url: 'https://example.test/same',
    waterBodyId: 'murray',
    speciesId: 'largemouth-bass',
    caughtDate: '2026-12-20',
    publishedDate: '2026-12-20',
  });
  const first = addReports(store, [report]);
  assert.equal(first.added.length, 1);
  const sameUrl = addReports(store, [{ ...report, caughtDate: '2026-12-21', publishedDate: '2026-12-21' }]);
  assert.equal(sameUrl.added.length, 0);
  assert.equal(sameUrl.duplicates.length, 1);
  const sameHash = normalizeReport({
    source: 'manual',
    url: 'https://example.test/different',
    waterBodyId: 'murray',
    speciesId: 'largemouth-bass',
    caughtDate: '2026-12-20',
    publishedDate: '2026-12-20',
    contentHash: report.contentHash,
  });
  assert.equal(dedupeReports([report, sameHash]).length, 1);
});
