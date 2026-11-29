// Trader Samz’ Fish Finder — dashboard logic.
// Vanilla JS, no build step. Talks to the JSON API in server/index.js.

const $ = (sel, root = document) => root.querySelector(sel);

const TABS = [
  { id: 'forecast', label: 'Forecast' },
  { id: 'lake', label: 'Lake & depth' },
  { id: 'research', label: 'Catch research' },
];

const TZ = 'America/Los_Angeles';

const state = {
  lakes: [],
  today: null,
  lakeId: null,
  detail: null,
  forecast: null,
  dayIndex: 0,
  tab: 'forecast',
  research: null,
  researchSpecies: '',
  researchMonth: new Date().getMonth() + 1,
};

// ------------------------------------------------------------------ helpers

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'style') {
      for (const [prop, val] of Object.entries(value)) {
        if (prop.startsWith('--')) el.style.setProperty(prop, String(val));
        else el.style[prop] = val;
      }
    } else if (key.startsWith('on') && typeof value === 'function') {

      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else el.setAttribute(key, value === true ? '' : String(value));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const shortDate = (iso) =>
  iso ? new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—';

const todayIso = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });

// GitHub Pages is static, so /api/* is its 404 page. These are the copies
// scripts/export-static.js pre-renders into the published bundle.
function staticApiPaths(path) {
  const [route, query = ''] = path.split('?');
  const params = new URLSearchParams(query);
  const today = todayIso();

  if (route === '/api/lakes') return ['./api/lakes.json'];
  if (route === '/api/today') return [`./api/today/${today}.json`, './api/today.json'];

  const lakeDetail = route.match(/^\/api\/lakes\/([^/]+)$/);
  if (lakeDetail) return [`./api/lakes/${lakeDetail[1]}.json`];

  if (route === '/api/forecast') {
    const lake = params.get('lake');
    return lake ? [`./api/forecast/${lake}/${today}.json`, `./api/forecast/${lake}.json`] : [];
  }

  if (route === '/api/research') {
    const lake = params.get('lake');
    const month = params.get('month');
    const species = params.get('species') || 'all';
    return lake && month ? [`./api/research/${lake}/${month}/${species}.json`] : [];
  }

  return [];
}

async function getJson(path) {
  const res = await fetch(path, { headers: { Accept: 'application/json' } });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) throw new Error(body?.error ?? `Request failed: ${res.status}`);
  if (body == null) throw new Error(`Expected JSON from ${path}`);
  return body;
}

async function api(path) {
  try {
    return await getJson(path);
  } catch (err) {
    for (const candidate of staticApiPaths(path)) {
      try {
        return await getJson(candidate);
      } catch {
        // Try the next pre-rendered file, then report the API's own error.
      }
    }
    throw err;
  }
}

let toastTimer = null;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 5200);
}

function tickClock() {
  const el = $('#clock');
  if (!el) return;
  const now = new Date();
  el.textContent = now.toLocaleTimeString('en-US', {
    timeZone: TZ,
    hour: 'numeric',
    minute: '2-digit',
  });
  el.title = `Local time in ${TZ.replace('_', ' ')}`;
}

// -------------------------------------------------------------------- hash

function readHash() {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  return {
    lake: params.get('lake'),
    tab: params.get('tab'),
    day: params.get('day'),
  };
}

function syncHash() {
  const params = new URLSearchParams();
  if (state.lakeId) params.set('lake', state.lakeId);
  if (state.tab !== 'forecast') params.set('tab', state.tab);
  if (state.dayIndex) params.set('day', String(state.dayIndex));
  const next = `#${params.toString()}`;
  if (location.hash !== next) history.replaceState(null, '', next);
}

// -------------------------------------------------------------------- rail

function renderRail() {
  const rail = $('#lake-rail');
  const scores = new Map((state.today?.lakes ?? []).map((row) => [row.lakeId, row]));
  rail.replaceChildren(
    ...state.lakes.map((lake) => {
      const row = scores.get(lake.id);
      const active = lake.id === state.lakeId;
      const closed = row?.access?.open === false;
      return h(
        'button',
        {
          class: `lake-btn${closed ? ' lake-btn-closed' : ''}`,
          type: 'button',
          'aria-current': active ? 'true' : 'false',
          onclick: () => selectLake(lake.id),
        },
        h('span', { class: 'lake-btn-name', text: lake.shortName }),
        h('span', {
          class: 'lake-btn-sub',
          text: row
            ? `${row.label} · ${row.moon.illuminationPct}% lit${closed ? ' · gate closed' : ''}`
            : lake.city,
        }),
        h(
          'span',
          {
            class: `lake-btn-score score-${row?.tone ?? 'slow'}`,
            title: row
              ? `${row.name}: ${row.score}/100 today (sky ${row.baseScore} ${signed(row.adjustment)}, ${row.waterF} F water). ${row.thermalDetail ?? ''}`
              : 'Loading rating',
            text: row ? String(row.score) : '·',
          },
        ),
      );
    }),
  );
}

// ------------------------------------------------------------- lake loading

