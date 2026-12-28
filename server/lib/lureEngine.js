import { lureRulesData } from './registry.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function ruleMatches(when = {}, context = {}) {
  for (const [key, allowed] of Object.entries(when)) {
    if (key === 'waterTempF') {
      const temp = context.waterF;
      if (temp == null) return false;
      if (allowed.max != null && temp > allowed.max) return false;
      if (allowed.min != null && temp < allowed.min) return false;
      continue;
    }
    const actual = context[key];
    if (actual == null) return false;
    if (Array.isArray(allowed)) {
      if (!allowed.includes(actual)) return false;
    } else if (allowed !== actual) {
      return false;
    }
  }
  return true;
}

export function lightLevel(hour) {
  if (hour == null) return 'bright';
  return hour < 7 || hour >= 18 ? 'low' : 'bright';
}

export function seasonKey(month, rules = lureRulesData) {
  const entry = Object.entries(rules.species).length ? month : null;
  if (!entry) return 'spring';
  if ([12, 1, 2].includes(month)) return 'winter';
  if ([3, 4, 5].includes(month)) return 'spring';
  if ([6, 7, 8, 9].includes(month)) return 'summer';
  return 'fall';
}

export function prohibitedBaits(lake) {
  const text = [lake?.access?.rules ?? [], lake?.access?.license ?? [], lake?.access?.boats ?? []]
    .flat()
    .join(' ');
  const prohibited = [];
  if (/\bno\s+(live\s+)?(freshwater\s+)?bait\b/i.test(text) || /\bno\s+live\s+(minnows?|bait)\b/i.test(text) || /\bartificial\s+(lures?\s+)?only\b/i.test(text)) {
    prohibited.push({ match: 'live-bait', reason: 'Local lake rules prohibit live or freshwater bait.' });
  }
  return prohibited;
}

function isProhibitedValue(value, prohibited) {
  if (!prohibited.length) return false;
  return /live|minnow|shiner|worm|crawler|chicken liver|cut bait|bait|shrimp|clam/i.test(value);
}

export function suggestLures({
  lake,
  species,
  month,
  waterF,
  clarity = 'unknown',
  light = 'bright',
  reports = [],
  rules = lureRulesData,
} = {}) {
  const speciesRules = rules.species[species?.id] ?? {};
  const season = seasonKey(month, rules);
  const seasonRules = speciesRules.season?.[season] ?? {};
  const prohibited = prohibitedBaits(lake);
  const reasons = [];
  let lures = [...(speciesRules.lures ?? [])];
  let naturalBaits = [...(speciesRules.naturalBaits ?? [])];
  let depth = speciesRules.depth ?? null;
  let retrieve = seasonRules.retrieve ?? speciesRules.retrieve ?? null;
  let colors = [];
  const speciesPalette = speciesRules.softbaitColors ?? rules.defaultSoftbaitColors ?? [];
  let softbaitColors = speciesPalette.map((entry) => ({
    value: entry.color,
    why: entry.when,
    source: 'species',
  }));
  const suggestions = [];

  if (seasonRules.lures?.length) {
    lures = [...seasonRules.lures, ...lures.filter((item) => !seasonRules.lures.includes(item))];
    reasons.push(`${season[0].toUpperCase()}${season.slice(1)} pattern for ${species?.name ?? 'this species'}: ${seasonRules.lures.join(', ')}.`);
  }

  const context = { clarity, light, waterF };
  for (const rule of rules.conditionRules ?? []) {
    if (!ruleMatches(rule.when, context)) continue;
    for (const suggestion of rule.suggestions ?? []) {
      suggestions.push({ kind: suggestion.kind, value: suggestion.value, why: suggestion.why, rule: rule.id });
      if (suggestion.kind === 'color') colors.push({ value: suggestion.value, why: suggestion.why });
      if (suggestion.kind === 'retrieve' && suggestion.value) retrieve = suggestion.value;
      if (suggestion.kind === 'lure' && suggestion.value) lures.push(suggestion.value);
    }
  }

  const boosts = [];
  const recent = reports.filter((report) => ['catch', 'report'].includes(report.kind) && report.waterBodyId === lake?.id);
  for (const report of recent) {
    for (const [kind, value] of [['lure', report.lure], ['bait', report.bait], ['color', report.color]]) {
      if (!value) continue;
      boosts.push({ kind, value, url: report.url ?? null, date: report.caughtDate ?? report.publishedDate ?? null });
    }
  }
  const seenBoosts = new Set();
  for (const boost of boosts) {
    const key = `${boost.kind}:${boost.value}`;
    if (seenBoosts.has(key)) continue;
    seenBoosts.add(key);
    if (boost.kind === 'color') {
      colors.unshift({ value: boost.value, why: 'Supported by a recent local report.' });
      const existingIndex = softbaitColors.findIndex(
        (entry) => entry.value.toLowerCase() === boost.value.toLowerCase(),
      );
      const existing = existingIndex >= 0 ? softbaitColors.splice(existingIndex, 1)[0] : null;
      softbaitColors.unshift({
        value: boost.value,
        why: `Supported by a recent local report.${existing?.why ? ` ${existing.why}.` : ''}`,
        source: 'report',
      });
    } else if (boost.kind === 'bait') {
      naturalBaits.unshift(boost.value);
    } else {
      lures.unshift(boost.value);
    }
    reasons.push(`Recent local report mentions ${boost.value}.`);
  }

  const filtered = { lures: [], naturalBaits: [] };
  const removed = [];
  for (const item of [...new Set(lures)]) {
    if (isProhibitedValue(item, prohibited)) removed.push(item);
    else filtered.lures.push(item);
  }
  for (const item of [...new Set(naturalBaits)]) {
    if (isProhibitedValue(item, prohibited)) removed.push(item);
    else filtered.naturalBaits.push(item);
  }

  const reportBoostCount = recent.length;
  const reportConfidence = reportBoostCount >= 3 ? 'high' : reportBoostCount >= 1 ? 'medium' : 'low';
  const baseDepth = species?.depthPreferenceFt
    ? `${species.depthPreferenceFt[0]}-${species.depthPreferenceFt[1]} ft`
    : null;

  return {
    version: rules.version,
    speciesId: species?.id ?? null,
    season,
    clarity,
    light,
    lures: filtered.lures,
    naturalBaits: filtered.naturalBaits,
    colors,
    softbaitColors,
    colorSourceNotes: speciesRules.colorSourceNotes ?? null,
    depth: depth ?? baseDepth,
    retrieve,
    suggestions,
    prohibited: prohibited.map((entry) => ({ ...entry, filtered: removed })),
    removed,
    boostedByReports: boosts,
    reportConfidence,
    bestWindow: speciesRules.bestWindow ?? null,
    reasons,
    explanation: [
      ...reasons,
      ...suggestions.map((item) => item.why),
      ...prohibited.map((item) => item.reason),
    ],
  };
}
