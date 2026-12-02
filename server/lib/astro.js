export const RAD = Math.PI / 180;
export const DEG = 180 / Math.PI;
export const SYNODIC_MONTH = 29.530588853;
export const EARTH_RADIUS_KM = 6378.14;

const sin = (deg) => Math.sin(deg * RAD);
const cos = (deg) => Math.cos(deg * RAD);
const atan2 = (y, x) => Math.atan2(y, x) * DEG;
const asin = (x) => Math.asin(Math.max(-1, Math.min(1, x))) * DEG;

export const norm360 = (x) => ((x % 360) + 360) % 360;

export const toJulian = (date) => date.getTime() / 86400000 + 2440587.5;
export const fromJulian = (jd) => new Date((jd - 2440587.5) * 86400000);

const daysSinceSchlyterEpoch = (jd) => jd - 2451543.5;

function sunEcliptic(d) {
  const w = 282.9404 + 4.70935e-5 * d; // longitude of perihelion
  const e = 0.016709 - 1.151e-9 * d; // eccentricity
  const M = norm360(356.047 + 0.9856002585 * d); // mean anomaly

  const E = M + DEG * e * sin(M) * (1 + e * cos(M));

  const xv = cos(E) - e;
  const yv = Math.sqrt(1 - e * e) * sin(E);
  const v = atan2(yv, xv); // true anomaly
  const r = Math.sqrt(xv * xv + yv * yv); // distance, AU
  const lon = norm360(v + w); // true ecliptic longitude

  return { lon, lat: 0, r, meanAnomaly: M, perihelion: w };
}

function obliquity(d) {
  return 23.4393 - 3.563e-7 * d;
}

function eclipticToEquatorial(lon, lat, eps) {
  const x = cos(lat) * cos(lon);
  const y = cos(lat) * sin(lon);
  const z = sin(lat);
  const ye = y * cos(eps) - z * sin(eps);
  const ze = y * sin(eps) + z * cos(eps);
  return { ra: norm360(atan2(ye, x)), dec: asin(ze) };
}

export function sunPosition(dateOrJd) {
  const jd = typeof dateOrJd === 'number' ? dateOrJd : toJulian(dateOrJd);
  const d = daysSinceSchlyterEpoch(jd);
  const s = sunEcliptic(d);
  const eps = obliquity(d);
  const { ra, dec } = eclipticToEquatorial(s.lon, 0, eps);
  return { jd, lon: s.lon, lat: 0, ra, dec, distanceAu: s.r };
}

function moonEcliptic(d) {
  const N = 125.1228 - 0.0529538083 * d; // longitude of ascending node
  const i = 5.1454; // inclination
  const w = 318.0634 + 0.1643573223 * d; // argument of perihelion
  const a = 60.2666; // semi-major axis, Earth radii
  const e = 0.0549;
  const M = norm360(115.3654 + 13.0649929509 * d); // mean anomaly

  let E = M + DEG * e * sin(M) * (1 + e * cos(M));
  for (let k = 0; k < 3; k += 1) {
    E -= (E - DEG * e * sin(E) - M) / (1 - e * cos(E));
  }

  const xv = a * (cos(E) - e);
  const yv = a * Math.sqrt(1 - e * e) * sin(E);
  const v = atan2(yv, xv);
  let r = Math.sqrt(xv * xv + yv * yv);

  const vw = v + w;
  const xh = r * (cos(N) * cos(vw) - sin(N) * sin(vw) * cos(i));
  const yh = r * (sin(N) * cos(vw) + cos(N) * sin(vw) * cos(i));
  const zh = r * (sin(vw) * sin(i));

  let lon = norm360(atan2(yh, xh));
  let lat = atan2(zh, Math.sqrt(xh * xh + yh * yh));

  const sun = sunEcliptic(d);
  const Ls = norm360(sun.meanAnomaly + sun.perihelion); // sun mean longitude
  const Lm = norm360(N + w + M); // moon mean longitude
  const D = norm360(Lm - Ls); // mean elongation
  const F = norm360(Lm - N); // argument of latitude
  const Ms = sun.meanAnomaly;
  const Mm = M;

  lon +=
    -1.274 * sin(Mm - 2 * D) +
    0.658 * sin(2 * D) -
    0.186 * sin(Ms) -
    0.059 * sin(2 * Mm - 2 * D) -
    0.057 * sin(Mm - 2 * D + Ms) +
    0.053 * sin(Mm + 2 * D) +
    0.046 * sin(2 * D - Ms) +
    0.041 * sin(Mm - Ms) -
    0.035 * sin(D) -
    0.031 * sin(Mm + Ms) -
    0.015 * sin(2 * F - 2 * D) +
    0.011 * sin(Mm - 4 * D);

  lat +=
    -0.173 * sin(F - 2 * D) -
    0.055 * sin(Mm - F - 2 * D) -
    0.046 * sin(Mm + F - 2 * D) +
    0.033 * sin(F + 2 * D) +
    0.017 * sin(2 * Mm + F);

  r += -0.58 * cos(Mm - 2 * D) - 0.46 * cos(2 * D);

  return { lon: norm360(lon), lat, r };
}