async function selectLake(lakeId, { updateHash = true } = {}) {
  const lake = state.lakes.find((l) => l.id === lakeId);
  if (!lake) return;
  state.lakeId = lakeId;
  try {
    localStorage.setItem('ff.lake', lakeId);
  } catch {
    /* private mode - ignore */
  }

  const hero = $('#lake-hero');
  hero.classList.add('skeleton');
  hero.classList.remove('hero-offline');
  hero.replaceChildren();

  renderRail();

  try {
    const [forecastBody, detailBody] = await Promise.all([
      api(`/api/forecast?lake=${encodeURIComponent(lakeId)}&days=7`),
      api(`/api/lakes/${encodeURIComponent(lakeId)}`),
    ]);
    state.forecast = forecastBody;
    state.detail = detailBody.lake;
    state.research = null;
    state.researchSpecies = '';
    state.dayIndex = clamp(Number(readHash().day ?? 0) || 0, 0, forecastBody.days.length - 1);
    renderAll();
    if (updateHash) syncHash();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    renderOffline(err, `Could not load ${lake.shortName}`);
  }
}

function renderAll() {
  renderHero();
  renderTabs();
  renderTabBody();
}

// -------------------------------------------------------------------- hero

function fact(label, value) {
  return h('div', {}, h('dt', { text: label }), h('dd', { text: value ?? '—' }));
}

function nextPhaseText(key) {
  const entry = state.forecast?.nextPhases?.[key];
  if (!entry) return '—';
  return `${shortDate(entry.date)} ${entry.label}`;
}

const TONE_COLOR = {
  prime: 'var(--prime)',
  'very-good': 'var(--very-good)',
  good: 'var(--good)',
  fair: 'var(--fair)',
  slow: 'var(--slow)',
};

/** 8 -> "+8", -5 -> "-5", 0 -> "0" */
const signed = (n) => (Number(n) > 0 ? `+${n}` : String(Number(n ?? 0)));

function renderHero() {
  const hero = $('#lake-hero');
  const day = state.forecast?.days?.[state.dayIndex];
  const detail = state.detail;
  if (!day || !detail) return;

  hero.classList.remove('skeleton');
  hero.classList.remove('hero-offline');

  const facts = h(
    'dl',
    { class: 'hero-facts' },
    fact('Sunrise', day.sun.sunriseLabel),
    fact('Sunset', day.sun.sunsetLabel),
    fact('Moonrise', day.moonTimes.moonriseLabel),
    fact('Moonset', day.moonTimes.moonsetLabel),
    fact('Overhead', day.moonTimes.transitLabel),
    fact('Underfoot', day.moonTimes.underfootLabel),
    fact('Water (modeled)', day.lake?.waterF != null ? `${day.lake.waterF} °F` : '—'),
    fact(
      'Daylight',
      day.sun.dayLengthMinutes
        ? `${Math.floor(day.sun.dayLengthMinutes / 60)}h ${day.sun.dayLengthMinutes % 60}m`
        : '—',
    ),
    fact('Next full moon', nextPhaseText('fullMoon')),
  );

  hero.replaceChildren(
    h(
      'div',
      { class: 'hero-main' },
      h('p', { class: 'eyebrow', text: `${detail.city} · ${detail.agency}` }),
      h(
        'h1',
        {},
        detail.name,
        h('span', { class: 'phase-emoji', 'aria-hidden': 'true', text: day.moon.emoji }),
        h('span', {
          class: 'badge',
          text: `${day.moon.name} · ${day.moon.illuminationPct}% lit`,
        }),
        day.isToday ? h('span', { class: 'badge badge-ok', text: 'today' }) : null,
        day.lake?.access?.known && day.lake.access.open === false
          ? h('span', { class: 'badge badge-warn', text: `gate closed ${day.lake.access.weekday}` })
          : null,
      ),
      h('p', {
        class: 'hero-sub',
        text: `${day.weekday} · ${shortDate(day.date)} · Moon in ${day.moon.sign.name} ${day.moon.sign.glyph} · ${detail.stats.surfaceAcres ? `${detail.stats.surfaceAcres} surface acres` : 'acreage not published'}`,
      }),
      h('p', { class: 'hero-rec', text: day.recommendation }),
    ),
    h(
      'div',
      { class: 'hero-score' },
      h(
        'div',
        {
          class: 'score-ring',
          style: {
            '--pct': day.rating.score,
            '--ring-color': TONE_COLOR[day.rating.tone] ?? 'var(--accent)',
          },
          title: `${day.rating.score}/100 — ${day.rating.reasons.join('; ')}`,
        },
        h('span', { text: String(day.rating.score) }),
        h('small', { text: 'bite index' }),
      ),
      h('div', { class: 'hero-score-label', text: `${day.rating.label} · ${day.weekday}` }),
      day.lake
        ? h('div', {
            class: 'hero-score-split',
            title: `${day.lake.thermal.detail} ${day.lake.stocking.note}`,
            text: `sky ${day.rating.base} · lake ${signed(day.lake.points)}`,
          })
        : null,
    ),
    facts,
  );
}

// -------------------------------------------------------------------- tabs

function renderTabs() {
  const nav = $('#tabs');
  nav.replaceChildren(
    ...TABS.map((tab) =>
      h('button', {
        class: 'tab',
        type: 'button',
        role: 'tab',
        'aria-selected': state.tab === tab.id ? 'true' : 'false',
        text: tab.label,
        onclick: () => {
          state.tab = tab.id;
          syncHash();
          renderTabs();
          renderTabBody();
        },
      }),
    ),
  );
}

