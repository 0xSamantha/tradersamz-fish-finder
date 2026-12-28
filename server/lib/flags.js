export const FEATURE_FLAGS = {
  forecast_v2: false,
  refresh_research: false,
  report_import: false,
  catch_log: false,
};

export function featureFlags(env = process.env) {
  const raw = String(env.FISH_FINDER_FLAGS ?? '').trim();
  if (!raw) return { ...FEATURE_FLAGS };
  const enabled = new Set(
    raw
      .split(/[,\s]+/)
      .map((part) => part.trim())
      .filter(Boolean),
  );
  const out = { ...FEATURE_FLAGS };
  for (const key of Object.keys(out)) {
    if (enabled.has(key) || enabled.has('all')) out[key] = true;
  }
  return out;
}

export function isFlagEnabled(name, env = process.env) {
  return Boolean(featureFlags(env)[name]);
}
