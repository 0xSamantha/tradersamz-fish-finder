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
  features: {},
  v2: null,
  v2Species: '',
  v2Mode: 'day',
  selectedCell: null,
  selectedSeason: null,
  refreshStatus: null,
  reportPreview: null,
  reportStatus: null,
  reportDraft: { text: '', url: '' },
};

function availableTabs() {
  const tabs = [...TABS];
  if (state.features?.forecast_v2) tabs.push({ id: 'bite', label: 'Bite planner' });
  return tabs;
}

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

function staticApiPaths(path) {
  const [route, query = ''] = path.split('?');
  const params = new URLSearchParams(query);
  const today = todayIso();

  if (route === '/api/health') return ['./api/health.json'];
  if (route === '/api/lakes') return ['./api/lakes.json'];
  if (route === '/api/today') return [`./api/today/${today}.json`, './api/today.json'];

  const lakeDetail = route.match(/^\/api\/lakes\/([^/]+)$/);
  if (lakeDetail) return [`./api/lakes/${lakeDetail[1]}.json`];

  if (route === '/api/forecast') {
    const lake = params.get('lake');
    return lake ? [`./api/forecast/${lake}/${today}.json`, `./api/forecast/${lake}.json`] : [];
  }

  if (route === '/api/forecast/v2') {
    const lake = params.get('lake');
    const species = params.get('species') || 'all';
    return lake ? [`./api/v2/${lake}/${species}.json`, `./api/v2/${lake}/all.json`] : [];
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

async function selectLake(lakeId, { updateHash = true } = {}) {
  const lake = state.lakes.find((l) => l.id === lakeId);
  if (!lake) return;
  state.lakeId = lakeId;
  try {
    localStorage.setItem('ff.lake', lakeId);
  } catch {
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
    state.v2 = null;
    state.v2Species = '';
    state.selectedCell = null;
    state.selectedSeason = null;
    state.reportPreview = null;
    state.reportStatus = null;
    state.reportDraft = { text: '', url: '' };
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
        { class: 'hero-score-ring' },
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
        ),
        h('small', { class: 'score-ring-label', text: 'bite index' }),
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

function renderTabs() {
  const nav = $('#tabs');
  nav.replaceChildren(
    ...availableTabs().map((tab) =>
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
  } else if (state.tab === 'bite') {
    if (state.v2 && state.v2.lake?.id === state.lakeId) {
      body.replaceChildren(...renderBitePlanner().filter(Boolean));
    } else {
      body.replaceChildren(...renderBiteShell().filter(Boolean));
      loadBitePlanner();
    }
  } else body.replaceChildren(...renderForecastTab().filter(Boolean));
}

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
      text: 'Solunar periods and low-light windows, in local time. Night hours are shaded blue.',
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
      h('span', { class: 'hint', text: 'fish window = best time on the water' }),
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
          text: 'Local lake time.',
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
    state.features?.refresh_research ? researchRefreshCard() : null,
    state.features?.report_import ? reportImportCard() : null,
  ];
}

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
      text: 'No sourced catch records for this lake and species.',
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
      'Notes',
      '',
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

let clockTimer = null;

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

function renderOffline(err, headline = 'Data unavailable') {
  if (!state.lakes.length) {
    const rail = $('#lake-rail');
    if (rail) {
      rail.replaceChildren(h('p', { class: 'muted small', text: 'No lakes available.' }));
    }
  }

  const hero = $('#lake-hero');
  if (!hero) return;
  hero.classList.remove('skeleton');
  hero.classList.add('hero-offline');
  hero.replaceChildren(
    h('p', { class: 'eyebrow', text: 'Offline' }),
    h('h1', { text: headline }),
    h('p', { class: 'hero-sub', text: err.message }),
    h('p', { class: 'hero-rec' }, 'Start the local server, then retry:'),
    h(
      'div',
      { class: 'hero-actions' },
      h('code', { class: 'mono', text: 'npm start' }),
      h('button', { type: 'button', text: 'Retry', onclick: retryBoot }),
    ),
    h('p', { class: 'small muted' }, 'If port 3000 is in use, run PORT=3001 npm start.'),
  );
}

async function retryBoot() {
  loadingState();
  const ok = await boot();
  if (!ok) toast('No response from the server.');
}

async function boot() {
  tickClock();
  if (!clockTimer) clockTimer = setInterval(tickClock, 30_000);

  try {
    const [lakesBody, todayBody, healthBody] = await Promise.all([
      api('/api/lakes'),
      api('/api/today'),
      api('/api/health').catch(() => ({ features: {} })),
    ]);
    state.lakes = lakesBody.lakes;
    state.today = todayBody;
    state.features = healthBody.features ?? {};

    const hash = readHash();
    if (hash.tab && availableTabs().some((tab) => tab.id === hash.tab)) state.tab = hash.tab;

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


function adminToken() {
  try {
    return localStorage.getItem('ff.adminToken') ?? '';
  } catch {
    return '';
  }
}

function setAdminToken(value) {
  try {
    localStorage.setItem('ff.adminToken', value);
  } catch {
  }
}

async function adminPost(path, payload) {
  const res = await fetch(path, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken()}`,
    },
    body: JSON.stringify(payload),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) throw new Error(body?.error ?? `Request failed: ${res.status}`);
  return body;
}

function researchRefreshCard() {
  const status = state.refreshStatus;
  const button = h('button', {
    class: 'btn',
    type: 'button',
    text: status?.loading ? 'Refreshing…' : 'Refresh research',
    disabled: Boolean(status?.loading),
    onclick: async () => {
      state.refreshStatus = { loading: true };
      if (state.tab === 'lake') renderTabBody();
      try {
        const result = await adminPost('/api/refresh', { lake: state.lakeId, since: 14 });
        state.refreshStatus = { loading: false, result };
        toast(`Research refreshed: ${result.counts.new} new, ${result.counts.duplicate} duplicate, ${result.counts.failed} failed.`);
      } catch (err) {
        state.refreshStatus = { loading: false, error: err.message };
        toast(err.message);
      }
      if (state.tab === 'lake') renderTabBody();
    },
  });
  const tokenInput = h('input', {
    class: 'pill',
    type: 'password',
    placeholder: 'Admin token',
    value: adminToken(),
    'aria-label': 'Admin token',
    oninput: (event) => setAdminToken(event.target.value),
  });
  return h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', { text: 'Research refresh' }),
      h('span', { class: 'hint', text: 'weather, water and reports' }),
    ),
    h(
      'p',
      { class: 'small muted', text: 'Runs the refresh_research job for this lake. Failed sources keep their old data and are marked stale.' },
    ),
    h('div', { class: 'control-row' }, tokenInput, button),
    status?.error ? h('p', { class: 'small muted', role: 'alert', text: status.error }) : null,
    status?.result
      ? h(
          'div',
          { style: { marginTop: '10px' } },
          h('p', {
            class: 'small',
            text: `${status.result.counts.new} new · ${status.result.counts.duplicate} duplicate · ${status.result.counts.failed} failed · ${status.result.counts.skipped} skipped`,
          }),
          h(
            'ul',
            { class: 'list small' },
            ...(status.result.sourceStatus ?? []).map((entry) =>
              h('li', {
                text: `${entry.name}: last success ${entry.lastSuccess ?? 'never'}${entry.lastError ? ` · error: ${entry.lastError}` : ''}${entry.stale ? ' · stale' : ''}`,
              }),
            ),
          ),
        )
      : null,
  );
}

function reportImportCard() {
  const preview = state.reportPreview;
  const status = state.reportStatus;
  const tokenInput = h('input', {
    class: 'pill',
    type: 'password',
    placeholder: 'Admin token',
    value: adminToken(),
    'aria-label': 'Admin token',
    oninput: (event) => setAdminToken(event.target.value),
  });
  const textArea = h('textarea', {
    class: 'report-text',
    rows: '3',
    placeholder: 'Paste report text…',
    'aria-label': 'Report text',
    oninput: (event) => {
      state.reportDraft.text = event.target.value ?? '';
    },
  });
  textArea.textContent = state.reportDraft.text;
  const urlInput = h('input', {
    class: 'pill',
    type: 'url',
    placeholder: 'https://source.example/report',
    value: state.reportDraft.url,
    'aria-label': 'Report URL',
    oninput: (event) => {
      state.reportDraft.url = event.target.value ?? '';
    },
  });
  const lakeChoices = state.lakes ?? [];
  const speciesChoicesList = state.detail ? speciesChoices(state.detail) : [];
  const lakeSelect = h(
    'select',
    { class: 'pill', 'aria-label': 'Report lake' },
    ...lakeChoices.map((lake) =>
      h('option', {
        value: lake.id,
        selected: (preview?.fields?.waterBodyId ?? state.lakeId) === lake.id,
        text: lake.name,
      }),
    ),
  );
  const speciesSelect = h(
    'select',
    { class: 'pill', 'aria-label': 'Report species' },
    h('option', { value: '', selected: !preview?.fields?.speciesId, text: 'Unknown species' }),
    ...speciesChoicesList.map((choice) =>
      h('option', {
        value: choice.id,
        selected: preview?.fields?.speciesId === choice.id,
        text: choice.name,
      }),
    ),
  );
  const dateInput = h('input', {
    class: 'pill',
    type: 'date',
    value: preview?.fields?.caughtDate ?? '',
    'aria-label': 'Report date',
  });

  const previewButton = h('button', {
    class: 'btn',
    type: 'button',
    text: 'Preview fields',
    onclick: async () => {
      state.reportStatus = { loading: true };
      if (state.tab === 'lake') renderTabBody();
      try {
        const text = state.reportDraft.text || textArea.value || '';
        const url = state.reportDraft.url || urlInput.value || null;
        state.reportDraft = { text, url: url ?? '' };
        const result = await adminPost('/api/reports/preview', { text, url });
        state.reportPreview = result;
        state.reportStatus = null;
      } catch (err) {
        state.reportStatus = { error: err.message };
      }
      if (state.tab === 'lake') renderTabBody();
    },
  });
  const saveButton = preview
    ? h('button', {
        class: 'btn',
        type: 'button',
        text: 'Save report',
        onclick: async () => {
          state.reportStatus = { loading: true };
          if (state.tab === 'lake') renderTabBody();
          try {
            const fields = {
              ...preview.fields,
              waterBodyId: lakeSelect.value || preview.fields.waterBodyId,
              speciesId: speciesSelect.value || null,
              caughtDate: dateInput.value || preview.fields.caughtDate,
            };
            const result = await adminPost('/api/reports', {
              text: state.reportDraft.text || textArea.value || '',
              url: state.reportDraft.url || urlInput.value || preview.fields.url || null,
              fields,
              confirm: true,
            });
            state.reportStatus = result.queued
              ? { message: 'Lake match was uncertain, so the report was sent to the review queue.' }
              : result.duplicate
                ? { message: 'Duplicate report already on file.' }
                : { message: 'Report saved.' };
            state.reportPreview = null;
            if (!result.duplicate) {
              state.reportDraft = { text: '', url: '' };
            }
            toast(state.reportStatus.message);
          } catch (err) {
            state.reportStatus = { error: err.message };
          }
          if (state.tab === 'lake') renderTabBody();
        },
      })
    : null;

  return h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-head' },
      h('h3', { text: 'Add report' }),
      h('span', { class: 'hint', text: 'manual import, owner only' }),
    ),
    h('p', { class: 'small muted', text: 'Paste a URL or report text, preview the extracted fields, then save.' }),
    h('div', { class: 'control-row' }, urlInput),
    textArea,
    h('div', { class: 'control-row' }, tokenInput, previewButton, saveButton),
    preview
      ? h(
          'div',
          { class: 'report-preview' },
          h('div', { class: 'control-row' }, lakeSelect, speciesSelect, dateInput),
          h('p', {
            class: 'small muted',
            text: `Extracted: ${preview.fields.species ?? 'unknown species'} · ${preview.fields.caughtDate ?? 'no date'} · lure ${preview.fields.lure ?? '—'} · color ${preview.fields.color ?? '—'} · bait ${preview.fields.bait ?? '—'} · depth ${preview.fields.depthFt ?? '—'}`,
          }),
          preview.review.uncertainLake
            ? h('p', { class: 'small muted', text: 'Lake match was uncertain. Pick the lake before saving or it will go to review.' })
            : null,
        )
      : null,
    status?.error ? h('p', { class: 'small muted', role: 'alert', text: status.error }) : null,
    status?.message ? h('p', { class: 'small', role: 'status', text: status.message }) : null,
  );
}

function renderBiteShell() {
  return [
    h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', { text: 'Bite planner' }), h('span', { class: 'hint', text: 'per-hour model' })),
      h('div', { id: 'bite-body' }, h('p', { class: 'small muted', text: 'Loading the bite model…' })),
    ),
  ];
}

let biteToken = 0;

async function loadBitePlanner() {
  const body = $('#bite-body');
  if (!body || !state.lakeId) return;
  const token = ++biteToken;
  const params = new URLSearchParams({ lake: state.lakeId, days: '1' });
  if (state.v2Species) params.set('species', state.v2Species);
  try {
    const result = await api(`/api/forecast/v2?${params}`);
    if (token !== biteToken) return;
    state.v2 = result;
    renderTabs();
    if (state.tab === 'bite') {
      const host = $('#tab-body');
      host.replaceChildren(...renderBitePlanner().filter(Boolean));
    }
  } catch (err) {
    if (token !== biteToken) return;
    body.replaceChildren(h('p', { class: 'small muted', text: err.message }));
  }
}

function heatClass(score) {
  if (score == null) return 'heat-missing';
  if (score >= 80) return 'heat-4';
  if (score >= 60) return 'heat-3';
  if (score >= 40) return 'heat-2';
  if (score >= 20) return 'heat-1';
  return 'heat-0';
}

const hourShort = (hour) => {
  if (hour === 0) return '12a';
  if (hour === 12) return '12p';
  return hour < 12 ? `${hour}a` : `${hour - 12}p`;
};

function renderBitePlanner() {
  const v2 = state.v2;
  if (!v2) return [];
  const day = v2.days?.[0];
  const speciesOptions = v2.chart.rows.map((row) => row.speciesId);
  const speciesSelect = h(
    'select',
    {
      class: 'pill',
      'aria-label': 'Target species',
      onchange: (event) => {
        state.v2Species = event.target.value;
        state.v2 = null;
        state.selectedCell = null;
        state.selectedSeason = null;
        if (state.tab === 'bite') {
          renderTabBody();
        }
      },
    },
    ...v2.chart.rows.map((row) =>
      h('option', {
        value: row.speciesId,
        selected: row.speciesId === v2.species.id,
        text: row.speciesName,
      }),
    ),
  );

  const dayView = state.v2Mode !== 'seasonal';
  const toggle = h(
    'div',
    { class: 'segmented', role: 'group', 'aria-label': 'Chart view' },
    h('button', {
      class: `seg-btn${dayView ? ' active' : ''}`,
      type: 'button',
      'aria-pressed': dayView ? 'true' : 'false',
      text: '24 hours',
      onclick: () => {
        state.v2Mode = 'day';
        if (state.tab === 'bite') renderTabBody();
      },
    }),
    h('button', {
      class: `seg-btn${!dayView ? ' active' : ''}`,
      type: 'button',
      'aria-pressed': !dayView ? 'true' : 'false',
      text: '12 months',
      onclick: () => {
        state.v2Mode = 'seasonal';
        if (state.tab === 'bite') renderTabBody();
      },
    }),
  );

  let markerNote = '';
  if (dayView) {
    markerNote = `Sunrise ${v2.chart.sunriseLabel ?? '—'} · sunset ${v2.chart.sunsetLabel ?? '—'}${v2.chart.currentHour != null ? ` · now ${hourShort(v2.chart.currentHour)}` : ''}`;
  }

  const chartCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, h('h3', { text: 'Best times chart' }), toggle),
    h('p', { class: 'small muted', text: dayView ? markerNote : 'Seasonal timing uses modelled water temperature.' }),
    dayView ? renderDayHeatmap(v2) : renderSeasonalHeatmap(v2),
    renderSelectionDetail(v2),
  );

  const summaryCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, h('h3', { text: `${v2.species.name} bite score` }), speciesSelect),
    h(
      'div',
      { class: 'grid-3' },
      statTile('Daily average', day?.dailyScore != null ? `${day.dailyScore}/100` : '—', v2.date),
      statTile('Best hour', day?.bestHour ? `${day.bestHour.score}/100` : '—', day?.bestHour ? hourShort(day.bestHour.hour) : 'no data'),
      statTile('Confidence', v2.confidence.level, v2.confidence.waterTempEstimated ? 'water temp estimated' : 'water temp measured'),
    ),
    v2.confidence.notes?.length
      ? h('ul', { class: 'list small' }, ...v2.confidence.notes.map((note) => h('li', { text: note })))
      : null,
    h('p', {
      class: 'small muted',
      text: `Model ${v2.modelVersion} · weights: water ${v2.weights.waterTemp}, time ${v2.weights.timeOfDay}, reports ${v2.weights.recentReports}, weather ${v2.weights.weather}, season ${v2.weights.season}, moon ${v2.weights.moon}.${v2.attribution ? ` ${v2.attribution}.` : ''}`,
    }),
  );

  const lure = v2.lure;
  const lureCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, h('h3', { text: 'Lures, color, bait and depth' }), h('span', { class: 'hint', text: lure.bestWindow ?? lure.season })),
    h('div', { class: 'grid-2' },
      h(
        'div',
        {},
        h('h4', { class: 'mini-title', text: 'Suggested lures' }),
        h('div', { class: 'chip-row' }, ...lure.lures.map((item) => h('span', { class: 'chip', text: item }))),
        h('h4', { class: 'mini-title', text: 'Natural baits' }),
        h('div', { class: 'chip-row' }, ...(lure.naturalBaits.length ? lure.naturalBaits : ['None listed']).map((item) => h('span', { class: 'chip', text: item }))),
        lure.removed?.length
          ? h('p', { class: 'small muted', text: `Filtered by local rules: ${lure.removed.join(', ')}` })
          : null,
      ),
      h(
        'div',
        {},
        h('h4', { class: 'mini-title', text: 'Depth' }),
        h('p', { class: 'small', text: lure.depth ?? '—' }),
        h('h4', { class: 'mini-title', text: 'Retrieve' }),
        h('p', { class: 'small', text: lure.retrieve ?? '—' }),
        h('h4', { class: 'mini-title', text: 'Softbait colors' }),
        lure.softbaitColors?.length
          ? h('ul', { class: 'list small' }, ...lure.softbaitColors.map((color) => h('li', { text: `${color.value} — ${color.why}` })))
          : h('p', { class: 'small muted', text: 'Match natural forage until more color data is available.' }),
        lure.colors?.length
          ? h(
              'div',
              {},
              h('h4', { class: 'mini-title', text: 'Color cues from water and light' }),
              h('ul', { class: 'list small' }, ...lure.colors.map((color) => h('li', { text: `${color.value} — ${color.why}` }))),
            )
          : null,
      ),
    ),
    lure.explanation?.length
      ? h('ul', { class: 'list small', style: { marginTop: '10px' } }, ...lure.explanation.map((reason) => h('li', { text: reason })))
      : null,
    lure.colorSourceNotes
      ? h(
          'div',
          { class: 'detail-panel', style: { marginTop: '12px' } },
          h('h4', { class: 'mini-title', text: 'Softbait color research & sources' }),
          h('p', { class: 'small muted', text: lure.colorSourceNotes }),
        )
      : null,
  );

  const regs = v2.regulations;
  const rulesCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, h('h3', { text: 'Season, size and bait rules' }), h('span', { class: 'hint', text: regs?.agency ?? 'official agency' })),
    h('p', { class: 'small', text: `Season: ${regs?.season?.spawnMonthNames?.length ? regs.season.spawnMonthNames.join(', ') : 'no spawn season listed'}.` }),
    regs?.sizeAndBag?.length
      ? h('ul', { class: 'list small' }, ...regs.sizeAndBag.map((line) => h('li', { text: line })))
      : h('p', { class: 'small muted', text: 'Size and bag limits are not published here; check the official agency link.' }),
    regs?.baitRules?.length
      ? h('ul', { class: 'list small' }, ...regs.baitRules.map((line) => h('li', { text: line })))
      : h('p', { class: 'small muted', text: 'No lake-specific bait restriction is listed here.' }),
    regs?.agencyUrl
      ? h('p', { class: 'small' }, h('a', { href: regs.agencyUrl, target: '_blank', rel: 'noopener noreferrer', text: `Official agency: ${regs.agency}` }))
      : null,
    h('p', { class: 'small muted', text: regs?.note ?? '' }),
  );

  const reportsCard = h(
    'section',
    { class: 'card' },
    h('div', { class: 'card-head' }, h('h3', { text: 'Recent reports' }), h('span', { class: 'hint', text: `${v2.reports.length} sourced` })),
    v2.reports.length
      ? h(
          'ul',
          { class: 'report-list' },
          ...v2.reports.slice(0, 10).map((report) =>
            h(
              'li',
              {},
              h('a', { href: report.url ?? '#', target: '_blank', rel: 'noopener noreferrer', text: report.summary || `${report.kind} report` }),
              h('span', {
                class: 'small muted',
                text: ` — ${report.source} · ${report.caughtDate ?? report.publishedDate ?? 'no date'}${report.species ? ` · ${report.species}` : ''}`,
              }),
            ),
          ),
        )
      : h('p', { class: 'small muted', text: 'No sourced reports on file for this lake yet.' }),
  );

  return [
    h('div', { class: 'grid-2' }, summaryCard, chartCard),
    lureCard,
    rulesCard,
    reportsCard,
  ];
}

function renderDayHeatmap(v2) {
  const chart = v2.chart;
  const header = h(
    'tr',
    {},
    h('th', { class: 'heat-row-label', scope: 'col', text: 'Species' }),
    ...chart.hours.map((hour) => {
      let marker = '';
      if (chart.sunriseMin != null && Math.floor(chart.sunriseMin / 60) % 24 === hour) marker = '☀';
      if (chart.sunsetMin != null && Math.floor(chart.sunsetMin / 60) % 24 === hour) marker = marker ? '☀' : '☾';
      return h('th', {
        scope: 'col',
        class: `heat-hour${chart.currentHour === hour ? ' is-now' : ''}`,
        title: `${hourShort(hour)}${marker === '☀' ? ' · sunrise/sunset' : marker === '☾' ? ' · sunset' : ''}`,
        text: `${hourShort(hour)}${marker ? ` ${marker}` : ''}`,
      });
    }),
  );
  const rows = chart.rows.map((row) =>
    h(
      'tr',
      {},
      h('th', { class: 'heat-row-label', scope: 'row', text: row.speciesName }),
      ...row.hours.map((score, hour) => {
        const selected =
          state.selectedCell?.speciesId === row.speciesId && state.selectedCell?.hour === hour;
        return h('td', { class: `heat-cell ${heatClass(score)}${selected ? ' is-selected' : ''}` }, h('button', {
          class: 'heat-btn',
          type: 'button',
          title: score == null ? `${row.speciesName} ${hourShort(hour)}: missing data` : `${row.speciesName} ${hourShort(hour)}: ${score}/100`,
          'aria-label': score == null ? `${row.speciesName} at ${hourShort(hour)}: missing data` : `${row.speciesName} at ${hourShort(hour)}: ${score} out of 100`,
          text: score == null ? '' : String(score),
          onclick: () => {
            state.selectedCell = { speciesId: row.speciesId, hour };
            state.selectedSeason = null;
            if (row.speciesId !== v2.species.id) {
              state.v2Species = row.speciesId;
              state.v2 = null;
            }
            if (state.tab === 'bite') renderTabBody();
          },
        }));
      }),
    ),
  );
  return h('div', { class: 'heat-scroll' }, h('table', { class: 'heatmap' }, h('thead', {}, header), h('tbody', {}, ...rows)));
}

function renderSeasonalHeatmap(v2) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const header = h(
    'tr',
    {},
    h('th', { class: 'heat-row-label', scope: 'col', text: 'Species' }),
    ...months.map((name) => h('th', { scope: 'col', class: 'heat-hour', text: name })),
  );
  const rows = v2.chart.seasonal.map((row) =>
    h(
      'tr',
      {},
      h('th', { class: 'heat-row-label', scope: 'row', text: row.speciesName }),
      ...row.months.map((entry) => {
        const selected =
          state.selectedSeason?.speciesId === row.speciesId && state.selectedSeason?.month === entry.month;
        return h('td', { class: `heat-cell ${heatClass(entry.score)}${selected ? ' is-selected' : ''}` }, h('button', {
          class: 'heat-btn',
          type: 'button',
          title: `${row.speciesName} ${entry.name}: ${entry.score}/100`,
          'aria-label': `${row.speciesName} in ${entry.name}: ${entry.score} out of 100`,
          text: String(entry.score),
          onclick: () => {
            state.selectedSeason = { speciesId: row.speciesId, month: entry.month };
            state.selectedCell = null;
            if (state.tab === 'bite') renderTabBody();
          },
        }));
      }),
    ),
  );
  return h('div', { class: 'heat-scroll' }, h('table', { class: 'heatmap' }, h('thead', {}, header), h('tbody', {}, ...rows)));
}

function renderSelectionDetail(v2) {
  if (state.selectedCell) {
    const row = v2.chart.rows.find((entry) => entry.speciesId === state.selectedCell.speciesId);
    const detailDay = state.selectedCell.speciesId === v2.species.id ? v2.days[0] : null;
    const hour = state.selectedCell.hour;
    if (row && detailDay) {
      const cell = detailDay.hourlyScore?.[hour];
      if (!cell) return null;
      return h(
        'div',
        { class: 'detail-panel' },
        h('h4', { class: 'mini-title', text: `${row.speciesName} at ${hourShort(hour)}: ${cell.score ?? '—'}/100 · confidence ${cell.confidence}` }),
        h(
          'ul',
          { class: 'list small' },
          ...Object.entries(cell.factors).map(([key, factor]) =>
            h('li', {
              text: `${key}: ${factor.score == null ? 'missing' : Math.round(factor.score * 100)}/100 (weight ${factor.weight}) — ${factor.detail}`,
            }),
          ),
        ),
        cell.missing?.length ? h('p', { class: 'small muted', text: `Missing factors dropped and reweighted: ${cell.missing.join(', ')}` }) : null,
      );
    }
    if (row) {
      return h(
        'div',
        { class: 'detail-panel' },
        h('h4', { class: 'mini-title', text: `${row.speciesName} at ${hourShort(hour)}: ${row.hours[hour] ?? '—'}/100` }),
        h('p', { class: 'small muted', text: `Switch target species to ${row.speciesName} to see the full factor breakdown for this cell.` }),
      );
    }
  }
  if (state.selectedSeason) {
    const row = v2.chart.seasonal.find((entry) => entry.speciesId === state.selectedSeason.speciesId);
    const entry = row?.months.find((month) => month.month === state.selectedSeason.month);
    if (entry) {
      return h(
        'div',
        { class: 'detail-panel' },
        h('h4', { class: 'mini-title', text: `${row.speciesName} in ${entry.name}: ${entry.score}/100` }),
        h('p', {
          class: 'small muted',
          text: `Water temperature ${entry.waterF} °F (estimated) · ${entry.spawn ? 'inside spawn window' : 'outside spawn window'}`,
        }),
      );
    }
  }
  return h('p', { class: 'small muted', style: { marginTop: '8px' }, text: 'Tap a cell for the factor breakdown and confidence.' });
}

window.addEventListener('hashchange', () => {
  const hash = readHash();
  if (hash.tab && hash.tab !== state.tab && availableTabs().some((tab) => tab.id === hash.tab)) {
    state.tab = hash.tab;
    renderTabs();
    renderTabBody();
  }
  if (hash.lake && hash.lake !== state.lakeId) selectLake(hash.lake, { updateHash: false });
});

boot();
