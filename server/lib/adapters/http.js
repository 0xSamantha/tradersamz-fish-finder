const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function fetchJson(
  url,
  {
    fetchImpl = globalThis.fetch,
    timeoutMs = 12_000,
    retries = 2,
    retryDelayMs = 500,
    headers = {},
    now = () => Date.now(),
  } = {},
) {
  if (typeof fetchImpl !== 'function') throw new Error('No fetch implementation available');
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'tradersamz-fish-finder/1.0', ...headers },
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
      });
      if (!response.ok) {
        const err = new Error(`HTTP ${response.status} from ${new URL(url).host}`);
        err.status = response.status;
        err.retryAfterMs = Number(response.headers?.get?.('retry-after') ?? NaN) * 1000;
        if (response.status === 429 || response.status >= 500) throw err;
        const fatal = new Error(err.message);
        fatal.status = response.status;
        fatal.fatal = true;
        throw fatal;
      }
      return await response.json();
    } catch (err) {
      lastError = err;
      if (err.fatal || attempt === retries) break;
      const backoff = err.retryAfterMs > 0 ? err.retryAfterMs : retryDelayMs * 2 ** attempt;
      if (backoff > 0) await sleep(backoff);
    }
  }
  throw lastError ?? new Error('Request failed');
}
