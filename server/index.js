import { createServer as createHttpServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { forecastForLake } from './lib/lakeForecast.js';
import { DEFAULT_TZ } from './lib/tz.js';
import { featureFlags } from './lib/flags.js';
import { defaultStore } from './lib/store.js';
import { sourceRegistry, waterBodies } from './lib/registry.js';
import {
  addReports,
  extractReportFields,
  normalizeReport,
  queueReview,
  reportsFor,
} from './lib/reports.js';
import { refreshResearch, startScheduler } from './lib/refresh.js';
import { buildForecastV2 } from './lib/forecastV2.js';
import { addCatchEntry, listCatchLog, tuningReport } from './lib/catchLog.js';
import {
  buildReport,
  catchesFor,
  depthProfile,
  getLake,
  getSpecies,
  lakeSpecies,
  lakeSummary,
  listLakes,
  search,
  stockingEvents,
  stockingSeasons,
  LAKES,
} from './lib/research.js';

const WEB_ROOT = fileURLToPath(new URL('../web/', import.meta.url));
const PKG = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

function sendJson(res, status, body) {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, { ...JSON_HEADERS, 'Content-Length': Buffer.byteLength(payload) });
  res.end(payload);
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function num(value, fallback = null) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function forecastSite(params) {
  const lakeId = params.get('lake');
  if (lakeId) {
    const lake = getLake(lakeId);
    if (!lake) throw new HttpError(404, `Unknown lake: ${lakeId}`);
    return {
      lat: lake.coordinates.lat,
      lng: lake.coordinates.lng,
      lake,
      timeZone: params.get('tz') ?? DEFAULT_TZ,
    };
  }
  const lat = num(params.get('lat'));
  const lng = num(params.get('lng'));
  if (lat == null || lng == null) {
    throw new HttpError(400, 'Provide ?lake=<id>, or both ?lat= and ?lng=');
  }
  return { lat, lng, lake: null, timeZone: params.get('tz') ?? DEFAULT_TZ };
}

function lakeDetail(lake) {
  return {
    ...lakeSummary(lake),
    stockingSeasons: stockingSeasons(lake.id),
    stockingEvents: stockingEvents({ lakeId: lake.id }),
    speciesDetail: lakeSpecies(lake),
    depth: depthProfile(lake),
    catches: catchesFor({ lakeId: lake.id }),
    access: lake.access,
    notable: lake.notable,
    sources: lake.sources,
  };
}

function BodyError(message, status = 400) {
  const err = new HttpError(status, message);
  return err;
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 100_000) throw new BodyError('Request body too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new BodyError('Request body must be valid JSON');
  }
}

function adminCheck(req, env) {
  const token = env.FISH_FINDER_ADMIN_TOKEN;
  if (!token) {
    return { ok: false, status: 403, error: 'Admin actions need FISH_FINDER_ADMIN_TOKEN configured on the server.' };
  }
  const header = req.headers.authorization ?? '';
  if (header !== `Bearer ${token}`) return { ok: false, status: 401, error: 'Unauthorized' };
  return { ok: true };
}

function requireAdmin(req, env) {
  const result = adminCheck(req, env);
  if (!result.ok) throw new HttpError(result.status, result.error);
}

function requireFlag(flags, name) {
  if (!flags[name]) throw new HttpError(404, `Feature ${name} is disabled. Enable it with FISH_FINDER_FLAGS=${name}.`);
}

