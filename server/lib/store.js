import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_STORE_PATH = fileURLToPath(new URL('../data/store.json', import.meta.url));

export function emptyStore() {
  return {
    schemaVersion: 1,
    updatedAt: null,
    reports: [],
    conditions: [],
    forecasts: [],
    catchLog: [],
    reviewQueue: [],
    refreshRuns: [],
    sourceStatus: {},
    cache: {},
  };
}

function normalize(data) {
  return { ...emptyStore(), ...(data && typeof data === 'object' ? data : {}) };
}

export class JsonStore {
  constructor(path = DEFAULT_STORE_PATH) {
    this.path = path;
    this.queue = Promise.resolve();
  }

  async read() {
    try {
      const raw = await readFile(this.path, 'utf8');
      return normalize(JSON.parse(raw));
    } catch {
      return emptyStore();
    }
  }

  async mutate(mutator) {
    const run = async () => {
      const current = await this.read();
      const result = await mutator(current);
      const next = normalize(current);
      next.updatedAt = new Date().toISOString();
      await mkdir(dirname(this.path), { recursive: true });
      const tmp = `${this.path}.tmp`;
      await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`);
      await rename(tmp, this.path);
      return result;
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }
}

export const defaultStore = new JsonStore();
