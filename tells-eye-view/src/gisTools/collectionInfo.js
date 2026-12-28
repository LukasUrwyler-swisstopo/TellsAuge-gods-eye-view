import { formatNumber, t } from '../i18n/index.js';
import { plainText } from '../import/stacInfo.js';

/**
 * @file Angaben zu einer STAC-Collection für den Hinweis beim Überfahren der
 * Auswahl (Vorgabe von Lukas, 2026-12-28): GSD (Ground Sampling Distance),
 * Koordinatensystem, Zeitraum, Herkunft, Lizenz, Beschreibung.
 *
 * Die GSD steht je nach Katalog an anderer Stelle: `summaries.gsd`, je Asset
 * (`gsd`, `eo:gsd`, `raster:bands`), im Item als `proj:transform`, oder nur im
 * Text ("LIDAR 50cm"). Woher sie stammt, bleibt vermerkt (`gsdFrom`); fehlt sie
 * überall, heisst es so, statt zu raten.
 * @module gisTools/collectionInfo
 */

const METRES_PER_DEGREE = 111_320;
/** Geografische Koordinatensysteme: Bildpunkte in Grad statt Meter. */
const GEOGRAPHIC = new Set([4326, 4258, 4269, 4979, 4150]);
const UNITS = { cm: 0.01, zentimeter: 0.01, centimeter: 0.01, centimetre: 0.01, km: 1000, m: 1, meter: 1, metre: 1 };
const NUMBER = String.raw`(\d+(?:[.,]\d+)?)`;
const UNIT = String.raw`(cm|km|m|zentimeter|(?:centi)?met(?:er|re))s?`;
const WORDS = String.raw`(?:resolution|auflösung|gsd|sampling distance|grid|raster|rasterweite|maschenweite|pixel|cell size|spacing)`;
/** Eine Grösse direkt vor oder nach einem Wort für Auflösung. */
const NEAR_WORD = new RegExp(String.raw`${NUMBER}[ -]?${UNIT}\b[^.\d]{0,24}\b${WORDS}|${WORDS}\b[^.\d]{0,24}?${NUMBER}[ -]?${UNIT}\b`, 'gi');
/** Im Titel genügt die Zahl mit Einheit, ausser sie meint eine Höhe ("at a height of 100 metres above …"). */
const IN_TITLE = new RegExp(String.raw`(?<!(?:height|depth|höhe|tiefe) (?:of|von))(?:^|[\s_(-])${NUMBER}[ -]?${UNIT}\b(?! (?:above|below|über|unter|deep|tief))`, 'gi');

const list = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);
/** Positive Zahlen, ohne Doppelte, feinste zuerst. */
function sizes(values) {
  const clean = values.map(Number).filter((value) => Number.isFinite(value) && value > 0).map((value) => Number(value.toPrecision(3)));
  return [...new Set(clean)].sort((a, b) => a - b);
}
/** Werte einer STAC-Zusammenfassung: Liste oder `{minimum, maximum}`. */
const summary = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? [value.minimum, value.maximum] : list(value));
const epsgOf = (source) =>
  [...summary(source?.['proj:epsg']), ...summary(source?.['proj:code'])].map((value) => Number(String(value ?? '').replace(/^EPSG:/i, ''))).filter((value) => Number.isInteger(value) && value > 0);

const isSideFile = ([key, asset]) => /thumb|preview|overview|metadata/i.test(`${key} ${asset?.roles || ''}`);
const assetSizes = (asset) => [asset?.gsd, asset?.['eo:gsd'], ...list(asset?.['raster:spatial_resolution']), ...list(asset?.['raster:bands']).map((band) => band?.spatial_resolution)];

/** Bildpunktgrösse aus `proj:transform` (Meter; Grad umgerechnet), sonst null. */
function transformSize(source, epsg) {
  const width = Math.abs(Number(source?.['proj:transform']?.[0]));
  if (!(width > 0) || !epsg) return null;
  return GEOGRAPHIC.has(epsg) ? width * METRES_PER_DEGREE : width;
}

/** GSD aus Titel oder Beschreibung; nur Zahlen mit Einheit neben einem Wort für Auflösung. */
export function gsdFromText(title, description) {
  const take = (text, pattern) =>
    [...String(text || '').matchAll(pattern)].map((match) => {
      const [number, unit] = match.slice(1).filter(Boolean);
      return Number(number.replace(',', '.')) * (UNITS[unit.toLowerCase()] ?? NaN);
    });
  const named = sizes(take(title, IN_TITLE));
  return named.length ? named : sizes(take(description, NEAR_WORD));
}

