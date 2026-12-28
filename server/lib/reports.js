import { createHash } from 'node:crypto';

import { CATCHES, LAKES, SPECIES, STOCKING_EVENTS, getLake, getSpecies } from './research.js';

export function contentHash(parts) {
  const text = Array.isArray(parts) ? parts.join('|') : String(parts ?? '');
  return createHash('sha256').update(text).digest('hex');
}

export function normalizeDate(value) {
  if (!value) return null;
  const text = String(value).trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

export function normalizeReport(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw.source ?? 'manual';
  const url = typeof raw.url === 'string' && raw.url.trim() ? raw.url.trim() : null;
  const waterBodyId = raw.waterBodyId ?? raw.lakeId ?? null;
  const caughtDate = normalizeDate(raw.caughtDate ?? raw.date ?? null);
  const publishedDate = normalizeDate(raw.publishedDate ?? raw.date ?? null);
  const report = {
    id: raw.id ?? null,
    source,
    url,
    waterBodyId,
    speciesId: raw.speciesId ?? null,
    species: raw.species ?? null,
    kind: raw.kind ?? 'report',
    caughtDate,
    publishedDate,
    lure: raw.lure ?? null,
    color: raw.color ?? null,
    bait: raw.bait ?? null,
    depthFt: Number.isFinite(raw.depthFt) ? raw.depthFt : null,
    confidence: raw.confidence ?? null,
    license: raw.license ?? null,
    summary: raw.summary ?? null,
    contentHash:
      raw.contentHash ??
      contentHash([
        source,
        url ?? '',
        waterBodyId ?? '',
        raw.speciesId ?? raw.species ?? '',
        caughtDate ?? '',
        raw.lure ?? '',
        raw.bait ?? '',
      ]),
    importedAt: raw.importedAt ?? null,
  };
  return report;
}

export function seedReports() {
  const catches = CATCHES.map((record) =>
    normalizeReport({
      id: `catch-${record.id}`,
      source: record.source?.label ?? 'catch-record',
      url: record.source?.url ?? null,
      waterBodyId: record.lakeId,
      speciesId: record.speciesId,
      species: record.species,
      kind: 'catch',
      caughtDate: record.date,
      publishedDate: record.date,
      confidence: record.datePrecision === 'day' ? 'high' : 'medium',
      summary: record.note ?? null,
      contentHash: contentHash([record.source?.url, record.lakeId, record.speciesId, record.date, record.weightDisplay]),
    }),
  );
  const stocking = STOCKING_EVENTS.map((event) => {
    const lake = getLake(event.lakeId);
    const species = getSpecies(event.speciesId);
    return normalizeReport({
      id: `stocking-${event.date}-${event.lakeId}-${event.speciesId}`,
      source: lake?.agency ?? 'stocking-calendar',
      url: lake?.website ?? null,
      waterBodyId: event.lakeId,
      speciesId: event.speciesId,
      species: event.species ?? species?.name ?? null,
      kind: 'stocking',
      caughtDate: event.date,
      publishedDate: event.date,
      confidence: 'high',
      summary: event.note ?? `Stocked ${event.pounds ? `${event.pounds} lb ` : ''}on ${event.date}.`,
      contentHash: contentHash(['stocking', event.date, event.lakeId, event.speciesId, event.pounds, (event.lakes ?? []).join(',')]),
    });
  });
  return [...catches, ...stocking];
}

export function dedupeReports(reports) {
  const seenUrls = new Set();
  const seenHashes = new Set();
  const out = [];
  for (const report of reports) {
    if (!report) continue;
    if (report.url && seenUrls.has(report.url)) continue;
    if (report.contentHash && seenHashes.has(report.contentHash)) continue;
    if (report.url) seenUrls.add(report.url);
    if (report.contentHash) seenHashes.add(report.contentHash);
    out.push(report);
  }
  return out;
}

export function allReports(store) {
  const stored = (store?.reports ?? []).map(normalizeReport).filter(Boolean);
  return dedupeReports([...stored, ...seedReports()]);
}

export function reportsFor({ store, lakeId = null, speciesId = null, since = null } = {}) {
  return allReports(store).filter((report) => {
    if (lakeId && report.waterBodyId !== lakeId) return false;
    if (speciesId && report.speciesId !== speciesId) return false;
    const date = report.caughtDate ?? report.publishedDate;
    if (since && (!date || date < since)) return false;
    return true;
  });
}

export function addReports(store, incoming, { now = new Date() } = {}) {
  const existing = allReports(store);
  const urls = new Set(existing.map((report) => report.url).filter(Boolean));
  const hashes = new Set(existing.map((report) => report.contentHash).filter(Boolean));
  const added = [];
  const duplicates = [];
  const normalized = incoming.map(normalizeReport).filter(Boolean);
  for (const report of normalized) {
    if ((report.url && urls.has(report.url)) || (report.contentHash && hashes.has(report.contentHash))) {
      duplicates.push(report);
      continue;
    }
    if (store.reports.some((entry) => (report.url && entry.url === report.url) || entry.contentHash === report.contentHash)) {
      duplicates.push(report);
      continue;
    }
    const stamped = { ...report, importedAt: report.importedAt ?? now.toISOString() };
    store.reports.push(stamped);
    if (report.url) urls.add(report.url);
    if (report.contentHash) hashes.add(report.contentHash);
    added.push(stamped);
  }
  return { added, duplicates };
}

function lakeMatch(text) {
  const lower = String(text ?? '').toLowerCase();
  const matches = LAKES.filter((lake) =>
    [lake.name, lake.shortName, lake.id].some((name) => lower.includes(String(name).toLowerCase())),
  );
  if (matches.length === 1) return { lake: matches[0], uncertain: false };
  if (matches.length > 1) return { lake: null, uncertain: true, candidates: matches.map((lake) => lake.id) };
  return { lake: null, uncertain: true, candidates: [] };
}

function speciesMatch(text) {
  const lower = String(text ?? '').toLowerCase();
  const matches = SPECIES.filter((species) =>
    [species.name, species.id.replace(/-/g, ' '), ...species.aliases].some((name) =>
      lower.includes(String(name).toLowerCase()),
    ),
  );
  return matches.length === 1 ? matches[0] : null;
}

function firstMatch(text, regex) {
  const match = text.match(regex);
  return match ? match[1].trim() : null;
}

export function extractReportFields({ text = '', url = null } = {}) {
  const body = String(text ?? '');
  const embeddedUrl = body.match(/https?:\/\/[^\s)]+/)?.[0] ?? null;
  const sourceUrl = url ?? embeddedUrl;
  const lake = lakeMatch(body);
  const species = speciesMatch(body);
  const date =
    normalizeDate(firstMatch(body, /\b(20\d{2}-\d{2}-\d{2})\b/)) ??
    normalizeDate(firstMatch(body, /\b(?:on|date[:\s]+)\s*([A-Z][a-z]+ \d{1,2},? \d{4})/));
  const lure = firstMatch(body, /\b(?:lure|caught on|using)[:\s]+([^.,\n]{2,40})/i);
  const color = firstMatch(body, /\bcolor[:\s]+([^.,\n]{2,30})/i);
  const bait = firstMatch(body, /\bbait[:\s]+([^.,\n]{2,40})/i);
  const depthRaw = firstMatch(body, /\b(\d{1,3})\s*(?:ft|feet)\b/i);
  const depthFt = depthRaw ? Number(depthRaw) : null;
  const summaryParts = [
    `Reported${species ? ` ${species.name}` : ''} at ${lake.lake?.name ?? 'an unconfirmed water body'}${date ? ` on ${date}` : ''}.`,
  ];
  if (lure) summaryParts.push(`Lure: ${lure}.`);
  if (color) summaryParts.push(`Color: ${color}.`);
  if (bait) summaryParts.push(`Bait: ${bait}.`);
  if (Number.isFinite(depthFt)) summaryParts.push(`Depth: ${depthFt} ft.`);
  const fields = {
    source: 'manual',
    url: sourceUrl,
    waterBodyId: lake.lake?.id ?? null,
    speciesId: species?.id ?? null,
    species: species?.name ?? null,
    kind: 'report',
    caughtDate: date,
    publishedDate: date,
    lure,
    color,
    bait,
    depthFt: Number.isFinite(depthFt) ? depthFt : null,
    confidence: 'medium',
    summary: summaryParts.join(' '),
  };
  const review = {
    uncertainLake: Boolean(lake.uncertain),
    candidateLakes: lake.candidates ?? [],
    missingFields: ['waterBodyId', 'speciesId', 'caughtDate', 'url'].filter((key) => fields[key] == null),
  };
  const hash = contentHash([sourceUrl ?? '', fields.waterBodyId ?? '', fields.speciesId ?? '', fields.caughtDate ?? '', body.trim()]);
  return { fields: { ...fields, contentHash: hash }, review };
}

export function queueReview(store, entry, { now = new Date() } = {}) {
  const item = { id: `review-${Date.now()}-${store.reviewQueue.length + 1}`, createdAt: now.toISOString(), ...entry };
  store.reviewQueue.push(item);
  return item;
}