export function moonPosition(dateOrJd) {
  const jd = typeof dateOrJd === 'number' ? dateOrJd : toJulian(dateOrJd);
  const d = daysSinceSchlyterEpoch(jd);
  const m = moonEcliptic(d);
  const eps = obliquity(d);
  const { ra, dec } = eclipticToEquatorial(m.lon, m.lat, eps);
  return { jd, lon: m.lon, lat: m.lat, ra, dec, distanceKm: m.r * EARTH_RADIUS_KM };
}

const PHASES = [
  { name: 'New Moon', emoji: '\u{1F311}', key: 'new' },
  { name: 'Waxing Crescent', emoji: '\u{1F312}', key: 'waxing-crescent' },
  { name: 'First Quarter', emoji: '\u{1F313}', key: 'first-quarter' },
  { name: 'Waxing Gibbous', emoji: '\u{1F314}', key: 'waxing-gibbous' },
  { name: 'Full Moon', emoji: '\u{1F315}', key: 'full' },
  { name: 'Waning Gibbous', emoji: '\u{1F316}', key: 'waning-gibbous' },
  { name: 'Last Quarter', emoji: '\u{1F317}', key: 'last-quarter' },
  { name: 'Waning Crescent', emoji: '\u{1F318}', key: 'waning-crescent' },
];

export const PHASE_TABLE = PHASES;

export function phaseNameFromAngle(angleDeg, illumination = null) {
  const index = Math.round(norm360(angleDeg) / 45) % 8;
  if (illumination != null && (index === 2 || index === 6)) {
    if (illumination > 0.62) return index === 2 ? PHASES[3] : PHASES[5];
    if (illumination < 0.38) return index === 2 ? PHASES[1] : PHASES[7];
  }
  return PHASES[index];
}

export function moonPhase(dateOrJd) {
  const jd = typeof dateOrJd === 'number' ? dateOrJd : toJulian(dateOrJd);
  const d = daysSinceSchlyterEpoch(jd);
  const s = sunEcliptic(d);
  const m = moonEcliptic(d);
  const angleDeg = norm360(m.lon - s.lon);
  const illumination = (1 - cos(angleDeg)) / 2;
  const phase = phaseNameFromAngle(angleDeg, illumination);
  return {
    jd,
    date: fromJulian(jd),
    angleDeg,
    illumination,
    ageDays: (angleDeg / 360) * SYNODIC_MONTH,
    waxing: angleDeg < 180,
    name: phase.name,
    key: phase.key,
    emoji: phase.emoji,
    phaseStrength: Math.abs(cos(angleDeg)),
  };
}

export function gmstDeg(jd) {
  const T = (jd - 2451545.0) / 36525;
  return norm360(
    280.46061837 +
      360.98564736629 * (jd - 2451545.0) +
      0.000387933 * T * T -
      (T * T * T) / 38710000,
  );
}

export function altitudeAt(jd, lat, lng, ra, dec) {
  const lst = norm360(gmstDeg(jd) + lng);
  const hourAngle = norm360(lst - ra);
  return asin(sin(lat) * sin(dec) + cos(lat) * cos(dec) * cos(hourAngle));
}

