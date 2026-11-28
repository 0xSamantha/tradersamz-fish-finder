// End-to-end dashboard test: a tiny DOM shim drives the real web/app.js
// against the real HTTP server, so template bugs and payload mismatches fail
// here instead of in a browser.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { createServer } from '../server/index.js';

const registry = new Map();

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.listeners = {};
    this.className = '';
    this._text = '';
    this.hidden = false;
    const styleValues = {};
    this.style = {
      setProperty(name, value) {
        styleValues[name] = value;
      },
      getPropertyValue(name) {
        return styleValues[name] ?? '';
      },
      ...{},
    };
    this._styleValues = styleValues;
  }

  append(...nodes) {
    for (const node of nodes) {
      if (Array.isArray(node)) {
        throw new TypeError('Array passed where a DOM node is required - spread the array');
      }
      if (node == null) {
        throw new TypeError('null/undefined passed where a DOM node is required');
      }
      this.children.push(node);
    }
    return this;
  }

  replaceChildren(...nodes) {
    this.children = [];
    return this.append(...nodes);
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'id') registry.set(String(value), this);
    if (name === 'class') this.className = String(value);
  }

  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  addEventListener(type, handler) {
    (this.listeners[type] ??= []).push(handler);
  }

  dispatch(type) {
    for (const handler of this.listeners[type] ?? []) handler({ target: this, preventDefault() {} });
    return this;
  }

  get textContent() {
    return (
      this._text +
      this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join('')
    );
  }

  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }

  get classList() {
    const self = this;
    return {
      add(name) {
        const list = self.className.split(' ').filter(Boolean);
        if (!list.includes(name)) self.className = [...list, name].join(' ');
      },
      remove(name) {
        self.className = self.className
          .split(' ')
          .filter((entry) => entry && entry !== name)
          .join(' ');
      },
      contains(name) {
        return self.className.split(' ').includes(name);
      },
    };
  }

  /** Depth-first search for a clickable node whose text matches. */
  find(predicate) {
    if (predicate(this)) return this;
    for (const child of this.children) {
      if (typeof child === 'string') continue;
      const hit = child.find(predicate);
      if (hit) return hit;
    }
    return null;
  }

  findAll(predicate, out = []) {
    if (predicate(this)) out.push(this);
    for (const child of this.children) {
      if (typeof child === 'string') continue;
      child.findAll(predicate, out);
    }
    return out;
  }
}

function installDom() {
  for (const id of ['lake-rail', 'lake-hero', 'tabs', 'tab-body', 'toast', 'clock']) {
    const el = new FakeNode(id === 'tabs' ? 'nav' : 'div');
    el.setAttribute('id', id);
    registry.set(id, el);
  }

  globalThis.Node = FakeNode;
  globalThis.document = {
    createElement: (tag) => new FakeNode(tag),
    createTextNode: (text) => {
      const node = new FakeNode('#text');
      node._text = String(text);
      return node;
    },
    querySelector: (selector) =>
      selector.startsWith('#') ? (registry.get(selector.slice(1)) ?? null) : null,
  };
  globalThis.location = { hash: '' };
  globalThis.history = {
    replaceState(_state, _title, url) {
      globalThis.location.hash = String(url).startsWith('#') ? String(url) : '#';
    },
  };
  globalThis.localStorage = {
    store: new Map(),
    getItem(key) {
      return this.store.has(key) ? this.store.get(key) : null;
    },
    setItem(key, value) {
      this.store.set(key, String(value));
    },
  };
  globalThis.window = { addEventListener() {}, scrollTo() {} };
}

let server;
let base;
let realFetch;
let realSetInterval;

function el(id) {
  return registry.get(id);
}

