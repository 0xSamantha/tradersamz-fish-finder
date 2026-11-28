// Timezone helpers built on Intl — no external dependencies.
// All seven lakes live in San Diego County, so the default zone is
// America/Los_Angeles, but every helper accepts an explicit zone.

export const DEFAULT_TZ = 'America/Los_Angeles';

const partsFormatter = new Map();

function getFormatter(timeZone) {
  let fmt = partsFormatter.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    partsFormatter.set(timeZone, fmt);
  }
  return fmt;
}

/** Wall-clock fields for an instant, in the given zone. */
export function zonedParts(date, timeZone = DEFAULT_TZ) {
  const parts = getFormatter(timeZone).formatToParts(date);
  const out = {};
  for (const p of parts) {
    if (p.type !== 'literal') out[p.type] = p.value;
  }
  return {
    year: Number(out.year),
    month: Number(out.month),
    day: Number(out.day),
    // Some ICU builds report midnight as hour "24".
    hour: Number(out.hour) % 24,
    minute: Number(out.minute),
    second: Number(out.second),
  };
}

/** Offset (ms) that must be ADDED to a UTC instant to get local wall clock. */
export function tzOffsetMs(date, timeZone = DEFAULT_TZ) {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Convert a local wall-clock time in `timeZone` to a real Date (UTC instant). */
export function zonedToUtc({ year, month, day, hour = 0, minute = 0, second = 0 }, timeZone = DEFAULT_TZ) {
  const naive = Date.UTC(year, month - 1, day, hour, minute, second);
  let guess = naive;
  for (let i = 0; i < 3; i += 1) {
    const offset = tzOffsetMs(new Date(guess), timeZone);
    const next = naive - offset;
    if (next === guess) return new Date(next);
    guess = next;
  }
  return new Date(guess);
}

/** Add whole local-calendar days to a Y/M/D triple. */
export function addLocalDays({ year, month, day }, days) {
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/** Today's local calendar date in the zone. */
export function localToday(timeZone = DEFAULT_TZ, now = new Date()) {
  const p = zonedParts(now, timeZone);
  return { year: p.year, month: p.month, day: p.day };
}

/** "6:42 AM" — 12-hour clock, no leading zero. */
export function formatClock(date, timeZone = DEFAULT_TZ) {
  if (!date) return '—';
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

/** "Thu, Nov 27" */
export function formatDayShort(date, timeZone = DEFAULT_TZ) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

/** "2026-11-27" */
export function isoLocalDate(date, timeZone = DEFAULT_TZ) {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Parse a "YYYY-MM-DD" string into a local wall-clock triple. */
export function parseIsoDateLocal(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}