async function handleApi(req, res, url, context) {
  const { pathname } = url;
  const params = url.searchParams;
  const { store, env } = context;
  const flags = featureFlags(env);

  if (pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      name: PKG.name,
      version: PKG.version,
      node: process.version,
      uptimeSeconds: Math.round(process.uptime()),
      timeZone: DEFAULT_TZ,
      features: flags,
    });
  }

  if (pathname === '/api/lakes') {
    return sendJson(res, 200, { count: listLakes().length, lakes: listLakes() });
  }

  if (pathname === '/api/today') {
    const days = num(params.get('days'), 1);
    const startDate = params.get('date');
    let dateLabel = null;
    let weekday = null;
    const lakes = LAKES.map((lake) => {
      const body = forecastForLake({
        lat: lake.coordinates.lat,
        lng: lake.coordinates.lng,
        lake,
        days,
        startDate,
      });
      const day = body.days[0];
      dateLabel = day.date;
      weekday = day.weekday;
      const best = day.bestWindows[0] ?? null;
      return {
        lakeId: lake.id,
        name: lake.name,
        shortName: lake.shortName,
        score: day.rating.score,
        baseScore: day.rating.base ?? day.rating.score,
        adjustment: day.lake?.points ?? 0,
        label: day.rating.label,
        tone: day.rating.tone,
        bestWindow: best
          ? { label: best.label, fishRangeLabel: best.fishRangeLabel, inPrime: best.inPrime }
          : null,
        moon: day.moon,
        sun: { sunriseLabel: day.sun.sunriseLabel, sunsetLabel: day.sun.sunsetLabel },
        waterF: day.lake?.waterF ?? null,
        thermalPoints: day.lake?.thermal?.points ?? null,
        thermalDetail: day.lake?.thermal?.detail ?? null,
        stockingPoints: day.lake?.stocking?.points ?? 0,
        stockingNote: day.lake?.stocking?.note ?? null,
        access: day.lake?.access ?? null,
      };
    });
    lakes.sort((a, b) => b.score - a.score);
    return sendJson(res, 200, { date: dateLabel, weekday, count: lakes.length, lakes });
  }

  const lakeMatch = pathname.match(/^\/api\/lakes\/([^/]+)$/);
  if (lakeMatch) {
    const lake = getLake(decodeURIComponent(lakeMatch[1]));
    if (!lake) throw new HttpError(404, `Unknown lake: ${lakeMatch[1]}`);
    return sendJson(res, 200, { lake: lakeDetail(lake) });
  }

  if (pathname === '/api/forecast') {
    const site = forecastSite(params);
    const days = num(params.get('days'), 7);
    const body = forecastForLake({
      lat: site.lat,
      lng: site.lng,
      timeZone: site.timeZone,
      days,
      startDate: params.get('date'),
      lake: site.lake,
    });
    return sendJson(res, 200, body);
  }

  if (pathname === '/api/research') {
    const lakeId = params.get('lake');
    if (!lakeId) throw new HttpError(400, 'Provide ?lake=<id>');
    if (!getLake(lakeId)) throw new HttpError(404, `Unknown lake: ${lakeId}`);
    const speciesId = params.get('species');
    if (speciesId && !getSpecies(speciesId)) throw new HttpError(404, `Unknown species: ${speciesId}`);
    const month = num(params.get('month'), new Date().getMonth() + 1);
    if (month < 1 || month > 12) throw new HttpError(400, 'month must be 1-12');
    const body = buildReport({ lakeId, speciesId, month });
    return sendJson(res, 200, body);
  }

  if (pathname === '/api/stocking') {
    const lakeId = params.get('lake');
    if (lakeId && !getLake(lakeId)) throw new HttpError(404, `Unknown lake: ${lakeId}`);
    const month = num(params.get('month'), null);
    if (month != null && (month < 1 || month > 12)) throw new HttpError(400, 'month must be 1-12');
    const events = stockingEvents({
      lakeId,
      month,
      from: params.get('from'),
      to: params.get('to'),
    });
    return sendJson(res, 200, { count: events.length, events });
  }

  if (pathname === '/api/forecast/v2') {
    requireFlag(flags, 'forecast_v2');
    const lakeId = params.get('lake');
    if (!lakeId) throw new HttpError(400, 'Provide ?lake=<id>');
    const lake = getLake(lakeId);
    if (!lake) throw new HttpError(404, `Unknown lake: ${lakeId}`);
    const speciesId = params.get('species');
    if (speciesId && !getSpecies(speciesId)) throw new HttpError(404, `Unknown species: ${speciesId}`);
    const days = num(params.get('days'), 1);
    const snapshot = await store.read();
    const body = buildForecastV2({
      lake,
      speciesId,
      store: snapshot,
      days,
      startDate: params.get('date'),
      timeZone: params.get('tz') ?? DEFAULT_TZ,
    });
    return sendJson(res, 200, body);
  }

  if (pathname === '/api/sources') {
    requireFlag(flags, 'refresh_research');
    const snapshot = await store.read();
    const statuses = snapshot.sourceStatus ?? {};
    const sources = sourceRegistry(LAKES).map((source) => ({ ...source, ...(statuses[source.id] ?? {}) }));
    return sendJson(res, 200, {
      count: sources.length,
      sources,
      waterBodies: waterBodies(LAKES),
      lastRun: snapshot.refreshRuns?.[0] ?? null,
    });
  }

  if (pathname === '/api/reports') {
    requireFlag(flags, 'report_import');
    const lakeId = params.get('lake');
    if (lakeId && !getLake(lakeId)) throw new HttpError(404, `Unknown lake: ${lakeId}`);
    const speciesId = params.get('species');
    if (speciesId && !getSpecies(speciesId)) throw new HttpError(404, `Unknown species: ${speciesId}`);
    const snapshot = await store.read();
    const reports = reportsFor({
      store: snapshot,
      lakeId,
      speciesId,
      since: params.get('since') ?? null,
    });
    return sendJson(res, 200, { count: reports.length, reports });
  }

  if (pathname === '/api/catch-log') {
    requireFlag(flags, 'catch_log');
    const snapshot = await store.read();
    return sendJson(res, 200, {
      count: (snapshot.catchLog ?? []).length,
      entries: listCatchLog(snapshot),
      tuning: tuningReport(snapshot),
    });
  }

  if (pathname === '/api/tuning') {
    requireFlag(flags, 'catch_log');
    const snapshot = await store.read();
    return sendJson(res, 200, tuningReport(snapshot));
  }

  if (pathname === '/api/search') {
    const q = params.get('q') ?? '';
    return sendJson(res, 200, { query: q, ...search(q) });
  }

  throw new HttpError(404, `No API route for ${pathname}`);
}

