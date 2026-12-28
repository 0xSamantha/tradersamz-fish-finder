import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createServer } from '../server/index.js';
import { JsonStore } from '../server/lib/store.js';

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

async function startServer(options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'fish-finder-api-'));
  const store = options.store ?? new JsonStore(join(dir, 'store.json'));
  const server = createServer({ store, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base, store };
}

async function stopServer(server) {
  await new Promise((resolve) => server.close(resolve));
}

const fetchImpl = async (url) => {
  if (url.includes('api.open-meteo.com')) return jsonResponse(openMeteo);
  if (url.includes('api.inaturalist.org')) return jsonResponse(inaturalist);
  throw new Error(`Unexpected URL ${url}`);
};

const AUTH = { Authorization: 'Bearer secret' };

test('bite planner is on by default while admin and write features stay gated', async () => {
  const { server, base } = await startServer({ env: {} });
  try {
    const v2 = await fetch(`${base}/api/forecast/v2?lake=santee&species=rainbow-trout&date=2026-12-28`);
    assert.equal(v2.status, 200);
    const v2Body = await v2.json();
    assert.ok(v2Body.lure.softbaitColors.length > 0);
    assert.ok(v2Body.lure.colorSourceNotes);

    for (const path of ['/api/reports?lake=santee', '/api/catch-log', '/api/tuning', '/api/sources']) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 404, `${path} should be gated off`);
      const body = await res.json();
      assert.match(body.error, /disabled/);
    }
    for (const path of ['/api/refresh', '/api/reports', '/api/reports/preview', '/api/catch-log']) {
      const res = await fetch(`${base}${path}`, { method: 'POST', body: '{}' });
      assert.equal(res.status, 404, `POST ${path} should be gated off`);
    }
    const health = await fetch(`${base}/api/health`).then((res) => res.json());
    assert.equal(health.features.forecast_v2, true);
    assert.equal(health.features.refresh_research, false);
    assert.equal(health.features.report_import, false);
    assert.equal(health.features.catch_log, false);
  } finally {
    await stopServer(server);
  }
});

