// Zero-dependency HTTP server: JSON API plus the static dashboard in web/.
//
//   GET /api/health
//   GET /api/lakes
//   GET /api/lakes/:id
//   GET /api/forecast?lake=murray&days=7&date=2026-11-27
//   GET /api/forecast?lat=32.78&lng=-117.04
//   GET /api/research?lake=murray&species=largemouth-bass&month=6
//   GET /api/stocking?lake=santee&month=12
//   GET /api/search?q=topwater
//   GET /                          -> web/index.html

import { createServer as createHttpServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { forecastForLake } from './lib/lakeForecast.js';
import { DEFAULT_TZ } from './lib/tz.js';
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

/** Resolve ?lake= or ?lat=&lng= into a forecast site. */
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

function handleApi(req, res, url) {
  const { pathname } = url;
  const params = url.searchParams;

  if (pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      name: PKG.name,
      version: PKG.version,
      node: process.version,
      uptimeSeconds: Math.round(process.uptime()),
      timeZone: DEFAULT_TZ,
    });
  }

  if (pathname === '/api/lakes') {
    return sendJson(res, 200, { count: listLakes().length, lakes: listLakes() });
  }

  // One call for the sidebar: today's rating for every lake.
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

  if (pathname === '/api/search') {
    const q = params.get('q') ?? '';
    return sendJson(res, 200, { query: q, ...search(q) });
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
    // Single page app: unknown paths fall back to index.html.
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

export function createServer() {
  return createHttpServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendJson(res, 400, { error: 'Malformed URL' });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return sendJson(res, 405, { error: `${req.method} not allowed` });
    }

    try {
      if (pathname.startsWith('/api/')) return handleApi(req, res, url);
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

  // A busy port is the most likely thing to go wrong in a dev machine full of
  // other servers, so say which port and what to do instead of dumping a stack.
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use on ${host}.`);
      console.error(`  Another app owns it — pick a free port:  PORT=${port + 1} npm start`);
    } else {
      console.error(`Could not start the server: ${err.message}`);
    }
    process.exitCode = 1;
  });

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
