import { ADAPTERS } from './adapters/index.js';
import { fetchJson } from './adapters/http.js';
import { LAKES, getLake, getSpecies } from './research.js';
import { sourceRegistry, waterBodies } from './registry.js';
import { normalizeReport } from './reports.js';
import { defaultStore } from './store.js';

const MS_PER_DAY = 86400000;

let running = false;

function parseDays(since) {
  if (since == null || since === '') return 14;
  const text = String(since).trim();
  if (/^\d+$/.test(text)) return Number(text);
  const match = text.match(/^(\d+)d$/i);
  if (match) return Number(match[1]);
  return 14;
}

export function sinceIsoDate(sinceDays, now = new Date()) {
  const days = parseDays(sinceDays);
  return new Date(now.getTime() - days * MS_PER_DAY).toISOString().slice(0, 10);
}

function sourceStatusFor(store, source, now) {
  const status = store.sourceStatus?.[source.id] ?? {};
  const lastSuccess = status.lastSuccess ?? source.lastSuccess ?? null;
  const lastError = status.lastError ?? source.lastError ?? null;
  const intervalHours = source.refreshInterval === 'hourly' ? 1 : 24;
  const ageHours = lastSuccess ? (now.getTime() - Date.parse(lastSuccess)) / 3600000 : Infinity;
  return {
    id: source.id,
    name: source.name,
    url: source.url,
    method: source.method,
    termsStatus: source.termsStatus,
    refreshInterval: source.refreshInterval,
    enabled: source.enabled,
    lastSuccess,
    lastError,
    lastAttempt: status.lastAttempt ?? null,
    stale: !lastSuccess || ageHours > intervalHours * 2 || Boolean(lastError),
  };
}

function selectedLakes(lakeId) {
  if (!lakeId || lakeId === 'all') return LAKES;
  const lake = getLake(lakeId);
  if (!lake) throw new Error(`Unknown lake: ${lakeId}`);
  return [lake];
}

function filterSince(items, dateField, sinceIso) {
  if (!sinceIso) return items;
  return items.filter((item) => {
    const value = item[dateField];
    return !value || String(value).slice(0, 10) >= sinceIso;
  });
}