test('enabled server exposes v2 forecast, refresh, reports, sources and catch log', async () => {
  const { server, base, store } = await startServer({
    env: { FISH_FINDER_FLAGS: 'all', FISH_FINDER_ADMIN_TOKEN: 'secret' },
    fetchImpl,
    retryDelayMs: 0,
  });
  try {
    const health = await fetch(`${base}/api/health`).then((res) => res.json());
    assert.equal(health.features.forecast_v2, true);
    assert.equal(health.features.refresh_research, true);

    const legacy = await fetch(`${base}/api/forecast?lake=murray&date=2026-11-27`).then((res) => res.json());
    assert.equal(legacy.model, 'solunar-v1+lake-v1', 'existing forecast response is unchanged');

    const beforeRefresh = await fetch(`${base}/api/forecast/v2?lake=santee&species=rainbow-trout&date=2026-12-28`);
    assert.equal(beforeRefresh.status, 200);
    const v2 = await beforeRefresh.json();
    assert.equal(v2.lake.id, 'santee');
    assert.equal(v2.species.id, 'rainbow-trout');
    assert.equal(v2.days[0].hours.length, 24);
    assert.equal(v2.chart.rows.length >= 2, true);
    assert.equal(v2.chart.rows[0].hours.length, 24);
    assert.equal(v2.chart.rows[0].seasonal.months.length, 12);
    assert.ok(v2.chart.sunriseMin != null && v2.chart.sunsetMin != null);
    assert.ok(['high', 'medium', 'low'].includes(v2.confidence.level));
    assert.equal(v2.attribution, null, 'no weather attribution before weather data exists');
    assert.ok(v2.lure.lures.length > 0);
    assert.ok(v2.reports.length > 0);
    assert.ok(v2.reports.every((report) => report.source && report.url && (report.caughtDate || report.publishedDate)), 'every report has source, link and date');
    assert.ok(v2.chart.currentHour === null || (v2.chart.currentHour >= 0 && v2.chart.currentHour <= 23));
    assert.match(v2.chart.currentDate, /^\d{4}-\d{2}-\d{2}$/);

    const again = await fetch(`${base}/api/forecast/v2?lake=santee&species=rainbow-trout&date=2026-12-28`).then((res) => res.json());
    assert.equal(again.inputHash, v2.inputHash, 'input hash is stable without clock dependence');
    assert.deepEqual(again.days[0].hours.map((row) => row.score), v2.days[0].hours.map((row) => row.score));

    const badLake = await fetch(`${base}/api/forecast/v2?lake=nowhere`);
    assert.equal(badLake.status, 404);
    const missingLake = await fetch(`${base}/api/forecast/v2`);
    assert.equal(missingLake.status, 400);

    const unauth = await fetch(`${base}/api/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(unauth.status, 401);

    const dry = await fetch(`${base}/api/refresh`, {
      method: 'POST',
      headers: { ...AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify({ lake: 'santee', since: 14, dryRun: true }),
    });
    assert.equal(dry.status, 200);
    const dryBody = await dry.json();
    assert.equal(dryBody.counts.new, 7);
    assert.equal((await store.read()).conditions.length, 0, 'dry run does not persist');

    const firstRun = await fetch(`${base}/api/refresh`, {
      method: 'POST',
      headers: { ...AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify({ lake: 'santee', since: 14 }),
    });
    assert.equal(firstRun.status, 200);
    const firstBody = await firstRun.json();
    assert.equal(firstBody.counts.new, 7);
    assert.equal(firstBody.counts.failed, 0);
    assert.ok(firstBody.sourceStatus.every((entry) => 'lastSuccess' in entry && 'lastError' in entry));

    const secondRun = await fetch(`${base}/api/refresh`, {
      method: 'POST',
      headers: { ...AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify({ lake: 'santee', since: 14 }),
    }).then((res) => res.json());
    assert.equal(secondRun.counts.new, 0, 'running refresh twice creates no duplicates');
    assert.equal(secondRun.counts.duplicate, 7);

    const afterRefresh = await fetch(`${base}/api/forecast/v2?lake=santee&species=rainbow-trout&date=2026-12-28`).then((res) => res.json());
    assert.equal(afterRefresh.attribution, 'Weather data by Open-Meteo.com', 'attribution is shown when Open-Meteo data is used');
    assert.notEqual(afterRefresh.inputHash, v2.inputHash, 'stored weather inputs change the forecast hash');

    const sources = await fetch(`${base}/api/sources`).then((res) => res.json());
    assert.equal(sources.waterBodies.length, 8);
    assert.equal(sources.sources.find((source) => source.id === 'open_meteo').lastSuccess !== null, true);
    assert.equal(sources.lastRun.counts.new, 0);
    assert.equal(sources.lastRun.counts.duplicate, 7);

    const preview = await fetch(`${base}/api/reports/preview`, {
      method: 'POST',
      headers: { ...AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://example.test/lake-report',
        text: 'Caught a largemouth bass at Lake Murray on 2026-12-20 using a Texas rig',
      }),
    }).then((res) => res.json());
    assert.equal(preview.fields.waterBodyId, 'murray');
    assert.equal(preview.fields.speciesId, 'largemouth-bass');
    assert.equal(preview.fields.caughtDate, '2026-12-20');
    assert.equal(preview.fields.bait, null, 'unknown fields stay null');

    const save = await fetch(`${base}/api/reports`, {
      method: 'POST',
      headers: { ...AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://example.test/lake-report',
        text: 'Caught a largemouth bass at Lake Murray on 2026-12-20 using a Texas rig',
        fields: { ...preview.fields, waterBodyId: 'murray', speciesId: 'largemouth-bass', caughtDate: '2026-12-20' },
        confirm: true,
      }),
    });
    assert.equal(save.status, 201);
    const saved = await save.json();
    assert.equal(saved.saved, true);
    assert.equal(saved.report.source, 'manual');
    assert.equal(saved.report.url, 'https://example.test/lake-report');
    assert.equal(saved.report.caughtDate, '2026-12-20');
    assert.match(saved.report.summary, /^Reported Largemouth Bass at Lake Murray on 2026-12-20/);
    assert.ok(!saved.report.summary.includes('Caught a largemouth bass'), 'raw pasted article text is not copied');

    const duplicate = await fetch(`${base}/api/reports`, {
      method: 'POST',
      headers: { ...AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://example.test/lake-report',
        fields: preview.fields,
        confirm: true,
      }),
    });
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).duplicate, true);

    const uncertain = await fetch(`${base}/api/reports`, {
      method: 'POST',
      headers: { ...AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://example.test/mystery',
        text: 'Caught a bass on 2026-12-21 at the secret pond',
        confirm: true,
      }),
    });
    assert.equal(uncertain.status, 202);
    assert.equal((await uncertain.json()).queued, true);
    assert.equal((await store.read()).reviewQueue.length, 1, 'uncertain lake matches go to review');

    const noUrl = await fetch(`${base}/api/reports`, {
      method: 'POST',
      headers: { ...AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Caught a bass at Lake Murray on 2026-12-20', confirm: true }),
    });
    assert.equal(noUrl.status, 400);

    const reports = await fetch(`${base}/api/reports?lake=murray`).then((res) => res.json());
    assert.ok(reports.reports.some((report) => report.url === 'https://example.test/lake-report'));
    assert.ok(reports.reports.every((report) => report.source && report.url && (report.caughtDate || report.publishedDate)));

    const unauthReport = await fetch(`${base}/api/reports/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'test' }),
    });
    assert.equal(unauthReport.status, 401);

    const logEntry = await fetch(`${base}/api/catch-log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lakeId: 'murray',
        speciesId: 'largemouth-bass',
        date: '2026-12-27',
        caught: true,
        lure: 'Jig',
        spot: 'secret point',
        scorePredicted: 72,
      }),
    });
    assert.equal(logEntry.status, 201);
    const logged = await logEntry.json();
    assert.equal(logged.entry.spotRedacted, true);
    assert.equal('spot' in logged.entry, false);
    assert.equal(logged.tuning.samples, 1);

    const log = await fetch(`${base}/api/catch-log`).then((res) => res.json());
    assert.equal(log.count, 1);
    assert.equal('spot' in log.entries[0], false);
    const tuning = await fetch(`${base}/api/tuning`).then((res) => res.json());
    assert.equal(tuning.catches, 1);
  } finally {
    await stopServer(server);
  }
});

test('admin routes report missing token configuration', async () => {
  const { server, base } = await startServer({ env: { FISH_FINDER_FLAGS: 'refresh_research' }, fetchImpl });
  try {
    const res = await fetch(`${base}/api/refresh`, { method: 'POST', body: '{}' });
    assert.equal(res.status, 403);
    assert.match((await res.json()).error, /FISH_FINDER_ADMIN_TOKEN/);
  } finally {
    await stopServer(server);
  }
});