const WRITE_PATHS = new Set(['/api/refresh', '/api/reports', '/api/reports/preview', '/api/catch-log']);

async function handlePost(req, res, url, context) {
  const { pathname } = url;
  const { store, env } = context;
  const flags = featureFlags(env);

  if (pathname === '/api/refresh') {
    requireFlag(flags, 'refresh_research');
    requireAdmin(req, env);
    const body = await readJsonBody(req);
    const lakeId = body.lake ?? 'all';
    if (lakeId !== 'all' && !getLake(lakeId)) throw new HttpError(404, `Unknown lake: ${lakeId}`);
    const result = await refreshResearch({
      store,
      lakeId,
      since: body.since ?? 14,
      dryRun: Boolean(body.dryRun),
      fetchImpl: context.fetchImpl,
      retryDelayMs: context.retryDelayMs ?? 0,
    });
    if (result.skipped) throw new HttpError(409, result.reason);
    return sendJson(res, 200, result);
  }

  if (pathname === '/api/reports/preview') {
    requireFlag(flags, 'report_import');
    requireAdmin(req, env);
    const body = await readJsonBody(req);
    if (!body.text && !body.url) throw new HttpError(400, 'Provide text or url');
    return sendJson(res, 200, extractReportFields({ text: body.text ?? '', url: body.url ?? null }));
  }

  if (pathname === '/api/reports') {
    requireFlag(flags, 'report_import');
    requireAdmin(req, env);
    const body = await readJsonBody(req);
    if (!body.text && !body.url && !body.fields) throw new HttpError(400, 'Provide text, url or fields');
    if (body.confirm !== true) throw new HttpError(400, 'Review the extracted fields first, then resend with confirm: true');
    const extracted = extractReportFields({ text: body.text ?? '', url: body.url ?? null });
    const candidate = normalizeReport({ ...extracted.fields, ...(body.fields ?? {}) });
    if (!candidate.url || !/^https?:\/\//.test(candidate.url)) {
      throw new HttpError(400, 'A report needs an http(s) source URL.');
    }
    if (!candidate.caughtDate && !candidate.publishedDate) {
      throw new HttpError(400, 'A report needs a caught or published date.');
    }
    const lake = candidate.waterBodyId ? getLake(candidate.waterBodyId) : null;
    const uncertainLake = !lake;
    if (uncertainLake) {
      const queued = await store.mutate((current) =>
        queueReview(current, { kind: 'report', fields: candidate, review: extracted.review }),
      );
      return sendJson(res, 202, { queued: true, review: queued, fields: candidate });
    }
    if (candidate.speciesId && !getSpecies(candidate.speciesId)) {
      throw new HttpError(400, `Unknown species: ${candidate.speciesId}`);
    }
    candidate.waterBodyId = lake.id;
    const result = await store.mutate((current) => addReports(current, [candidate]));
    if (result.added.length) {
      return sendJson(res, 201, { saved: true, report: result.added[0] });
    }
    return sendJson(res, 200, { saved: false, duplicate: true, report: result.duplicates[0] ?? candidate });
  }

  if (pathname === '/api/catch-log') {
    requireFlag(flags, 'catch_log');
    const body = await readJsonBody(req);
    const saved = await store.mutate((current) => {
      const entry = addCatchEntry(current, body);
      return { entry, tuning: tuningReport(current) };
    });
    return sendJson(res, 201, saved);
  }

  throw new HttpError(404, `No API route for ${pathname}`);
}

