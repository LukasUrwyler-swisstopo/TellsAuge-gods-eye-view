import { CITY_BY_ID } from './registry.js';

/**
 * @file Data-Info für eine Velo-Station: Station, Betreiber und die
 * GBFS-Dateien, aus denen die App sie liest.
 * @module layers/bikeshare/describe
 */

/**
 * @param {object} layerState Zustand des Layers (`_stationRenderMap`).
 * @param {string} pickedId Kennung der angeklickten Station.
 * @returns {object|null} `{ name, system, rows, links }`, oder null.
 */
export function describeBikeshareStation(layerState, pickedId) {
  const record = layerState?._stationRenderMap?.get?.(pickedId);
  if (!record) return null;
  const city = CITY_BY_ID.get(record.cityId);
  const rows = [
    ['Station', record.stationName],
    ['Station ID', record.stationId],
    ['System', city ? `${city.provider || ''} · ${city.city || city.id}`.replace(/^ · /, '') : record.cityId],
    ['Capacity', record.capacity],
    ['Bikes available', record.bikesAvailable],
    ['Docks available', record.docksAvailable],
  ].filter(([, value]) => value !== null && value !== undefined && value !== '');
  const links = [];
  if (city?.stationInformationUrl)
    links.push({ label: 'GBFS station_information.json', href: city.stationInformationUrl });
  if (city?.stationStatusUrl)
    links.push({ label: 'GBFS station_status.json', href: city.stationStatusUrl });
  return {
    name: record.stationName || record.stationId,
    rows,
    links,
    note: links.length ? 'Source: GBFS feed of the operator' : undefined,
  };
}

/**
 * Quelle des Layers für Data-Info: die GBFS-Feeds der Städte, die gerade
 * geladen sind (höchstens acht).
 * @param {object} layerState Zustand des Layers (`_activeCityIds`).
 * @returns {object|null} `{ links }`, oder null ohne geladene Stadt.
 */
export function describeBikeshareSource(layerState) {
  const links = [];
  for (const cityId of layerState?._activeCityIds || []) {
    const city = CITY_BY_ID.get(cityId);
    if (!city?.stationInformationUrl) continue;
    const provider = city.provider ? ` (${city.provider})` : '';
    links.push({ label: `GBFS: ${city.city || city.id}${provider}`, href: city.stationInformationUrl });
  }
  return links.length ? { links: links.slice(0, 8) } : null;
}
