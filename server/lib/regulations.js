import { MONTHS } from './research.js';

export function regulationsFor(lake, species) {
  const access = lake?.access ?? {};
  const rules = access.rules ?? [];
  const license = access.license ?? '';
  const lines = [...rules, license].filter(Boolean);
  const sizeAndBag = lines.filter((line) => /\b(inch|minimum|bag|limit|size)\b/i.test(line));
  const baitRules = lines.filter((line) => /\bbait\b/i.test(line));
  const spawnMonths = species?.spawnMonths ?? [];
  return {
    agency: lake?.agency ?? null,
    agencyUrl: lake?.website ?? null,
    sources: lake?.sources ?? [],
    season: {
      spawnMonths,
      spawnMonthNames: spawnMonths.map((month) => MONTHS[month - 1]),
    },
    license,
    rules,
    baitRules,
    sizeAndBag,
    note: 'Rules are summaries only. Confirm size, bag and bait limits with the official agency before fishing.',
  };
}
