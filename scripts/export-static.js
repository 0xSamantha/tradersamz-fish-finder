// Builds the static GitHub Pages bundle in _site/.
//
// Pages cannot run the Node API, so this script starts the real server on an
// ephemeral loopback port, crawls every endpoint the dashboard can request, and
// writes the JSON beside a copy of web/. web/app.js asks /api/* first and falls
// back to these files, so both hosts run the same client.

import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createServer } from '../server/index.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB = join(ROOT, 'web');
const SITE = join(ROOT, '_site');

const TZ = 'America/Los_Angeles';
const HORIZON_DAYS = Number(process.env.PAGES_FORECAST_DAYS ?? 14);
const FORECAST_DAYS = 7;

const todayIso = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });

function datesFrom(startIso, days) {
  const start = Date.parse(`${startIso}T12:00:00Z`);
  return Array.from({ length: days }, (_, i) =>
    new Date(start + i * 86_400_000).toISOString().slice(0, 10),
  );
}

async function writeJson(path, body) {
  const file = join(SITE, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(body, null, 2)}\n`);
}

async function main() {
  await rm(SITE, { recursive: true, force: true });
  await mkdir(SITE, { recursive: true });
  for (const file of [
    'index.html',
    'styles.css',
    'app.js',
    'icon.svg',
    'favicon.ico',
    'icon-192.png',
    'icon-512.png',
    'apple-touch-icon.png',
    'site.webmanifest',
  ]) {
    await cp(join(WEB, file), join(SITE, file));
  }

  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const get = async (path) => {
      const res = await fetch(`${base}${path}`, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`${path} -> ${res.status}`);
      return res.json();
    };

    const lakesBody = await get('/api/lakes');
    const lakeIds = lakesBody.lakes.map((lake) => lake.id);
    await writeJson('api/lakes.json', lakesBody);

    // Lake detail, plus the species ids the research tab can ask for.
    const speciesByLake = new Map();
    for (const id of lakeIds) {
      const detail = await get(`/api/lakes/${encodeURIComponent(id)}`);
      await writeJson(`api/lakes/${id}.json`, detail);

      const listed = [
        ...(detail.lake.speciesDetail?.verified ?? []),
        ...(detail.lake.speciesDetail?.unverified ?? []),
      ];
      const species = new Set();
      for (const entry of listed) {
        if (entry.species?.id) species.add(entry.species.id);
      }
      speciesByLake.set(id, [...species]);
    }

    // Today's rail plus a forecast for every day of the horizon. A daily Pages
    // run keeps the window full; today.json is the alias for the build date.
    const today = todayIso();
    const dates = datesFrom(today, HORIZON_DAYS);
    for (const date of dates) {
      const todayBody = await get(`/api/today?date=${date}`);
      await writeJson(`api/today/${date}.json`, todayBody);
      if (date === today) await writeJson('api/today.json', todayBody);

      for (const id of lakeIds) {
        const forecast = await get(
          `/api/forecast?lake=${encodeURIComponent(id)}&days=${FORECAST_DAYS}&date=${date}`,
        );
        await writeJson(`api/forecast/${id}/${date}.json`, forecast);
        if (date === today) await writeJson(`api/forecast/${id}.json`, forecast);
      }
    }

    // Research is deterministic per lake/month/species, so export every combo
    // the species and month selects can produce.
    for (const id of lakeIds) {
      for (let month = 1; month <= 12; month += 1) {
        await writeJson(`api/research/${id}/${month}/all.json`, await get(`/api/research?lake=${id}&month=${month}`));
        for (const species of speciesByLake.get(id)) {
          const report = await get(
            `/api/research?lake=${encodeURIComponent(id)}&month=${month}&species=${encodeURIComponent(species)}`,
          );
          await writeJson(`api/research/${id}/${month}/${species}.json`, report);
        }
      }
    }

    console.log(
      `Static site written to _site/ — ${lakeIds.length} lakes, ${dates.length} forecast days, ` +
        `${lakeIds.length * 12} research months.`,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((err) => {
  console.error(`Could not build the static site: ${err.message}`);
  process.exitCode = 1;
});
