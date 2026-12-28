import { openMeteoAdapter } from './openMeteo.js';
import { usgsAdapter } from './usgs.js';
import { noaaTidesAdapter } from './noaaTides.js';
import { inaturalistAdapter } from './inaturalist.js';

export const ADAPTERS = [
  openMeteoAdapter,
  usgsAdapter,
  noaaTidesAdapter,
  inaturalistAdapter,
];

export function adapterById(id) {
  return ADAPTERS.find((adapter) => adapter.id === id) ?? null;
}

export {
  openMeteoAdapter,
  usgsAdapter,
  noaaTidesAdapter,
  inaturalistAdapter,
};