async function waitFor(check, label, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const textOf = (id) => el(id)?.textContent ?? '';
const hasClass = (node, name) => String(node.className ?? '').split(' ').includes(name);

before(async () => {
  server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  realFetch = globalThis.fetch;
  realSetInterval = globalThis.setInterval;
  globalThis.fetch = (path, init) => realFetch(String(path).startsWith('http') ? path : `${base}${path}`, init);
  globalThis.setInterval = () => 0;

  installDom();
  await import('../web/app.js');
  await waitFor(() => el('lake-hero').children.length > 0, 'the first lake to render');
});

after(async () => {
  globalThis.fetch = realFetch;
  globalThis.setInterval = realSetInterval;
  await new Promise((resolve) => server.close(resolve));
});

test('the rail lists all eight lakes with today’s rating', () => {
  const buttons = el('lake-rail').findAll((node) => node.tagName === 'BUTTON');
  assert.equal(buttons.length, 8);
  const scores = el('lake-rail').findAll((node) => hasClass(node, 'lake-btn-score'));
  assert.equal(scores.length, 8);
  for (const score of scores) assert.match(score.textContent, /^\d{1,3}$/);
  assert.equal(el('lake-rail').findAll((node) => node.getAttribute('aria-current') === 'true').length, 1);

  // Eight lakes must not all show the same number - that was the bug.
  const values = new Set(scores.map((score) => score.textContent));
  assert.ok(values.size > 1, `every lake rendered the same score: ${[...values].join(', ')}`);
});

test('the hero renders the lake, rating, moon phase and sun times', async () => {
  // The app opens on the best-rated lake of the day, so pick one explicitly.
  const murrayButton = el('lake-rail')
    .findAll((node) => node.tagName === 'BUTTON')
    .find((node) => node.textContent.includes('Murray'));
  murrayButton.dispatch('click');
  await waitFor(() => textOf('lake-hero').includes('Lake Murray'), 'Lake Murray to render');

  const hero = textOf('lake-hero');
  assert.match(hero, /Lake Murray/);
  assert.match(hero, /bite index/i);
  assert.match(hero, /Sunrise/);
  assert.match(hero, /Next full moon/);
  assert.match(hero, /Water \(modeled\)/);
  assert.match(hero, /\d+:\d{2} [AP]M/);
  assert.match(hero, /sky \d+ · lake [+-]?\d+/);
  const ring = el('lake-hero').find((node) => hasClass(node, 'score-ring'));
  assert.ok(ring, 'score ring exists');
  const score = Number(ring._styleValues['--pct']);
  assert.ok(score >= 5 && score <= 99, `score ${score}`);
});

test('the forecast tab renders seven day cards plus the charts', () => {
  const body = textOf('tab-body');
  const cards = el('tab-body').findAll((node) => hasClass(node, 'day-card'));
  assert.equal(cards.length, 7);
  assert.equal(el('tab-body').findAll((node) => hasClass(node, 'hour-col')).length, 24);
  assert.match(body, /Seven-day outlook/);
  assert.match(body, /Hourly bite curve/);
  assert.match(body, /Solunar day/);
  assert.match(body, /Windows for this day/);
  assert.match(body, /Why this score/);
  assert.match(body, /Next phase changes/);
});

test('clicking a day card updates the hero to that day', () => {
  const before = textOf('lake-hero');
  const cards = el('tab-body').findAll((node) => hasClass(node, 'day-card'));
  cards[3].dispatch('click');
  const after = textOf('lake-hero');
  assert.notEqual(after, before, 'hero should change when another day is selected');
  assert.equal(globalThis.location.hash.includes('day=3'), true, `hash: ${globalThis.location.hash}`);
});

test('the lake tab shows stats, depth bands, species and access', async () => {
  // Don't depend on which lake the app opened with.
  el('lake-rail')
    .findAll((node) => node.tagName === 'BUTTON')
    .find((node) => node.textContent.includes('Murray'))
    .dispatch('click');
  await waitFor(() => textOf('lake-hero').includes('Lake Murray'), 'Lake Murray to render');

  const tab = el('tabs').find((node) => node.tagName === 'BUTTON' && node.textContent === 'Lake & depth');
  tab.dispatch('click');
  const body = textOf('tab-body');
  assert.match(body, /Lake facts/);
  assert.match(body, /Surface acres/);
  assert.match(body, /171\.1/);
  assert.match(body, /Max depth/);
  assert.match(body, /95 ft/);
  assert.match(body, /Depth bands/);
  assert.match(body, /Wide open basin/);
  assert.match(body, /average depth/);
  assert.match(body, /Largemouth Bass/);
  assert.match(body, /Access/);
  assert.match(body, /Sources/);
  assert.ok(el('tab-body').findAll((node) => hasClass(node, 'depth-bar')).length >= 3);
});

test('the research tab loads a sourced report for the lake', async () => {
  const tab = el('tabs').find((node) => node.tagName === 'BUTTON' && node.textContent === 'Catch research');
  tab.dispatch('click');
  await waitFor(() => textOf('tab-body').includes('Verified catches'), 'the research report');

  const body = textOf('tab-body');
  assert.match(body, /Catch research/);
  assert.match(body, /Water \(modeled\)/);
  assert.match(body, /Pattern/);
  assert.match(body, /Depth play/);
  assert.match(body, /Baits & presentations/);
  assert.match(body, /Read this before you go/);
  assert.match(body, /Species reference/);
  // The lake-specific block is what stops the tab reading like a template.
  assert.match(body, /this month/);
  assert.match(body, /Confirmed at this lake:/);

  const selects = el('tab-body').findAll((node) => node.tagName === 'SELECT');
  assert.equal(selects.length, 2, 'species and month pickers');
});

test('switching lakes refetches and re-renders', async () => {
  const buttons = el('lake-rail').findAll((node) => node.tagName === 'BUTTON');
  const target = buttons.find((node) => node.textContent.includes('Jennings'));
  assert.ok(target, 'Jennings button exists');

  target.dispatch('click');
  await waitFor(() => textOf('lake-hero').includes('Lake Jennings'), 'Lake Jennings to load');
  assert.match(textOf('lake-hero'), /Helix Water District/);
  assert.equal(globalThis.localStorage.getItem('ff.lake'), 'jennings');

  const body = textOf('tab-body');
  assert.match(body, /Catch research/);
});