function bisect(fn, target, jdLo, jdHi) {
  let lo = jdLo;
  let hi = jdHi;
  const fLo = fn(lo) - target;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    const fMid = fn(mid) - target;
    if ((fLo < 0 && fMid < 0) || (fLo > 0 && fMid > 0)) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function findCrossings(altFn, jdStart, jdEnd, stepDays, h0) {
  const events = [];
  let prevJd = jdStart;
  let prev = altFn(jdStart) - h0;
  for (let jd = jdStart + stepDays; jd <= jdEnd + stepDays * 0.5; jd += stepDays) {
    const j = Math.min(jd, jdEnd);
    const cur = altFn(j) - h0;
    if (prev < 0 && cur >= 0) events.push({ jd: bisect(altFn, h0, prevJd, j), type: 'rise' });
    else if (prev > 0 && cur <= 0) events.push({ jd: bisect(altFn, h0, prevJd, j), type: 'set' });
    if (j >= jdEnd) break;
    prevJd = j;
    prev = cur;
  }
  return events;
}

function findExtrema(fn, jdStart, jdEnd, stepDays) {
  const best = { max: null, min: null };
  let a = fn(jdStart);
  let b = fn(jdStart + stepDays);
  for (let jd = jdStart + stepDays * 2; jd <= jdEnd + stepDays * 0.5; jd += stepDays) {
    const j = Math.min(jd, jdEnd);
    const c = fn(j);
    const denom = a - 2 * b + c;
    const shift = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
    const at = Math.min(jdEnd, Math.max(jdStart, j - stepDays + shift * stepDays));
    if (b > a && b >= c) {
      const value = fn(at);
      if (!best.max || value > best.max.value) best.max = { jd: at, value };
    }
    if (b < a && b <= c) {
      const value = fn(at);
      if (!best.min || value < best.min.value) best.min = { jd: at, value };
    }
    a = b;
    b = c;
    if (j >= jdEnd) break;
  }
  return best;
}

const REFRACTION_SUN = -0.833; // standard sunrise/sunset altitude
const MOON_H0 = 0.125; // refraction + mean parallax

export function sunTimes(jdStart, jdEnd, lat, lng) {
  const altFn = (jd) => {
    const p = sunPosition(jd);
    return altitudeAt(jd, lat, lng, p.ra, p.dec);
  };
  const events = findCrossings(altFn, jdStart, jdEnd, 10 / 1440, REFRACTION_SUN);
  const extrema = findExtrema(altFn, jdStart, jdEnd, 20 / 1440);
  return {
    sunrise: events.find((e) => e.type === 'rise')?.jd ?? null,
    sunset: events.find((e) => e.type === 'set')?.jd ?? null,
    solarNoon: extrema.max?.jd ?? null,
    maxAltitude: extrema.max?.value ?? null,
  };
}

export function moonTimes(jdStart, jdEnd, lat, lng) {
  const altFn = (jd) => {
    const p = moonPosition(jd);
    return altitudeAt(jd, lat, lng, p.ra, p.dec);
  };
  const events = findCrossings(altFn, jdStart, jdEnd, 10 / 1440, MOON_H0);

  const step = 10 / 1440;
  const transits = [];
  const underfoots = [];
  let prevJd = jdStart;
  let prevRaw = norm360(gmstDeg(prevJd) + lng - moonPosition(prevJd).ra);
  let unwrapped = prevRaw;
  for (let jd = jdStart + step; jd <= jdEnd + step * 0.5; jd += step) {
    const j = Math.min(jd, jdEnd);
    const raw = norm360(gmstDeg(j) + lng - moonPosition(j).ra);
    const delta = norm360(raw - prevRaw);
    const nextUnwrapped = unwrapped + delta;
    const kPrev = Math.floor(unwrapped / 180);
    const kNow = Math.floor(nextUnwrapped / 180);
    if (kNow > kPrev) {
      const target = kNow * 180;
      const frac = (target - unwrapped) / (nextUnwrapped - unwrapped || 1);
      const at = prevJd + frac * (j - prevJd);
      if (kNow % 2 === 0) transits.push(at);
      else underfoots.push(at);
    }
    unwrapped = nextUnwrapped;
    prevRaw = raw;
    prevJd = j;
    if (j >= jdEnd) break;
  }

  const inWindow = (jd) => jd !== null && jd >= jdStart - 1e-6 && jd <= jdEnd + 1e-6;
  const transit = transits.find(inWindow) ?? null;
  const underfoot = underfoots.find(inWindow) ?? null;

  return {
    moonrise: events.find((e) => e.type === 'rise')?.jd ?? null,
    moonset: events.find((e) => e.type === 'set')?.jd ?? null,
    transit,
    transitAltitude: transit === null ? null : altFn(transit),
    underfoot,
    events,
  };
}

export function moonIllumination(jd) {
  const p = moonPhase(jd);
  return {
    fraction: p.illumination,
    percent: Math.round(p.illumination * 1000) / 10,
    distanceKm: Math.round(moonPosition(jd).distanceKm),
  };
}

const ZODIAC = [
  { name: 'Aries', glyph: '\u2648' },
  { name: 'Taurus', glyph: '\u2649' },
  { name: 'Gemini', glyph: '\u264A' },
  { name: 'Cancer', glyph: '\u264B' },
  { name: 'Leo', glyph: '\u264C' },
  { name: 'Virgo', glyph: '\u264D' },
  { name: 'Libra', glyph: '\u264E' },
  { name: 'Scorpio', glyph: '\u264F' },
  { name: 'Sagittarius', glyph: '\u2650' },
  { name: 'Capricorn', glyph: '\u2651' },
  { name: 'Aquarius', glyph: '\u2652' },
  { name: 'Pisces', glyph: '\u2653' },
];

export const ZODIAC_SIGNS = ZODIAC;

export function zodiacSign(lonDeg) {
  const index = Math.floor(norm360(lonDeg) / 30) % 12;
  return { ...ZODIAC[index], longitude: norm360(lonDeg) };
}

export function moonSign(dateOrJd) {
  const jd = typeof dateOrJd === 'number' ? dateOrJd : toJulian(dateOrJd);
  return zodiacSign(moonPosition(jd).lon);
}

function elongationAt(jd) {
  const d = daysSinceSchlyterEpoch(jd);
  return norm360(moonEcliptic(d).lon - sunEcliptic(d).lon);
}

export function nextPhase(jdStart, targetAngleDeg) {
  const step = 2 / 24; // elongation moves ~1.02 deg per 2h step
  const target = norm360(targetAngleDeg);
  let prevJd = jdStart;
  let prev = norm360(elongationAt(jdStart) - target);
  for (let jd = jdStart + step; jd <= jdStart + SYNODIC_MONTH + 2; jd += step) {
    const cur = norm360(elongationAt(jd) - target);
    if (prev > 180 && cur < 180) {
      const f = (360 - prev) / (360 - prev + cur || 1);
      return prevJd + f * (jd - prevJd);
    }
    prevJd = jd;
    prev = cur;
  }
  return null;
}