/** Die Angaben einer Collection aus ihrer STAC-Beschreibung. */
export function collectionInfo(doc) {
  const assets = Object.entries(doc?.item_assets || {}).filter((entry) => !isSideFile(entry)).map(([, asset]) => asset);
  const stated = sizes([...summary(doc?.summaries?.gsd), ...summary(doc?.summaries?.['eo:gsd'])]);
  const catalogue = stated.length ? stated : sizes(assets.flatMap(assetSizes));
  const gsd = catalogue.length ? catalogue : gsdFromText(doc?.title, doc?.description);
  return {
    id: String(doc?.id || ''),
    gsd,
    gsdFrom: catalogue.length ? 'catalogue' : gsd.length ? 'text' : null,
    epsg: [...new Set(epsgOf(doc?.summaries))],
    platforms: [...new Set([...list(doc?.summaries?.platform), ...list(doc?.summaries?.constellation)].map(String))].slice(0, 6),
    providers: [...new Set(list(doc?.providers).filter((entry) => entry?.name && !list(entry.roles).every((role) => role === 'host')).map((entry) => String(entry.name)))].slice(0, 3),
    license: String(doc?.license || ''),
    updated: String(doc?.updated || '').slice(0, 10),
    description: plainText(doc?.description),
  };
}

/** Was gelesene Items genauer sagen: GSD (statt der aus dem Text) und Koordinatensystem. */
export function infoFromItems(info, items) {
  const found = [];
  const codes = [];
  for (const item of items || []) {
    const own = epsgOf(item?.properties);
    codes.push(...own);
    const assets = Object.entries(item?.assets || {}).filter((entry) => !isSideFile(entry)).map(([, asset]) => asset);
    const direct = sizes([item?.properties?.gsd, item?.properties?.['eo:gsd'], ...assets.flatMap(assetSizes)]);
    for (const asset of assets) codes.push(...epsgOf(asset));
    found.push(...(direct.length ? direct : [item?.properties, ...assets].map((source) => transformSize(source, epsgOf(source)[0] ?? own[0]))));
  }
  const gsd = sizes(found);
  const base = info ?? collectionInfo(null);
  return {
    ...base,
    ...(base.gsdFrom !== 'catalogue' && gsd.length ? { gsd, gsdFrom: 'items' } : {}),
    epsg: base.epsg.length ? base.epsg : [...new Set(codes)],
  };
}

const size = (metres) => (metres >= 1000 ? `${formatNumber(metres / 1000, { maximumFractionDigits: 1 })} km` : `${formatNumber(metres, { maximumFractionDigits: metres < 1 ? 3 : 1 })} m`);
/** "0.5 m", "10 / 20 / 60 m", bei vielen "0.1 m – 2 m". */
export const gsdText = (gsd) => (!gsd?.length ? '' : gsd.length <= 4 ? gsd.map(size).join(' / ') : `${size(gsd[0])} – ${size(gsd.at(-1))}`);

/**
 * Der mehrzeilige Hinweis zu einer Collection.
 * @param {object} entry Eintrag aus stacApi.js / stacCoverage.js (`info`, `boxes` …)
 * @param {{provider?: string, years?: string, formats?: string[]}} [extra]
 */
export function infoText(entry, { provider = '', years = '', formats = [] } = {}) {
  const info = entry.info ?? collectionInfo(null);
  const row = (label, value) => (value ? `${label}: ${value}` : '');
  const source = info.gsdFrom === 'text' ? ` (${t('according to the description')})` : '';
  const epsg = info.epsg.slice(0, 4).map((code) => `EPSG:${code}`).join(', ');
  const box = entry.boxes?.length === 1 ? entry.boxes[0].map((value) => formatNumber(value, { maximumFractionDigits: 2 })) : null;
  const own = !info.license || /^(proprietary|other|various|unknown)$/i.test(info.license);
  return [
    entry.title,
    row(t('GSD (ground resolution)'), info.gsd.length ? `${gsdText(info.gsd)}${source}` : t('not stated in the catalogue')),
    row(t('Coordinate system'), epsg && `${epsg}${info.epsg.length > 4 ? ' …' : ''}`),
    row(t('Data format'), formats.join(', ')),
    row(t('Period'), years),
    row(t('Extent'), box && `W ${box[0]}° · S ${box[1]}° · ${t('E')} ${box[2]}° · N ${box[3]}°`),
    row(t('Satellite / sensor'), info.platforms.join(', ')),
    row(t('Producer'), info.providers.join(', ')),
    row(t('Provider'), provider),
    row(t('Licence'), own ? (info.license ? t('own terms of the provider (see the collection)') : '') : plainText(info.license, 100)),
    row(t('Published / updated'), info.updated.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3.$2.$1')),
    row('Id', info.id || entry.id),
    info.description && info.description !== entry.title ? `\n${info.description}` : '',
  ].filter(Boolean).join('\n');
}