async function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const target = resolve(WEB_ROOT, rel);

  if (target !== WEB_ROOT.replace(/\/$/, '') && !target.startsWith(WEB_ROOT.endsWith(sep) ? WEB_ROOT : WEB_ROOT + sep)) {
    return sendJson(res, 403, { error: 'Forbidden' });
  }

  let body;
  let file = target;
  try {
    body = await readFile(file);
  } catch {
    file = resolve(WEB_ROOT, 'index.html');
    try {
      body = await readFile(file);
    } catch {
      return sendJson(res, 404, { error: 'Dashboard not built: web/index.html is missing' });
    }
  }

  const type = MIME[extname(file)] ?? 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': body.length,
    'Cache-Control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=300',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

export function createServer(options = {}) {
  const context = {
    store: options.store ?? defaultStore,
    env: options.env ?? process.env,
    fetchImpl: options.fetchImpl,
    retryDelayMs: options.retryDelayMs,
  };
  return createHttpServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendJson(res, 400, { error: 'Malformed URL' });
    }

    try {
      if (req.method === 'POST' && WRITE_PATHS.has(pathname)) {
        return await handlePost(req, res, url, context);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        return sendJson(res, 405, { error: `${req.method} not allowed` });
      }

      if (pathname.startsWith('/api/')) return await handleApi(req, res, url, context);
      return await serveStatic(req, res, pathname);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error('[fish-finder]', err);
      return sendJson(res, status, { error: err.message ?? 'Internal error' });
    }
  });
}

export function start({ port = Number(process.env.PORT ?? 3000), host = process.env.HOST ?? '127.0.0.1' } = {}) {
  const server = createServer();
  const scheduler = startScheduler();

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use on ${host}.`);
      console.error(`  Another app owns it — pick a free port:  PORT=${port + 1} npm start`);
    } else {
      console.error(`Could not start the server: ${err.message}`);
    }
    process.exitCode = 1;
  });

  server.on('close', () => scheduler?.stop?.());
  server.listen(port, host, () => {
    const addr = server.address();
    const shown = typeof addr === 'object' && addr ? `${addr.address}:${addr.port}` : String(port);
    console.log(`Trader Samz’ Fish Finder running at http://${shown}`);
    console.log('  API:  /api/lakes  /api/forecast?lake=murray  /api/research?lake=murray&species=largemouth-bass');
  });
  return server;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) start();