async function processRefresh(store, options) {
  const {
    lakeId = 'all',
    since = 14,
    dryRun = false,
    adapters = ADAPTERS,
    sources = sourceRegistry(LAKES),
    fetchImpl,
    now = new Date(),
    cacheTtlMs = 30 * 60 * 1000,
    retryDelayMs = 500,
    retries = 2,
  } = options;

  const sinceIso = sinceIsoDate(since, now);
  const lakes = selectedLakes(lakeId);
  const sourcesById = new Map(sources.map((source) => [source.id, source]));
  const counts = { new: 0, duplicate: 0, failed: 0, skipped: 0 };
  const items = [];
  const failures = [];
  const touchedSources = new Set();

  const knownConditionIds = new Set(
    (store.conditions ?? []).map((entry) => `${entry.source}|${entry.waterBodyId}|${entry.timestamp}`),
  );
  const knownReportUrls = new Set((store.reports ?? []).map((entry) => entry.url).filter(Boolean));
  const knownReportHashes = new Set((store.reports ?? []).map((entry) => entry.contentHash).filter(Boolean));

  for (const lake of lakes) {
    for (const adapter of adapters) {
      const source = sourcesById.get(adapter.id);
      if (source && source.enabled === false) {
        counts.skipped += 1;
        items.push({ lakeId: lake.id, source: adapter.id, status: 'skipped', reason: 'source disabled' });
        continue;
      }
      if (!adapter.supports(lake)) {
        counts.skipped += 1;
        items.push({ lakeId: lake.id, source: adapter.id, status: 'skipped', reason: 'unsupported for this water' });
        continue;
      }

      const url = adapter.buildUrl(lake, {
        since: adapter.kind === 'conditions' ? sinceIso : undefined,
        now,
        speciesNames: adapter.id === 'inat' ? lake.species : undefined,
      });
      touchedSources.add(adapter.id);
      const status = (store.sourceStatus[adapter.id] ??= {
        lastSuccess: null,
        lastError: null,
        lastAttempt: null,
      });
      status.lastAttempt = now.toISOString();

      try {
        let payload;
        const cached = store.cache?.[url];
        if (cached && now.getTime() - Date.parse(cached.fetchedAt) < cacheTtlMs) {
          payload = cached.payload;
        } else {
          payload = await fetchJson(url, {
            fetchImpl,
            retries,
            retryDelayMs,
            now: () => now.getTime(),
          });
          if (!dryRun) store.cache[url] = { fetchedAt: now.toISOString(), payload };
        }

        const speciesForLake = [...(lake.species ?? []), ...(lake.speciesUnverified ?? [])]
          .map((name) => getSpecies(name))
          .filter(Boolean);
        const parsed = adapter.parse(payload, lake, { species: speciesForLake });
        let newItems = 0;
        let duplicates = 0;

        for (const condition of parsed.conditions ?? []) {
          const key = `${condition.source}|${condition.waterBodyId}|${condition.timestamp}`;
          if (knownConditionIds.has(key)) {
            duplicates += 1;
            counts.duplicate += 1;
          } else {
            knownConditionIds.add(key);
            newItems += 1;
            counts.new += 1;
            if (!dryRun) store.conditions.push({ ...condition, id: key });
          }
        }

        const reportCandidates = filterSince(
          (parsed.reports ?? []).map(normalizeReport).filter(Boolean),
          'caughtDate',
          sinceIso,
        );
        if (reportCandidates.length) {
          for (const report of reportCandidates) {
            if (
              (report.url && knownReportUrls.has(report.url)) ||
              (report.contentHash && knownReportHashes.has(report.contentHash))
            ) {
              duplicates += 1;
              counts.duplicate += 1;
            } else {
              if (report.url) knownReportUrls.add(report.url);
              if (report.contentHash) knownReportHashes.add(report.contentHash);
              newItems += 1;
              counts.new += 1;
              if (!dryRun) store.reports.push({ ...report, importedAt: now.toISOString() });
            }
          }
        }

        if (!dryRun) {
          status.lastSuccess = now.toISOString();
          status.lastError = null;
        }
        items.push({ lakeId: lake.id, source: adapter.id, status: 'ok', newItems, duplicates });
      } catch (err) {
        counts.failed += 1;
        const message = err?.message ?? String(err);
        failures.push({ lakeId: lake.id, source: adapter.id, error: message });
        if (!dryRun) status.lastError = message;
        items.push({ lakeId: lake.id, source: adapter.id, status: 'failed', error: message });
      }
    }
  }

  const sourceStatus = sources
    .filter((source) => sourcesById.has(source.id))
    .map((source) => sourceStatusFor(store, source, now));

  return {
    ok: counts.failed === 0,
    dryRun,
    lakeId: lakeId ?? 'all',
    since: sinceIso,
    startedAt: now.toISOString(),
    counts,
    failures,
    items,
    sourceStatus: sourceStatus.filter((status) => touchedSources.has(status.id) || status.enabled),
    lakeIds: lakes.map((lake) => lake.id),
    registry: sourceRegistry(LAKES),
    waterBodies: waterBodies(LAKES),
  };
}

export async function refreshResearch(options = {}) {
  if (running) return { skipped: true, reason: 'A refresh is already running.' };
  running = true;
  try {
    const { store = defaultStore, dryRun = false, now = new Date() } = options;
    if (dryRun) {
      const snapshot = await store.read();
      return await processRefresh(snapshot, { ...options, dryRun: true, now });
    }
    return await store.mutate(async (current) => {
      const result = await processRefresh(current, { ...options, dryRun: false, now });
      current.refreshRuns = [
        {
          startedAt: result.startedAt,
          lakeId: result.lakeId,
          since: result.since,
          counts: result.counts,
          failures: result.failures,
        },
        ...(current.refreshRuns ?? []),
      ].slice(0, 20);
      return result;
    });
  } finally {
    running = false;
  }
}

export function nextRunAt({ lastRun = null, interval = 'daily', now = new Date() } = {}) {
  const ms = interval === 'hourly' ? 3600000 : MS_PER_DAY;
  const base = lastRun ? new Date(lastRun).getTime() : now.getTime();
  return new Date(base + ms).toISOString();
}

export function startScheduler({ store = defaultStore, env = process.env, log = console.log } = {}) {
  if (env.FISH_FINDER_SCHEDULE !== '1') return null;
  const conditionsAdapters = ADAPTERS.filter((adapter) => adapter.kind === 'conditions');
  const reportAdapters = ADAPTERS.filter((adapter) => adapter.kind === 'reports');
  const hourly = setInterval(() => {
    refreshResearch({ store, adapters: conditionsAdapters, since: 1 }).catch((err) => log(`[refresh] conditions failed: ${err.message}`));
  }, 3600000);
  const daily = setInterval(() => {
    refreshResearch({ store, adapters: reportAdapters, since: 14 }).catch((err) => log(`[refresh] reports failed: ${err.message}`));
  }, 86400000);
  hourly.unref?.();
  daily.unref?.();
  log('[refresh] scheduler enabled: conditions hourly, reports daily');
  return { hourly, daily, stop: () => { clearInterval(hourly); clearInterval(daily); } };
}
