import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createServer } from '../server/index.js';
import { JsonStore } from '../server/lib/store.js';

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
    };
    this._styleValues = styleValues;
  }

  append(...nodes) {
    for (const node of nodes) {
      if (Array.isArray(node)) throw new TypeError('Array passed where a DOM node is required');
      if (node == null) throw new TypeError('null/undefined passed where a DOM node is required');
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
    return this._text + this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join('');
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
        self.className = self.className.split(' ').filter((entry) => entry && entry !== name).join(' ');
      },
      contains(name) {
        return self.className.split(' ').includes(name);
      },
    };
  }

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
    querySelector: (selector) => (selector.startsWith('#') ? (registry.get(selector.slice(1)) ?? null) : null),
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
  const dir = await mkdtemp(join(tmpdir(), 'fish-finder-ui-'));
  const store = new JsonStore(join(dir, 'store.json'));
  server = createServer({
    store,
    env: { FISH_FINDER_FLAGS: 'all', FISH_FINDER_ADMIN_TOKEN: 'secret' },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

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

test('flagged UI adds the bite planner without removing existing tabs', async () => {
  const tabs = el('tabs').findAll((node) => node.tagName === 'BUTTON');
  assert.deepEqual(
    tabs.map((node) => node.textContent),
    ['Forecast', 'Lake & depth', 'Catch research', 'Bite planner'],
  );

  tabs.find((node) => node.textContent === 'Bite planner').dispatch('click');
  await waitFor(() => textOf('tab-body').includes('Best times chart'), 'the bite planner to load');

  const body = textOf('tab-body');
  assert.match(body, /Lures, color, bait and depth/);
  assert.match(body, /Recent reports/);
  assert.match(body, /Confidence/);
  assert.match(body, /Sunrise/);

  const tables = el('tab-body').findAll((node) => node.tagName === 'TABLE');
  assert.equal(tables.length, 1, 'heatmap is a table, giving a table alternative');
  const hourHeaders = el('tab-body').findAll((node) => hasClass(node, 'heat-hour'));
  assert.equal(hourHeaders.length, 24);
  const cells = el('tab-body').findAll((node) => hasClass(node, 'heat-btn'));
  assert.ok(cells.length >= 24, 'each species has 24 hourly cells');
  assert.ok(el('tab-body').findAll((node) => hasClass(node, 'heat-cell') && /heat-|heat-missing/.test(node.className)).length === cells.length);
});

test('tapping a heatmap cell shows factor breakdown and confidence', async () => {
  const cells = el('tab-body').findAll((node) => hasClass(node, 'heat-btn'));
  cells[0].dispatch('click');
  await waitFor(() => textOf('tab-body').includes('confidence'), 'the cell detail panel');
  const body = textOf('tab-body');
  assert.match(body, /waterTemp:/);
  assert.match(body, /missing/);
  assert.match(body, /weight/);
});

test('the 12-month toggle renders the seasonal view', async () => {
  const toggle = el('tab-body').find((node) => node.tagName === 'BUTTON' && node.textContent === '12 months');
  toggle.dispatch('click');
  await waitFor(() => textOf('tab-body').includes('Seasonal timing'), 'the seasonal chart');
  const headers = el('tab-body').findAll((node) => hasClass(node, 'heat-hour')).map((node) => node.textContent);
  assert.ok(headers.includes('Jan') && headers.includes('Dec'));
  assert.equal(headers.length, 12);
  const cell = el('tab-body').find((node) => hasClass(node, 'heat-btn'));
  cell.dispatch('click');
  await waitFor(() => textOf('tab-body').includes('estimated'), 'seasonal detail');
});

test('flagged lake tab shows refresh and add-report controls', async () => {
  el('tabs').find((node) => node.tagName === 'BUTTON' && node.textContent === 'Lake & depth').dispatch('click');
  const body = textOf('tab-body');
  assert.match(body, /Research refresh/);
  assert.match(body, /Refresh research/);
  assert.match(body, /Add report/);
  assert.match(body, /Preview fields/);
});
