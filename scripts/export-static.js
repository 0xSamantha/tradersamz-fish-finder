import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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

  const [html, css, js] = await Promise.all([
    readFile(join(WEB, 'index.html'), 'utf8'),
    readFile(join(WEB, 'styles.css')),
    readFile(join(WEB, 'app.js')),
  ]);
  const version = createHash('sha256').update(css).update(js).digest('hex').slice(0, 8);
  await writeFile(
    join(SITE, 'index.html'),
    html
      .replace('./styles.css', `./styles.css?v=${version}`)
      .replace('./app.js', `./app.js?v=${version}`),
  );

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
    await writeJson('api/health.json', await get('/api/health'));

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
      await writeJson(`api/v2/${id}/all.json`, await get(`/api/forecast/v2?lake=${encodeURIComponent(id)}`));
      for (const speciesId of speciesByLake.get(id)) {
        await writeJson(
          `api/v2/${id}/${speciesId}.json`,
          await get(`/api/forecast/v2?lake=${encodeURIComponent(id)}&species=${encodeURIComponent(speciesId)}`),
        );
      }
    }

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