function renderTabBody() {
  const body = $('#tab-body');
  if (!state.detail || !state.forecast) {
    body.replaceChildren();
    return;
  }
  if (state.tab === 'lake') body.replaceChildren(...renderLakeTab().filter(Boolean));
  else if (state.tab === 'research') {
    body.replaceChildren(...renderResearchShell().filter(Boolean));
    loadResearch();
  } else body.replaceChildren(...renderForecastTab().filter(Boolean));
}

// ----------------------------------------------------------------- forecast

const pcent = (min) => clamp((min / 1440) * 100, 0, 100);
const hourLabel = (hour) => {
  const suffix = hour < 12 ? 'a' : 'p';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}${suffix}`;
};

function selectDay(index) {
  state.dayIndex = clamp(index, 0, state.forecast.days.length - 1);
  syncHash();
  renderHero();
  renderTabBody();
}

function dayCard(day, index) {
  const best = day.bestWindows[0];
  return h(
    'button',
    {
      class: 'day-card',
      type: 'button',
      'aria-pressed': index === state.dayIndex ? 'true' : 'false',
      style: { color: TONE_COLOR[day.rating.tone] ?? 'var(--accent)' },
      title: day.rating.reasons.join('; '),
      onclick: () => selectDay(index),
    },
    h(
      'div',
      { class: 'day-card-top' },
      h('span', { text: day.isToday ? 'Today' : day.weekday.split(',')[0] }),
      day.lake?.access?.known && day.lake.access.open === false
        ? h('span', { class: 'day-card-closed', title: 'Fishing gate is closed this weekday', text: 'closed' })
        : null,
      h('span', { class: 'day-card-moon', 'aria-hidden': 'true', text: day.moon.emoji }),
    ),
    h('div', { class: 'day-card-score', text: String(day.rating.score) }),
    h(
      'div',
      { class: 'day-card-window' },
      h('div', { text: best ? best.label : 'No window' }),
      h('div', { text: best ? best.fishRangeLabel : '—' }),
    ),
    h('div', { class: 'day-card-bar' }, h('i', { style: { '--v': day.rating.score } })),
    h('div', { class: 'day-card-top' }, h('span', { text: day.rating.label })),
  );
}

function hourlyCard(day) {
  const peak = Math.max(...day.hourly.map((row) => row.score));
  const sunriseH = day.sun.sunriseMin == null ? 6 : day.sun.sunriseMin / 60;
  const sunsetH = day.sun.sunsetMin == null ? 18 : day.sun.sunsetMin / 60;

  return h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', { text: 'Hourly bite curve' }),
      h('span', { class: 'hint', text: `peak ${peak}/100 · ${day.weekday}` }),
    ),
    h(
      'div',
      { class: 'hourly' },
      ...day.hourly.map((row) =>
        h(
          'div',
          {
            class: `hour-col${row.hour < sunriseH || row.hour >= sunsetH ? ' night' : ''}${row.score === peak ? ' is-peak' : ''}`,
            title: `${row.label} — ${row.score}/100`,
          },
          h('div', { class: 'hour-bar', style: { '--v': row.score } }),
        ),
      ),
    ),
    h(
      'div',
      { class: 'hour-labels' },
      ...day.hourly.map((row) => h('span', { text: row.hour % 3 === 0 ? hourLabel(row.hour) : '' })),
    ),
    h('p', {
      class: 'small muted',
      style: { marginTop: '10px' },
      text: 'Solunar periods plus the sunrise and sunset low-light windows, in local hours. Night hours are shaded blue.',
    }),
  );
}

function timelineCard(day) {
  const sunMarks = [];
  if (day.sun.sunriseMin != null) {
    sunMarks.push(
      h('div', {
        class: 'tl-sun tl-sunrise',
        style: { left: `${pcent(day.sun.sunriseMin)}%` },
        title: `Sunrise ${day.sun.sunriseLabel}`,
      }),
    );
  }
  if (day.sun.sunsetMin != null) {
    sunMarks.push(
      h('div', {
        class: 'tl-sun tl-sunset',
        style: { left: `${pcent(day.sun.sunsetMin)}%` },
        title: `Sunset ${day.sun.sunsetLabel}`,
      }),
    );
  }

  const periodBlocks = day.periods.map((period) =>
    h('div', {
      class: `tl-block ${period.kind === 'major' ? 'tl-major' : 'tl-minor'}`,
      style: {
        left: `${pcent(period.startMin)}%`,
        width: `${Math.max(1.2, pcent(period.endMin) - pcent(period.startMin))}%`,
      },
      title: `${period.label} ${period.rangeLabel}${period.inPrime ? ' (in low light)' : ''}`,
      text: period.kind === 'major' ? period.label.replace('Moon ', '') : period.label,
    }),
  );

  const primeBlocks = day.primeWindows.map((win) =>
    h('div', {
      class: 'tl-block',
      style: {
        left: `${pcent(win.startMin)}%`,
        width: `${Math.max(1, pcent(win.endMin) - pcent(win.startMin))}%`,
      },
      title: `${win.label}: ${win.startLabel} – ${win.endLabel}`,
      text: win.label.includes('sunrise') ? 'sunrise' : 'sunset',
    }),
  );

  return h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', { text: 'Solunar day' }),
      h('span', { class: 'hint', text: 'major = overhead / underfoot' }),
    ),
    h(
      'div',
      { class: 'timeline' },
      h('div', { class: 'tl-lane' }, ...periodBlocks, ...sunMarks),
      h('div', { class: 'tl-lane tl-prime' }, ...primeBlocks),
      h(
        'div',
        { class: 'tl-scale' },
        h('span', { text: '12a' }),
        h('span', { text: '6a' }),
        h('span', { text: 'noon' }),
        h('span', { text: '6p' }),
        h('span', { text: '12a' }),
      ),
      h(
        'div',
        { class: 'tl-legend' },
        h('span', {}, h('i', { style: { background: 'var(--accent)' } }), 'major period'),
        h('span', {}, h('i', { style: { background: 'rgba(56,189,248,.45)' } }), 'minor period'),
        h('span', {}, h('i', { style: { background: 'rgba(251,191,36,.45)' } }), 'low light'),
        h('span', {}, h('i', { style: { background: 'var(--amber)' } }), 'sunrise'),
        h('span', {}, h('i', { style: { background: 'var(--rose)' } }), 'sunset'),
      ),
    ),
  );
}



function windowsCard(day) {
  const rows = day.periods.map((period) =>
    h(
      'tr',
      {},
      h(
        'td',
        {},
        h('span', {
          class: `badge ${period.kind === 'major' ? 'badge-major' : 'badge-minor'}`,
          text: period.kind,
        }),
      ),
      h(
        'td',
        {},
        h('strong', { text: period.label }),
        period.inPrime
          ? h('span', { class: 'badge badge-prime', style: { marginLeft: '8px' }, text: 'low light' })
          : null,
        period.visible ? null : h('div', { class: 'small muted', text: 'moon below the horizon' }),
      ),
      h('td', { class: 'num', text: period.rangeLabel }),
      h('td', { class: 'num', text: period.fishRangeLabel }),
      h('td', { class: 'small muted', text: period.fishWhy }),
      h('td', { class: 'num', text: String(Math.round(period.strength * 100)) }),
    ),
  );

  return h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', { text: 'Windows for this day' }),
      h('span', { class: 'hint', text: 'fish window = the slice worth being on the water' }),
    ),
    h(
      'table',
      { class: 'table' },
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', { text: 'Type' }),
          h('th', { text: 'Event' }),
          h('th', { text: 'Period' }),
          h('th', { text: 'Fish window' }),
          h('th', { text: 'Why' }),
          h('th', { text: 'Weight' }),
        ),
      ),
      h('tbody', {}, ...rows),
    ),
  );
}


function renderForecastTab() {
  const body = state.forecast;
  const day = body.days[state.dayIndex];
  const phases = [
    ['New moon', 'newMoon'],
    ['First quarter', 'firstQuarter'],
    ['Full moon', 'fullMoon'],
    ['Last quarter', 'lastQuarter'],
  ];

  return [
    h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'card-head' },
        h('h3', { text: 'Seven-day outlook' }),
        h('span', {
          class: 'hint',
          text: `best day: ${body.bestDay.weekday} ${shortDate(body.bestDay.date)} · ${body.bestDay.score}/100`,
        }),
      ),
      h('div', { class: 'day-strip' }, ...body.days.map(dayCard)),
    ),
    h('div', { class: 'grid-2' }, hourlyCard(day), timelineCard(day)),
    windowsCard(day),
    h(
      'div',
      { class: 'grid-2' },
      h(
        'section',
        { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', { text: 'Why this score' })),
        h('ul', { class: 'list' }, ...day.rating.reasons.map((reason) => h('li', { text: reason }))),
        day.lake
          ? h(
              'dl',
              { class: 'kv', style: { marginTop: '14px' } },
              h('div', { class: 'kv-row' }, h('dt', { text: 'Sky (solunar)' }), h('dd', { class: 'mono', text: `${day.rating.base}/100` })),
              h(
                'div',
                { class: 'kv-row' },
                h('dt', { text: `Water at ${day.lake.waterF} °F` }),
                h('dd', { class: 'mono', text: signed(day.lake.thermal.points) }),
              ),
              h(
                'div',
                { class: 'kv-row' },
                h('dt', { text: 'Stocking' }),
                h('dd', { class: 'mono', text: signed(day.lake.stocking.points) }),
              ),
              h('div', { class: 'kv-row' }, h('dt', { text: 'Bite index' }), h('dd', { class: 'mono', text: `${day.rating.score}/100` })),
            )
          : null,
        day.lake
          ? h('p', { class: 'small muted', style: { marginTop: '10px' }, text: `${day.lake.thermal.detail} ${day.lake.stocking.note}` })
          : null,
        h('p', {
          class: 'small muted',
          style: { marginTop: '10px' },
          text: `Moon age ${day.moon.ageDays} days · ${day.moon.waxing ? 'waxing' : 'waning'} · lunar-day strength ${Math.round(day.moon.phaseStrength * 100)}%.`,
        }),
      ),
      h(
        'section',
        { class: 'card' },
        h('div', { class: 'card-head' }, h('h3', { text: 'Next phase changes' })),
        h(
          'dl',
          { class: 'kv' },
          ...phases.map(([label, key]) => {
            const entry = body.nextPhases[key];
            return h(
              'div',
              { class: 'kv-row' },
              h('dt', { text: label }),
              h('dd', {
                class: 'mono',
                text: entry ? `${shortDate(entry.date)} · ${entry.label}` : '—',
              }),
            );
          }),
        ),
        h('p', {
          class: 'small muted',
          style: { marginTop: '10px' },
          text: 'Local lake time. Phase instants are true elongation crossings, not clock-rounded.',
        }),
      ),
    ),
    card(
      'How this forecast is built',
      'solunar-v1',
      h('ul', { class: 'list' }, ...body.modelNotes.map((note) => h('li', { text: note }))),
    ),
  ];
}


// ---------------------------------------------------------------- lake tab

function statTile(label, value, note) {
  return h(
    'div',
    { class: 'stat' },
    h('div', { class: 'stat-label', text: label }),
    h('div', { class: 'stat-value', text: value }),
    note ? h('div', { class: 'stat-note', text: note }) : null,
  );
}

function depthCard(lake) {
  const depth = lake.depth;
  const max = lake.stats.maxDepthFt;

  const rows = depth.bands.map((band) => {
    const hasRange = band.fromFt != null && band.toFt != null && max;
    const offset = hasRange ? (band.fromFt / max) * 100 : 0;
    const width = hasRange ? ((band.toFt - band.fromFt) / max) * 100 : 100 / depth.bands.length - 1;
    return h(
      'div',
      { class: 'depth-row' },
      h('div', { class: 'depth-range', text: band.range }),
      h(
        'div',
        { class: 'depth-bar-wrap', title: band.note },
        h(
          'div',
          {
            class: 'depth-bar',
            style: { '--offset': `${offset}%`, '--width': `${width}%` },
          },
          h('span', { text: band.label }),
        ),
      ),
    );
  });

  return h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', { text: 'Depth bands' }),
      h('span', {
        class: 'hint',
        text: depth.verified ? `${max} ft max, published` : 'max depth not published',
      }),
    ),
    depth.character ? h('p', { class: 'small', style: { marginBottom: '12px' }, text: depth.character }) : null,
    h('div', { class: 'depth-viz' }, ...rows),
    h(
      'div',
      { class: 'stack', style: { marginTop: '14px' } },
      ...depth.bands.map((band) =>
        h(
          'div',
          { class: 'depth-note' },
          h('div', { class: 'depth-range', text: band.label }),
          h('div', { text: band.note }),
        ),
      ),
    ),
    h('p', {
      class: 'small muted',
      style: { marginTop: '12px' },
      text: depth.meanDepthFt
        ? `${depth.note} Published capacity ÷ surface acres works out to about ${depth.meanDepthFt} ft of average depth.`
        : depth.note,
    }),
    lake.maps?.length
      ? h(
          'p',
          { class: 'small', style: { marginTop: '10px' } },
          'Official map: ',
          ...lake.maps.map((map, i) => [
            i ? ' · ' : '',
            h('a', { href: map.url, target: '_blank', rel: 'noopener', text: map.label }),
          ]),
        )
      : null,
  );
}

function speciesCard(lake) {
  return h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', { text: 'Fish' }),
      h('span', { class: 'hint', text: 'solid = confirmed by operator' }),
    ),
    h(
      'div',
      { class: 'chips' },
      ...lake.species.map((name) => h('span', { class: 'chip', text: name })),
      ...(lake.speciesUnverified ?? []).map((name) =>
        h('span', { class: 'chip chip-unverified', title: 'Angler-reported, not confirmed by the operator', text: name }),
      ),
    ),
    lake.speciesNote ? h('p', { class: 'small muted', style: { marginTop: '12px' }, text: lake.speciesNote }) : null,
    h(
      'div',
      { style: { marginTop: '16px' } },
      h('h4', { class: 'stat-label', style: { marginBottom: '8px' }, text: 'Stocking' }),
      lake.stockingSeasons.length
        ? h(
            'ul',
            { class: 'list' },
            ...lake.stockingSeasons.map((season) =>
              h('li', {
                text: `${season.label}${season.pounds ? ` · about ${season.pounds.toLocaleString()} lb a year` : ''}`,
              }),
            ),
          )
        : h('p', {
            class: 'small muted',
            text: 'The operator does not publish a stocking season for this lake.',
          }),
    ),
  );
}

function stockingEventsCard(lake) {
  const events = lake.stockingEvents ?? [];
  if (!events.length) return null;

  return h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', { text: 'Published stocking dates' }),
      h('span', { class: 'hint', text: `${events.length} plants` }),
    ),
    h(
      'table',
      { class: 'table' },
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', { text: 'Date' }),
          h('th', { text: 'Species' }),
          h('th', { text: 'Pounds' }),
          h('th', { text: 'Lakes' }),
          h('th', { text: 'Note' }),
        ),
      ),
      h(
        'tbody',
        {},
        ...events.map((event) =>
          h(
            'tr',
            {},
            h('td', { class: 'num', text: shortDate(event.date) }),
            h('td', { text: event.species }),
            h('td', { class: 'num', text: event.pounds ? event.pounds.toLocaleString() : '—' }),
            h('td', { class: 'num', text: event.lakes?.length ? event.lakes.join(', ') : '—' }),
            h('td', { class: 'small muted', text: event.note ?? '' }),
          ),
        ),
      ),
    ),
  );
}

function accessCard(lake) {
  const access = lake.access ?? {};
  return h(
    'div',
    { class: 'grid-2' },
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', { text: 'Access' })),
      h(
        'dl',
        { class: 'kv' },
        h('div', { class: 'kv-row' }, h('dt', { text: 'Hours' }), h('dd', { text: access.hours ?? '—' })),
        lake.fishingDays?.length
          ? h(
              'div',
              { class: 'kv-row' },
              h('dt', { text: 'Fishing days' }),
              h('dd', { text: lake.fishingDays.join(', ') }),
            )
          : null,
        h('div', { class: 'kv-row' }, h('dt', { text: 'License' }), h('dd', { text: access.license ?? '—' })),
        h('div', { class: 'kv-row' }, h('dt', { text: 'Boats' }), h('dd', { text: access.boats ?? '—' })),
        h(
          'div',
          { class: 'kv-row' },
          h('dt', { text: 'Contact' }),
          h(
            'dd',
            {},
            h('a', { href: lake.website, target: '_blank', rel: 'noopener', text: lake.website.replace(/^https?:\/\//, '') }),
          ),
        ),
      ),
    ),
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', { text: 'Fees & rules' })),
      access.fees?.length
        ? h('ul', { class: 'list', style: { marginBottom: '14px' } }, ...access.fees.map((fee) => h('li', { text: fee })))
        : h('p', { class: 'small muted', style: { marginBottom: '14px' }, text: 'No fee table published on the operator page.' }),
      h('ul', { class: 'list' }, ...(access.rules ?? []).map((rule) => h('li', { text: rule }))),
    ),
  );
}

function notableCard(lake) {
  return h(
    'div',
    { class: 'grid-2' },
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', { text: 'What makes it different' })),
      h('ul', { class: 'list' }, ...lake.notable.map((item) => h('li', { text: item }))),
    ),
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', { text: 'Sources' })),
      h(
        'ul',
        { class: 'list list-plain' },
        ...lake.sources.map((source) =>
          h(
            'li',
            {},
            source.url
              ? h('a', { href: source.url, target: '_blank', rel: 'noopener', text: source.label })
              : source.label,
          ),
        ),
      ),
      h('p', {
        class: 'small muted',
        style: { marginTop: '12px' },
        text: 'Figures are quoted from these pages. A dash means the operator does not publish the number.',
      }),
    ),
  );
}

function renderLakeTab() {
  const lake = state.detail;
  const stats = lake.stats;
  const elevationNote = stats.elevationFt
    ? 'published elevation'
    : stats.elevationFtApprox
      ? `approx ${stats.elevationFtApprox} ft (USGS DEM)`
      : 'not published';

  return [
    h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'card-head' },
        h('h3', { text: 'Lake facts' }),
        h('span', { class: 'hint', text: lake.agency }),
      ),
      h(
        'div',
        { class: 'grid-3' },
        statTile('Surface acres', stats.surfaceAcres ? String(stats.surfaceAcres) : '—', stats.surfaceAcres ? 'at full pool' : 'not published'),
        statTile('Max depth', stats.maxDepthFt ? `${stats.maxDepthFt} ft` : '—', stats.maxDepthFt ? 'published' : 'not published'),
        statTile('Elevation', stats.elevationFt || stats.elevationFtApprox ? `${stats.elevationFt ?? stats.elevationFtApprox} ft` : '—', elevationNote),
        statTile('Capacity', stats.capacityAcreFeet ? `${stats.capacityAcreFeet.toLocaleString()} af` : '—', stats.capacityAcreFeet ? 'acre-feet' : 'not published'),
        statTile('Shoreline', stats.shorelineMiles ? `${stats.shorelineMiles} mi` : '—', stats.shorelineMiles ? 'at full pool' : 'not published'),
        statTile('Built', stats.yearBuilt ? String(stats.yearBuilt) : '—', 'dam completed'),
      ),
    ),
    h('div', { class: 'grid-2' }, depthCard(lake), speciesCard(lake)),
    stockingEventsCard(lake),
    accessCard(lake),
    notableCard(lake),
  ];
}



// ------------------------------------------------------------ research tab

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function speciesChoices(lake) {
  const seen = new Set();
  const out = [];
  const push = (name, species) => {
    const id = species?.id ?? name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ id, name, verified: Boolean(species) });
  };
  for (const entry of lake.speciesDetail.verified) push(entry.name, entry.species);
  for (const entry of lake.speciesDetail.unverified) push(entry.name, entry.species);
  return out;
}

function renderResearchShell() {
  const lake = state.detail;
  const choices = speciesChoices(lake);
  if (!state.researchSpecies && choices.length) state.researchSpecies = choices[0].id;

  const speciesSelect = h(
    'select',
    {
      class: 'pill',
      'aria-label': 'Species',
      onchange: (event) => {
        state.researchSpecies = event.target.value;
        state.research = null;
        loadResearch();
      },
    },
    ...choices.map((choice) =>
      h('option', {
        value: choice.id,
        selected: choice.id === state.researchSpecies,
        text: choice.verified ? choice.name : `${choice.name} (unverified)`,
      }),
    ),
  );

  const monthSelect = h(
    'select',
    {
      class: 'pill',
      'aria-label': 'Month',
      onchange: (event) => {
        state.researchMonth = Number(event.target.value);
        state.research = null;
        loadResearch();
      },
    },
    ...MONTH_NAMES.map((name, i) =>
      h('option', { value: String(i + 1), selected: i + 1 === state.researchMonth, text: name }),
    ),
  );

  return [
    h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'card-head' },
        h('h3', { text: 'Catch research' }),
        h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, speciesSelect, monthSelect),
      ),
      h('div', { id: 'research-body' }, h('p', { class: 'small muted', text: 'Loading the record…' })),
    ),
  ];
}

let researchToken = 0;

async function loadResearch() {
  const body = $('#research-body');
  if (!body || !state.lakeId) return;
  const token = ++researchToken;
  const params = new URLSearchParams({
    lake: state.lakeId,
    month: String(state.researchMonth),
  });
  if (state.researchSpecies) params.set('species', state.researchSpecies);

  try {
    const report = await api(`/api/research?${params}`);
    if (token !== researchToken) return;
    state.research = report;
    body.replaceChildren(...renderResearch(report));
  } catch (err) {
    if (token !== researchToken) return;
    body.replaceChildren(h('p', { class: 'small muted', text: err.message }));
  }
}

function catchTable(catches) {
  if (!catches.length) {
    return h('p', {
      class: 'small muted',
      text: 'No sourced catch records for this lake and species. Nothing is invented to fill the gap.',
    });
  }
  return h(
    'table',
    { class: 'table' },
    h(
      'thead',
      {},
      h(
        'tr',
        {},
        h('th', { text: 'Weight' }),
        h('th', { text: 'Species' }),
        h('th', { text: 'When' }),
        h('th', { text: 'Angler' }),
        h('th', { text: 'Note' }),
      ),
    ),
    h(
      'tbody',
      {},
      ...catches.map((record) =>
        h(
          'tr',
          {},
          h('td', { class: 'num', text: record.weightDisplay }),
          h(
            'td',
            {},
            record.species,
            record.nickname ? h('span', { class: 'small muted', text: ` “${record.nickname}”` }) : null,
          ),
          h('td', { class: 'num', text: record.date ? shortDate(record.date) : 'unknown' }),
          h('td', { text: record.angler ?? '—' }),
          h(
            'td',
            { class: 'small muted' },
            record.note,
            ' ',
            h('a', { href: record.source.url, target: '_blank', rel: 'noopener', text: 'source' }),
          ),
        ),
      ),
    ),
  );
}

function card(title, hint, ...children) {
  return h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', { text: title }),
      hint ? h('span', { class: 'hint', text: hint }) : null,
    ),
    ...children,
  );
}

function renderResearch(report) {
  const status = report.status;
  // "local" means the species is operator-confirmed at *this* lake, so the
  // bait/depth advice is specific rather than county-wide boilerplate.
  const local = report.species?.confirmation === 'verified';
  const statusClass =
    { prime: 'badge-ok', shoulder: 'badge-prime', warm: 'badge-warn', cold: 'badge-minor' }[status?.key] ??
    'badge';

  const stockingBody = [];
  if (report.stocking.seasons.length) {
    stockingBody.push(
      h(
        'ul',
        { class: 'list' },
        ...report.stocking.seasons.map((season) =>
          h('li', {
            text: `${season.label}${season.pounds ? ` · about ${season.pounds.toLocaleString()} lb a year` : ''}`,
          }),
        ),
      ),
    );
  }
  if (report.stocking.events.length) {
    stockingBody.push(
      h(
        'table',
        { class: 'table', style: { marginTop: '10px' } },
        h(
          'tbody',
          {},
          ...report.stocking.events.map((event) =>
            h(
              'tr',
              {},
              h('td', { class: 'num', text: shortDate(event.date) }),
              h('td', { text: event.species }),
              h('td', { class: 'num', text: event.pounds ? `${event.pounds.toLocaleString()} lb` : '—' }),
              h('td', { class: 'small muted', text: event.lakes?.length ? `lakes ${event.lakes.join(', ')}` : '' }),
            ),
          ),
        ),
      ),
    );
  }
  if (!stockingBody.length) {
    stockingBody.push(
      h('p', {
        class: 'small muted',
        text: `No published stocking for ${report.species?.name ?? 'this species'} in ${report.month.name}. The operator may still plant without notice.`,
      }),
    );
  }

  return [
    h(
      'div',
      { class: 'grid-3' },
      statTile('Water (modeled)', `${report.water.estimatedSurfaceF} °F`, `typical ${report.month.name} surface`),
      h(
        'div',
        { class: 'stat' },
        h('div', { class: 'stat-label', text: 'Pattern' }),
        h('div', { style: { marginTop: '6px' } }, h('span', { class: `badge ${statusClass}`, text: status?.label ?? '—' })),
        h('div', { class: 'stat-note', text: status?.detail ?? '' }),
      ),
      statTile('Confidence', report.confidence, 'how much published data backs this'),
    ),
    h(
      'div',
      { class: 'grid-2' },
      card('Stocking', `${report.month.name}`, ...stockingBody),
      card(
        'Depth play',
        `${report.species?.name ?? 'species'} bands`,
        h(
          'ul',
          { class: 'list' },
          ...report.speciesDepth.map((band) =>
            h('li', {}, h('strong', { text: `${band.band} — ` }), band.use),
          ),
        ),
        h('p', { class: 'small muted', style: { marginTop: '10px' }, text: report.depth.note }),
      ),
    ),
    card('Verified catches', `${report.catches.length} record(s)`, catchTable(report.catches)),
    card(
      `${report.lake.shortName}, this month`,
      local ? 'local' : 'reference only',
      h(
        'p',
        { class: 'small' },
        report.species
          ? report.species.confirmationNote
          : 'No species is selected for this lake yet.',
      ),
      h('p', { class: 'small muted', style: { marginTop: '8px' }, text: report.lakeSpecific.stockingStatus }),
      report.lakeSpecific.depthCharacter
        ? h('p', { class: 'small muted', style: { marginTop: '8px' }, text: report.lakeSpecific.depthCharacter })
        : null,
      report.lakeSpecific.gateNote
        ? h('p', { class: 'small', style: { marginTop: '8px' }, text: report.lakeSpecific.gateNote })
        : null,
      h('p', {
        class: 'small muted',
        style: { marginTop: '8px' },
        text: `Confirmed at this lake: ${report.lakeSpecific.speciesConfirmed.join(', ') || 'none published'}.${
          report.lakeSpecific.speciesUnverified.length
            ? ` Angler-reported: ${report.lakeSpecific.speciesUnverified.join(', ')}.`
            : ''
        }`,
      }),
    ),
    h(
      'div',
      { class: 'grid-2' },
      card(
        'Baits & presentations',
        local ? 'confirmed at this lake' : 'general reference',
        h(
          'ul',
          { class: 'list' },
          ...report.baits.map((bait) => h('li', {}, h('strong', { text: `${bait.name} — ` }), bait.when)),
        ),
      ),
      card(
        'Field notes',
        local ? 'confirmed at this lake' : 'general reference',
        h('ul', { class: 'list' }, ...report.notes.map((note) => h('li', { text: note }))),
      ),
    ),
    card(
      'Read this before you go',
      'honesty box',
      h('ul', { class: 'list' }, ...report.caveats.map((caveat) => h('li', { text: caveat }))),
      h(
        'p',
        { class: 'small muted', style: { marginTop: '10px' } },
        'Sources: ',
        ...report.sources.map((source, i) => [
          i ? ' · ' : '',
          source.url
            ? h('a', { href: source.url, target: '_blank', rel: 'noopener', text: source.label })
            : source.label,
        ]),
      ),
    ),
  ];
}

// -------------------------------------------------------------------- boot

let clockTimer = null;

/** Put the shell back into its loading state, for the retry path. */
function loadingState() {
  const rail = $('#lake-rail');
  if (rail) rail.replaceChildren(h('p', { class: 'muted small', text: 'Loading lakes…' }));
  const hero = $('#lake-hero');
  if (hero) {
    hero.classList.add('skeleton');
    hero.classList.remove('hero-offline');
    hero.replaceChildren();
  }
}

/**
 * The skeleton shimmered forever whenever the API was unreachable — which is
 * exactly what a static file server (Live Server) looks like: the page loads,
 * every /api call 404s, and nothing fills in. Say so instead, and offer a retry.
 */
function renderOffline(err, headline = 'The data layer is not running') {
  if (!state.lakes.length) {
    const rail = $('#lake-rail');
    if (rail) {
      rail.replaceChildren(
        h('p', { class: 'muted small', text: 'No lakes listed — the API did not answer.' }),
      );
    }
  }

  const hero = $('#lake-hero');
  if (!hero) return;
  hero.classList.remove('skeleton');
  hero.classList.add('hero-offline');
  hero.replaceChildren(
    h('p', { class: 'eyebrow', text: 'Dashboard offline' }),
    h('h1', { text: headline }),
    h('p', { class: 'hero-sub', text: `The page loaded, but ${err.message}` }),
    h(
      'p',
      { class: 'hero-rec' },
      'Every number here comes from the Node server in server/ — this page cannot compute them on its own. Start it, then retry:',
    ),
    h(
      'div',
      { class: 'hero-actions' },
      h('code', { class: 'mono', text: 'npm start' }),
      h('button', { type: 'button', text: 'Retry', onclick: retryBoot }),
    ),
    h(
      'p',
      { class: 'small muted' },
      'If port 3000 is taken by another app, use PORT=3001 npm start. Serving web/ with a static file server alone will always land here.',
    ),
  );
}

async function retryBoot() {
  loadingState();
  const ok = await boot();
  if (!ok) toast('Still no answer from the API — is the server running?');
}

async function boot() {
  tickClock();
  if (!clockTimer) clockTimer = setInterval(tickClock, 30_000);

  try {
    const [lakesBody, todayBody] = await Promise.all([api('/api/lakes'), api('/api/today')]);
    state.lakes = lakesBody.lakes;
    state.today = todayBody;

    const hash = readHash();
    if (hash.tab && TABS.some((tab) => tab.id === hash.tab)) state.tab = hash.tab;

    let saved = null;
    try {
      saved = localStorage.getItem('ff.lake');
    } catch {
      saved = null;
    }

    const wanted =
      hash.lake ??
      saved ??
      todayBody.lakes[0]?.lakeId ??
      lakesBody.lakes[0]?.id;

    renderRail();
    await selectLake(wanted, { updateHash: false });
    syncHash();
  } catch (err) {
    renderOffline(err);
    return false;
  }
  return true;
}

window.addEventListener('hashchange', () => {
  const hash = readHash();
  if (hash.tab && hash.tab !== state.tab && TABS.some((tab) => tab.id === hash.tab)) {
    state.tab = hash.tab;
    renderTabs();
    renderTabBody();
  }
  if (hash.lake && hash.lake !== state.lakeId) selectLake(hash.lake, { updateHash: false });
});

boot();

