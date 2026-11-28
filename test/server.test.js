import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';

import { createServer } from '../server/index.js';

let server;
let base;

before(async () => {
  server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const get = (path, init) => fetch(`${base}${path}`, init);
const json = async (path, init) => {
  const res = await get(path, init);
  const body = await res.json();
  return { res, body };
};

test('health endpoint reports the app and runtime', async () => {
  const { res, body } = await json('/api/health');
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.name, 'tradersamz-fish-finder');
  assert.match(body.node, /^v\d+/);
  assert.equal(body.timeZone, 'America/Los_Angeles');
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('lakes endpoint returns all eight with stats', async () => {
  const { res, body } = await json('/api/lakes');
  assert.equal(res.status, 200);
  assert.equal(body.count, 8);
  assert.equal(body.lakes.length, 8);
  assert.ok(body.lakes.every((lake) => lake.id && lake.stats && lake.coordinates));
  assert.equal(body.lakes.find((lake) => lake.id === 'murray').stats.surfaceAcres, 171.1);
  assert.equal(body.lakes.find((lake) => lake.id === 'sweetwater').stats.surfaceAcres, 936);
});

test('Sweetwater detail carries its Friday-Monday gate and depth character', async () => {
  const { res, body } = await json('/api/lakes/sweetwater');
  assert.equal(res.status, 200);
  const lake = body.lake;
  assert.equal(lake.name, 'Sweetwater Reservoir');
  assert.deepEqual(lake.fishingDays, ['Fri', 'Sat', 'Sun', 'Mon']);
  assert.match(lake.depth.character, /27,689 acre-feet/);
  assert.equal(lake.depth.verified, true);
  assert.equal(lake.depth.meanDepthFt, 30);
  assert.equal(lake.speciesDetail.verified.length, 5);
  assert.equal(lake.stockingSeasons.length, 0);
});

test('lake detail adds depth bands, access rules and sources', async () => {
  const { res, body } = await json('/api/lakes/loveland');
  assert.equal(res.status, 200);
  const lake = body.lake;
  assert.equal(lake.id, 'loveland');
  assert.equal(lake.stats.surfaceAcres, 454);
  assert.ok(lake.depth.bands.length >= 3);
  assert.ok(lake.access.boats.includes('No boats'), 'Loveland is shoreline only');
  assert.ok(lake.access.rules.some((rule) => rule.includes('No live freshwater bait')));
  assert.ok(lake.sources.length >= 2);
  assert.ok(Array.isArray(lake.catches));
  assert.ok(
    lake.speciesDetail.verified.length + lake.speciesDetail.unverified.length > 0,
    'Loveland has angler-reported species even though none are operator-confirmed',
  );
  assert.ok(lake.speciesDetail.unverified.length > 0);
});

test('unknown lake ids are a 404 with a readable message', async () => {
  const { res, body } = await json('/api/lakes/el-capitan');
  assert.equal(res.status, 404);
  assert.match(body.error, /Unknown lake/);
});

test('forecast endpoint returns a seven day window for a lake', async () => {
  const { res, body } = await json('/api/forecast?lake=murray&days=7&date=2026-11-27');
  assert.equal(res.status, 200);
  assert.equal(body.lake.id, 'murray');
  assert.equal(body.range.days, 7);
  assert.equal(body.days[0].date, '2026-11-27');
  assert.ok(body.bestDay.score >= 1);
  assert.ok(body.nextPhases.fullMoon.date);
  assert.equal(body.days[0].hourly.length, 24);
  assert.ok(body.days[0].periods.length >= 2);
  assert.ok(body.modelNotes.length >= 4);
  assert.equal(body.model, 'solunar-v1+lake-v1');
  assert.equal(body.lakeSetup.id, 'murray');
  assert.ok(body.days[0].rating.base <= body.days[0].rating.score);
});

test('forecast works from raw coordinates and clamps days', async () => {
  const { res, body } = await json('/api/forecast?lat=32.78&lng=-117.04&days=99&date=2026-11-27');
  assert.equal(res.status, 200);
  assert.equal(body.lake, null);
  assert.equal(body.days.length, 30);
});

test('forecast without a location is a 400', async () => {
  const { res, body } = await json('/api/forecast');
  assert.equal(res.status, 400);
  assert.match(body.error, /lake=<id>/);
});

test('today endpoint rates every lake and sorts best first', async () => {
  const { res, body } = await json('/api/today?date=2026-11-27');
  assert.equal(res.status, 200);
  assert.equal(body.count, 8);
  assert.equal(body.lakes.length, 8);
  for (const row of body.lakes) {
    assert.ok(row.score >= 0 && row.score <= 100);
    assert.ok(row.tone);
    assert.ok(row.moon.emoji);
    assert.ok(row.bestWindow);
    assert.equal(typeof row.waterF, 'number');
    assert.equal(typeof row.adjustment, 'number');
    assert.equal(row.score, Math.min(99, Math.max(5, row.baseScore + row.adjustment)));
  }
  const scores = body.lakes.map((row) => row.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  assert.equal(body.date, '2026-11-27');

  // The whole point of the lake layer: the eight rows are not one number.
  assert.ok(new Set(scores).size > 1, 'lakes must not share an identical score');

  // Sweetwater's gate is published, so the row says whether it is open.
  const sweetwater = body.lakes.find((row) => row.lakeId === 'sweetwater');
  assert.equal(sweetwater.access.known, true);
  assert.equal(sweetwater.access.open, true, '27 November 2026 is a Friday');
  const jennings = body.lakes.find((row) => row.lakeId === 'jennings');
  assert.equal(jennings.access.open, true);
  const murray = body.lakes.find((row) => row.lakeId === 'murray');
  assert.equal(murray.access.open, null);
});

test('research endpoint returns the sourced catch report', async () => {
  const { res, body } = await json('/api/research?lake=jennings&species=blue-catfish&month=1');
  assert.equal(res.status, 200);
  assert.equal(body.lake.id, 'jennings');
  assert.equal(body.catches.length, 2);
  assert.ok(body.status.label.length > 0);
  assert.ok(body.caveats.length >= 2);
  assert.ok(body.sources.length >= 2);
});

test('research validates its inputs', async () => {
  const missing = await json('/api/research');
  assert.equal(missing.res.status, 400);

  const badMonth = await json('/api/research?lake=murray&month=13');
  assert.equal(badMonth.res.status, 400);

  const badLake = await json('/api/research?lake=nowhere');
  assert.equal(badLake.res.status, 404);

  const badSpecies = await json('/api/research?lake=murray&species=megalodon');
  assert.equal(badSpecies.res.status, 404);
  assert.match(badSpecies.body.error, /Unknown species/);
});

test('stocking endpoint filters the published calendar', async () => {
  const { res, body } = await json('/api/stocking?lake=santee&month=11');
  assert.equal(res.status, 200);
  assert.ok(body.count >= 1);
  for (const event of body.events) {
    assert.equal(event.lakeId, 'santee');
    assert.equal(Number(event.date.slice(5, 7)), 11);
  }

  const all = await json('/api/stocking');
  assert.ok(all.body.count >= 20);

  const bad = await json('/api/stocking?lake=nope');
  assert.equal(bad.res.status, 404);
});

test('search endpoint finds species by bait name', async () => {
  const { res, body } = await json('/api/search?q=topwater');
  assert.equal(res.status, 200);
  assert.ok(body.species.some((entry) => entry.id === 'largemouth-bass'));
  assert.deepEqual(body.lakes, []);
});

test('the dashboard is served from web/', async () => {
  const res = await get('/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /Trader Samz’ Fish Finder/);
  assert.match(html, /app\.js/);

  const css = await get('/styles.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);

  const js = await get('/app.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
});

test('unknown paths fall back to the single page app', async () => {
  const res = await get('/lake/murray');
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Trader Samz’ Fish Finder/);
});

test('path traversal is refused', async () => {
  // Encoded slashes survive URL normalisation, decode to "..", and must be
  // rejected by the static-file guard.
  for (const path of ['/%2f..%2fpackage.json', '/..%2fpackage.json', '/%2e%2e%2fpackage.json']) {
    const res = await get(path);
    assert.equal(res.status, 403, `${path} -> ${res.status}`);
    assert.ok(!(await res.text()).includes('"scripts"'), `${path} leaked package.json`);
  }

  // A plain ../ is normalised away by the URL parser, so it becomes an SPA
  // route - which must still not serve the repo file.
  const normalised = await get('/../package.json');
  assert.ok(!(await normalised.text()).includes('"scripts"'));
});

test('only GET and HEAD are allowed', async () => {
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const res = await get('/api/lakes', { method });
    assert.equal(res.status, 405, `${method} should be 405`);
    assert.equal(res.headers.get('allow'), 'GET, HEAD');
  }
});

test('HEAD returns headers without a body', async () => {
  const res = await get('/api/lakes', { method: 'HEAD' });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.equal(text, '');
});

test('a busy port prints a hint instead of an EADDRINUSE stack', async () => {
  // Port 3000 is the default and shared machines are full of dev servers, so
  // start() has to say which port is taken and how to move — not crash opaquely.
  const blocker = createNetServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const { port } = blocker.address();

  const entry = new URL('../server/index.js', import.meta.url).href;
  const script = `const m = await import(${JSON.stringify(entry)}); m.start({ port: ${port}, host: '127.0.0.1' });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  await new Promise((resolve) => blocker.close(resolve));

  assert.equal(code, 1, 'a failed listen must exit non-zero');
  assert.match(stderr, new RegExp(`Port ${port} is already in use`));
  assert.match(stderr, new RegExp(`PORT=${port + 1} npm start`));
  assert.doesNotMatch(stderr, /node:internal|Emitted 'error' event/);
});
