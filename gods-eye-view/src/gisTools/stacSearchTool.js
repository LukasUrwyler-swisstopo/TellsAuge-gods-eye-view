import { formatNumber, msg, t } from '../i18n/index.js';
import { IMPORTED_LAYERS_ID, ImportError } from '../import/importedLayers.js';
import { openLayerGroup } from '../ui/layerPanel/groupState.js';
import { boxesOverlap, expandQuery, rankFields } from './stacKeywords.js';

/**
 * @file Ribbon ▸ Suche ▸ STAC-Suche (neben dem STAC-Spezialbefliegungen
 * Katalog), wie die STAC-Suche von RustGIS (crates/tiles/src/stac.rs; hier
 * neu geschrieben), für STAC-APIs weltweit:
 * 1. Anbieter wählen (Dropdown nach Gruppen): Schweiz (swisstopo, Kanton
 *    Bern, Swiss Data Cube), Höhenmodelle/LiDAR, Orthofotos, Satelliten und
 *    Fernerkundung weltweit, dazu alle öffentlichen Kataloge des STAC Index
 *    (stacindex.org) oder eine eigene Adresse. Neben STAC-APIs (/search)
 *    auch statische Kataloge (catalog.json): Kinder und Items werden
 *    begrenzt durchlaufen und nach dem Kartenausschnitt gefiltert.
 * 2. Collection wählen (Dropdown, Filter nach Thema). Collections, deren
 *    Dateien der Browser nicht lesen darf (CORS, Konto nötig), werden im
 *    Hintergrund erkannt (ein Item, ein Byte des Assets) und nicht gelistet.
 *    Ein Stichwortfeld
 *    (deutsch oder englisch, mit Synonymen, gisTools/stacKeywords.js) ordnet
 *    beide Dropdowns: beste Anbieter zuoberst, passende Collections zuerst.
 * 3. Im Kartenausschnitt suchen (Datum von/bis, höchste Bewölkung).
 * 4. Je Item hinzoomen, ein Asset als Layer zeigen (COG jedes Systems bzw.
 *    COPC in LV95, über "Importierte Layer") oder herunterladen. Assets des
 *    Planetary Computer werden mit einem kostenlosen SAS-Token signiert.
 * Antworten sind fremde Eingaben: Mengen und Texte sind begrenzt.
 * @module gisTools/stacSearchTool
 */

export const STAC_API = 'https://data.geo.admin.ch/api/stac/v1';
export const STAC_INDEX = 'https://stacindex.org/api/catalogs';
const PC_TOKEN = 'https://planetarycomputer.microsoft.com/api/sas/v1/token/';
const MAX_ITEMS = 100;
const MAX_COLLECTIONS = 1500;
const MAX_TEXT = 200;
/** Statische Kataloge: höchstens so viele JSON-Abrufe je Suche, so viele gleichzeitig. */
const MAX_STATIC_FETCHES = 400;
const STATIC_PARALLEL = 8;
const clip = (text) => String(text ?? '').slice(0, MAX_TEXT);

/** Gruppen der Anbieterliste (Dropdown), in dieser Reihenfolge. */
export const PROVIDER_GROUPS = Object.freeze({
  ch: msg('Switzerland'),
  heights: msg('Elevation models (DSM/DTM) and LiDAR'),
  ortho: msg('Orthophotos and aerial imagery'),
  eo: msg('Satellites and remote sensing (worldwide)'),
  index: msg('More catalogues (STAC Index)'),
});

/**
 * Ausgewählte Anbieter, je Gruppe. `access`: 'free' (Daten direkt lesbar)
 * oder 'login' (Suche frei, Daten nur mit Konto). `sign`: Planetary-
 * Computer-Token. `static`: statischer Katalog (catalog.json, ohne /search).
 * `area`: Gebiet regionaler Anbieter [W, S, O, N] (WGS84), für den Rang.
 * `trusted`: Assets geprüft lesbar (keine Zugriffsprüfung je Collection).
 * Alle geprüft: erreichbar und für den Browser freigegeben (CORS).
 */
export const STAC_PROVIDERS = Object.freeze([
  // Schweiz
  { id: 'swisstopo', group: 'ch', trusted: true, area: [5.9, 45.8, 10.5, 47.9], title: 'swisstopo · data.geo.admin.ch', url: STAC_API, themes: msg('Heights, orthophotos, point clouds, swissEO (Switzerland)'), access: 'free' },
  { id: 'kanton-bern', group: 'ch', area: [6.86, 46.32, 8.46, 47.35], title: 'Kanton Bern · Geoportal', url: 'https://geofiles.be.ch/geoportal/pub/stac/de/catalog.json', static: true, themes: msg('LiDAR DTM and DSM 50 cm, orthophotos and geodata of the canton (COG)'), access: 'free' },
  { id: 'swiss-data-cube', group: 'ch', area: [5.9, 45.8, 10.5, 47.9], title: 'Swiss Data Cube (UNEP/GRID-Geneva)', url: 'https://explorer.swissdatacube.org/stac', themes: msg('Sentinel-2, Landsat, swissALTI3D, SWISSIMAGE, ASTER DEM, land use (Switzerland)'), access: 'free' },
  // Höhenmodelle und LiDAR
  { id: 'pgc', group: 'heights', title: 'Polar Geospatial Center (PGC)', url: 'https://stac.pgc.umn.edu/api/v1', themes: msg('ArcticDEM, REMA surface models (polar regions)'), access: 'free' },
  { id: 'opentopography', group: 'heights', title: 'OpenTopography', url: 'https://portal.opentopography.org/stac/raster_catalog.json', static: true, themes: msg('Lidar and global elevation models (worldwide)'), access: 'free' },
  { id: 'linz-elevation', group: 'heights', area: [166, -47.5, 179, -34], title: 'LINZ · New Zealand Elevation', url: 'https://nz-elevation.s3.ap-southeast-2.amazonaws.com/catalog.json', static: true, themes: msg('LiDAR DEM and DSM 1 m (New Zealand, COG)'), access: 'free' },
  { id: 'canada', group: 'heights', area: [-141, 41.7, -52, 83.1], title: 'Canadian Geospatial Data Collections', url: 'https://datacube.services.geo.ca/stac/api', themes: msg('Elevation models (HRDEM), land cover (Canada)'), access: 'free' },
  { id: 'paituli', group: 'heights', area: [19, 59.5, 31.6, 70.1], title: 'Paituli (Finland)', url: 'https://paituli.csc.fi/geoserver/ogc/stac/v1', themes: msg('Elevation models, orthophotos, satellite data (Finland)'), access: 'free' },
  { id: 'indiana', group: 'heights', area: [-88.1, 37.8, -84.8, 41.8], title: 'IGIO · Indiana LiDAR', url: 'https://stac.gisdata.in.gov', themes: msg('LiDAR elevation models and point clouds (Indiana, USA)'), access: 'free' },
  { id: 'kyfromabove', group: 'heights', area: [-89.6, 36.5, -81.9, 39.2], title: 'KyFromAbove · Kentucky', url: 'https://spved5ihrl.execute-api.us-west-2.amazonaws.com', themes: msg('Aerial photos, elevation models and point clouds (Kentucky, USA)'), access: 'free' },
  // Orthofotos und Luftbilder
  { id: 'openaerialmap', group: 'ortho', title: 'OpenAerialMap', url: 'https://api.imagery.hotosm.org/stac', themes: msg('Drone and aerial orthophotos (worldwide, open)'), access: 'free' },
  { id: 'kagis', group: 'ortho', area: [12.6, 46.35, 15.1, 47.15], title: 'KAGIS Kärnten', url: 'https://gis.ktn.gv.at/api/stac/v1', themes: msg('Orthophotos and terrain models (Carinthia, Austria)'), access: 'free' },
  { id: 'dop-ni', group: 'ortho', area: [6.6, 51.3, 11.6, 53.9], title: 'Digitale Orthophotos Niedersachsen', url: 'https://dop.stac.lgln.niedersachsen.de', themes: msg('Orthophotos (Lower Saxony, Germany)'), access: 'free' },
  { id: 'linz-imagery', group: 'ortho', area: [166, -47.5, 179, -34], title: 'LINZ · New Zealand Imagery', url: 'https://nz-imagery.s3.ap-southeast-2.amazonaws.com/catalog.json', static: true, themes: msg('Aerial and satellite orthophotos (New Zealand, COG)'), access: 'free' },
  { id: 'canada-spot', group: 'ortho', area: [-141, 41.7, -52, 83.1], title: 'SPOT Orthoimages of Canada', url: 'https://canada-spot-ortho.s3.amazonaws.com/canada_spot_orthoimages/catalog.json', static: true, themes: msg('SPOT orthoimages 2005–2010 (Canada)'), access: 'free' },
  // Satelliten und Fernerkundung weltweit
  { id: 'planetary-computer', group: 'eo', title: 'Microsoft Planetary Computer', url: 'https://planetarycomputer.microsoft.com/api/stac/v1', themes: msg('Sentinel-1/2, Landsat, Copernicus DEM, ALOS, land cover (worldwide)'), access: 'free', sign: 'pc' },
  { id: 'earth-search', group: 'eo', title: 'Earth Search · Element 84 (AWS)', url: 'https://earth-search.aws.element84.com/v1', themes: msg('Sentinel-2 L2A, Landsat, Copernicus DEM (worldwide)'), access: 'free' },
  { id: 'cdse', group: 'eo', title: 'Copernicus Data Space Ecosystem (ESA)', url: 'https://stac.dataspace.copernicus.eu/v1', themes: msg('All Sentinel missions, Copernicus DEM (data only with an account)'), access: 'login' },
  { id: 'dlr-eoc', group: 'eo', title: 'DLR Earth Observation Center', url: 'https://geoservice.dlr.de/eoc/ogc/stac/v1', themes: msg('TanDEM-X, World Settlement Footprint, Sentinel and Landsat products (DLR)'), access: 'free' },
  { id: 'eodc', group: 'eo', title: 'EODC · Earth Observation Data Centre', url: 'https://stac.eodc.eu/api/v1', themes: msg('Sentinel-1/2/3 and derived products (EODC, Vienna)'), access: 'free' },
  { id: 'nasa-lpdaac', group: 'eo', title: 'NASA LP DAAC (CMR-STAC)', url: 'https://cmr.earthdata.nasa.gov/stac/LPCLOUD', themes: msg('HLS, ASTER GDEM, NASADEM, MODIS (data only with an Earthdata login)'), access: 'login' },
  { id: 'earth-genome', group: 'eo', title: 'Earth Genome', url: 'https://stac.earthgenome.org', themes: msg('Sentinel-2 L2A temporal mosaics (worldwide)'), access: 'free' },
  { id: 'inpe-bdc', group: 'eo', area: [-74, -34, -34, 5.3], title: 'INPE Brazil Data Cube', url: 'https://data.inpe.br/bdc/stac/v1', themes: msg('CBERS, Amazonia-1, Sentinel-2, Landsat data cubes (Brazil)'), access: 'free' },
  { id: 'cbers-aws', group: 'eo', area: [-82, -56, -34, 13], title: 'CBERS and Amazonia-1 on AWS', url: 'https://stac.scitekno.com.br/v100', themes: msg('CBERS-4/4A and Amazonia-1 images (South America)'), access: 'free' },
  { id: 'deafrica', group: 'eo', area: [-26, -35, 64, 38], title: 'Digital Earth Africa', url: 'https://explorer.digitalearth.africa/stac', themes: msg('Landsat and Sentinel analysis-ready data (Africa)'), access: 'free' },
  { id: 'maxar-open', group: 'eo', title: 'Maxar Open Data', url: 'https://maxar-opendata.s3.amazonaws.com/events/catalog.json', static: true, themes: msg('Very high resolution satellite images of disaster events (worldwide)'), access: 'free' },
  { id: 'capella-open', group: 'eo', title: 'Capella Space Open Data', url: 'https://capella-open-data.s3.us-west-2.amazonaws.com/stac/catalog.json', static: true, themes: msg('SAR radar images (worldwide samples)'), access: 'free' },
  { id: 'umbra-open', group: 'eo', title: 'Umbra Open Data', url: 'https://umbra-open-data-catalog.s3.amazonaws.com/stac/catalog.json', static: true, themes: msg('SAR radar images (worldwide samples)'), access: 'free' },
  { id: 'destine', group: 'eo', title: 'Destination Earth Data Lake', url: 'https://hda.data.destination-earth.eu/stac/v2', themes: msg('Copernicus and Destination Earth data (data only with an account)'), access: 'login' },
]);

/** Ob eine Adresse auf einen statischen Katalog zeigt (…/catalog.json u. ä.). */
export const isStaticCatalogUrl = (url) => /\.json(\?|#|$)/i.test(String(url || ''));

/** Adresse ohne abschliessenden Schrägstrich, klein: zum Vergleich von Anbietern. */
const urlKey = (url) => String(url || '').trim().replace(/\/+$/, '').toLowerCase();

export const THEMES = Object.freeze({
  all: msg('All'),
  heights: msg('Heights (DSM/DTM)'),
  ortho: msg('Orthophotos'),
  eo: msg('Satellite / EO'),
  pointcloud: msg('Point clouds'),
});

/** Themen einer Collection aus Id, Titel, Stichworten und Beschreibung. */
export function collectionThemes(entry) {
  const text = `${entry?.id || ''} ${entry?.title || ''} ${(entry?.keywords || []).join(' ')} ${String(entry?.description || '').slice(0, 400)}`.toLowerCase();
  const themes = [];
  if (/(dem\b|dsm|dtm|elevation|height|höhe|hoehe|alti3d|surface3d|terrain|relief|arcticdem|rema\b|nasadem|cop-dem|geländemodell|gelaendemodell)/.test(text)) themes.push('heights');
  if (/(ortho|aerial|swissimage|\bdop\b|naip|luftbild|drone|uav|imagery)/.test(text)) themes.push('ortho');
  if (/(sentinel|landsat|modis|satellite|\bhls\b|spot|cbers|planet|swisseo|aster|viirs|\bsar\b|radar)/.test(text)) themes.push('eo');
  if (/(point ?cloud|punktwolke|lidar|\blaz\b|copc)/.test(text)) themes.push('pointcloud');
  return themes;
}

/** `s3://bucket/key` → HTTPS-Adresse (öffentliche AWS-Buckets). */
export function s3ToHttps(href) {
  const match = /^s3:\/\/([^/]+)\/(.+)$/.exec(String(href || ''));
  return match ? `https://${match[1]}.s3.amazonaws.com/${match[2]}` : href;
}

/** Ob ein Asset als Layer zeigbar ist: COG (GeoTIFF) oder COPC. */
export function assetKind(asset) {
  const type = String(asset?.type || '').toLowerCase();
  const href = String(asset?.href || '').toLowerCase().split('?')[0];
  if (type.includes('cloud-optimized') || (type.includes('geotiff') && /\.tiff?$/.test(href)) || (!type && /\.tiff?$/.test(href))) return 'cog';
  if (type.includes('copc') || /\.copc\.laz$/.test(href)) return 'copc';
  return null;
}

const PREFERRED = ['visual', 'data', 'dsm', 'dtm', 'image', 'cog', 'rgb'];

/** Alle zeigbaren Assets eines Items (COG/COPC, http(s) bzw. öffentliches S3). */
export function layerAssets(item) {
  return Object.entries(item?.assets || {})
    .map(([key, asset]) => ({ key, ...asset, href: s3ToHttps(asset?.href), kind: assetKind(asset) }))
    .filter((asset) => asset.kind && typeof asset.href === 'string' && /^https?:\/\//.test(asset.href));
}

/**
 * Das Asset eines Items für "Als Layer": mit `key` dieses, sonst bevorzugt
 * visual/data/dsm …, dann die feinste Auflösung (`eo:gsd`); null, wenn keines taugt.
 */
export function layerAsset(item, key = null) {
  const assets = layerAssets(item);
  if (!assets.length) return null;
  if (key) return assets.find((asset) => asset.key === key) ?? null;
  const rank = (asset) => {
    const index = PREFERRED.indexOf(asset.key.toLowerCase());
    return index < 0 ? PREFERRED.length : index;
  };
  assets.sort((a, b) => rank(a) - rank(b) || (Number(a['eo:gsd']) || Infinity) - (Number(b['eo:gsd']) || Infinity));
  return assets[0];
}

/** Ein Item kurz: Id, Collection, Datum, Bewölkung, Assets, Rechteck. */
export function itemSummary(item, key = null) {
  const asset = layerAsset(item, key);
  const date = clip(item?.properties?.datetime || item?.properties?.start_datetime || item?.properties?.created || '').slice(0, 10);
  const gsd = Number(asset?.['eo:gsd'] ?? item?.properties?.gsd);
  const cloud = Number(item?.properties?.['eo:cloud_cover']);
  return {
    id: clip(item?.id),
    collection: clip(item?.collection),
    date,
    cloud: Number.isFinite(cloud) ? cloud : null,
    bbox: Array.isArray(item?.bbox) && item.bbox.length >= 4 && item.bbox.slice(0, 4).every(Number.isFinite) ? (item.bbox.length >= 6 ? [item.bbox[0], item.bbox[1], item.bbox[3], item.bbox[4]] : item.bbox.slice(0, 4)) : null,
    asset: asset ? { href: asset.href, kind: asset.kind, key: clip(asset.key), gsd: Number.isFinite(gsd) ? gsd : null } : null,
    keys: layerAssets(item).map((entry) => clip(entry.key)).slice(0, 40),
    assets: Object.keys(item?.assets || {}).length,
    raw: item,
  };
}

/** Alle Collections einer STAC-API (seitenweise über `next`). */
export async function fetchCollections({ api = STAC_API, fetchImpl, signal } = {}) {
  const list = [];
  let url = `${api.replace(/\/$/, '')}/collections?limit=100`;
  const seen = new Set();
  while (url && list.length < MAX_COLLECTIONS && !seen.has(url)) {
    seen.add(url);
    const response = await fetchImpl(url, { signal });
    if (!response.ok) throw new Error(`STAC: HTTP ${response.status}`);
    const page = await response.json();
    for (const entry of page.collections || [])
      if (entry?.id)
        list.push({
          id: clip(entry.id),
          title: clip(entry.title || entry.id),
          themes: collectionThemes(entry),
          cloud: Boolean(entry?.summaries?.['eo:cloud_cover'] || /sentinel-2|landsat|s2/i.test(entry.id)),
          // Für die Stichwortsuche: Stichworte und Anfang der Beschreibung.
          text: clip(`${(Array.isArray(entry.keywords) ? entry.keywords : []).join(' ')} ${String(entry.description || '')}`),
        });
    url = (page.links || []).find((link) => link.rel === 'next')?.href || null;
  }
  return list.sort((a, b) => a.title.localeCompare(b.title));
}

/** Eine relative Adresse gegen ihre Basis auflösen; nur https(s) zählt. */
function resolveHref(href, base) {
  try {
    const url = new URL(String(href || ''), base).href;
    return /^https?:\/\//.test(url) ? url : null;
  } catch {
    return null;
  }
}

/** [W, S, O, N] aus einem STAC-Rechteck (2D oder 3D); null, wenn unbrauchbar. */
function boxOf(bbox) {
  if (!Array.isArray(bbox) || bbox.length < 4) return null;
  const box = bbox.length >= 6 ? [bbox[0], bbox[1], bbox[3], bbox[4]] : bbox.slice(0, 4);
  return box.every(Number.isFinite) ? box : null;
}

const overlaps = (a, b) => !a || !b || (a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1]);

/**
 * Collections eines statischen Katalogs: die Kinder des Wurzelkatalogs, mit
 * dem Titel aus dem Link (ein Abruf). Id ist die Adresse des Kindes. Ein
 * Katalog ohne Kinder, aber mit Items, ist selbst die einzige Collection.
 */
export async function fetchStaticCollections({ api, fetchImpl, signal } = {}) {
  const response = await fetchImpl(api, { signal });
  if (!response.ok) throw new Error(`STAC: HTTP ${response.status}`);
  const root = await response.json();
  const list = [];
  for (const link of root?.links || []) {
    if (link?.rel !== 'child' || list.length >= MAX_COLLECTIONS) continue;
    const href = resolveHref(link.href, api);
    if (!href) continue;
    const title = clip(link.title || href.replace(/\/(catalog|collection)\.json$/i, '').split('/').pop() || href);
    list.push({ id: href, title, themes: collectionThemes({ id: href, title }), cloud: /sentinel-2|landsat/i.test(title), static: true });
  }
  if (!list.length && (root?.links || []).some((link) => link?.rel === 'item')) {
    const title = clip(root.title || root.id || api);
    list.push({ id: api, title, themes: collectionThemes(root), cloud: false, static: true });
  }
  return list.sort((a, b) => a.title.localeCompare(b.title));
}

/**
 * Items einer Collection eines statischen Katalogs im Rechteck [W, S, O, N]:
 * Kinder (bis 3 Stufen) und Items werden durchlaufen, Teile ausserhalb des
 * Ausschnitts übersprungen; höchstens MAX_STATIC_FETCHES Abrufe. Relative
 * Asset-Adressen werden gegen das Item aufgelöst.
 * @returns {Promise<{items: object[], more: boolean, partial: boolean}>}
 */
export async function searchStaticItems({ href, bbox, from = '', to = '', maxCloud = null, key = null, fetchImpl, signal }) {
  const range = datetimeRange(from, to);
  const [t0, t1] = range ? range.split('/').map((value) => (value === '..' ? null : Date.parse(value))) : [null, null];
  const items = [];
  const queue = [{ href, depth: 0 }];
  const seen = new Set();
  let fetched = 0;
  while (queue.length && items.length < MAX_ITEMS && fetched < MAX_STATIC_FETCHES) {
    const batch = [];
    while (queue.length && batch.length < STATIC_PARALLEL) {
      const next = queue.shift();
      if (!seen.has(next.href)) {
        seen.add(next.href);
        batch.push(next);
      }
    }
    fetched += batch.length;
    const docs = await Promise.all(
      batch.map(async (entry) => {
        try {
          const response = await fetchImpl(entry.href, { signal });
          return response.ok ? { entry, doc: await response.json() } : null;
        } catch (error) {
          if (error?.name === 'AbortError') throw error;
          return null;
        }
      }),
    );
    for (const found of docs) {
      if (!found || items.length >= MAX_ITEMS) continue;
      const { entry, doc } = found;
      if (doc?.type === 'Feature') {
        if (!overlaps(boxOf(doc.bbox), bbox)) continue;
        const props = doc.properties || {};
        const when = Date.parse(props.datetime || props.end_datetime || props.start_datetime || '');
        if (Number.isFinite(when) && ((t0 !== null && when < t0) || (t1 !== null && when > t1))) continue;
        const cloud = Number(props['eo:cloud_cover']);
        if (Number.isFinite(maxCloud) && Number.isFinite(cloud) && cloud > maxCloud) continue;
        for (const asset of Object.values(doc.assets || {})) if (asset && typeof asset.href === 'string') asset.href = resolveHref(s3ToHttps(asset.href), entry.href) || asset.href;
        items.push(itemSummary(doc, key));
        continue;
      }
      // Katalog oder Collection: ausserhalb des Ausschnitts nicht weiter.
      if (!overlaps(boxOf(doc?.extent?.spatial?.bbox?.[0]), bbox)) continue;
      for (const link of doc?.links || []) {
        const next = resolveHref(link?.href, entry.href);
        if (!next) continue;
        if (link.rel === 'item') queue.push({ href: next, depth: entry.depth + 1 });
        else if (link.rel === 'child' && entry.depth < 3) queue.push({ href: next, depth: entry.depth + 1 });
      }
    }
  }
  return { items, more: items.length >= MAX_ITEMS, partial: queue.length > 0 };
}

/** Zeitspanne für `datetime` aus "2023" bzw. "2023-05-01"; null ohne Angabe. */
export function datetimeRange(from, to) {
  const start = (text, end) => {
    const value = String(text || '').trim();
    if (!value) return '..';
    if (/^\d{4}$/.test(value)) return end ? `${value}-12-31T23:59:59Z` : `${value}-01-01T00:00:00Z`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return end ? `${value}T23:59:59Z` : `${value}T00:00:00Z`;
    throw new Error(t('Please enter dates as 2023 or 2023-05-01.'));
  };
  const a = start(from, false);
  const b = start(to || (/^\d{4}$/.test(String(from || '').trim()) && !to ? from : ''), true);
  return a === '..' && b === '..' ? null : `${a}/${b}`;
}

/** Items einer Collection im Rechteck [W, S, O, N], höchstens `MAX_ITEMS`. */
export async function searchItems({ api = STAC_API, collection, bbox, year = null, from = '', to = '', maxCloud = null, key = null, fetchImpl, signal }) {
  const params = new URLSearchParams({ collections: collection, bbox: bbox.map((v) => v.toFixed(5)).join(','), limit: '50' });
  const range = Number.isInteger(year) ? `${year}-01-01T00:00:00Z/${year}-12-31T23:59:59Z` : datetimeRange(from, to);
  if (range) params.set('datetime', range);
  const items = [];
  let url = `${api.replace(/\/$/, '')}/search?${params}`;
  let pages = 0;
  while (url && items.length < MAX_ITEMS && pages < 6) {
    pages += 1;
    const response = await fetchImpl(url, { signal });
    if (!response.ok) throw new Error(`STAC: HTTP ${response.status}`);
    const page = await response.json();
    for (const feature of page.features || []) {
      if (items.length >= MAX_ITEMS) break;
      const cloud = Number(feature?.properties?.['eo:cloud_cover']);
      if (Number.isFinite(maxCloud) && Number.isFinite(cloud) && cloud > maxCloud) continue;
      items.push(itemSummary(feature, key));
    }
    const next = (page.links || []).find((link) => link.rel === 'next');
    url = next && (!next.method || next.method === 'GET') ? next.href : null;
  }
  return { items, more: Boolean(url) };
}

/** Öffentliche Kataloge aus dem STAC Index (APIs und statische), ohne die schon ausgewählten. */
export async function fetchIndexProviders({ fetchImpl, signal } = {}) {
  const response = await fetchImpl(STAC_INDEX, { signal });
  if (!response.ok) throw new Error(`STAC Index: HTTP ${response.status}`);
  const list = await response.json();
  const known = new Set(STAC_PROVIDERS.map((entry) => urlKey(entry.url)));
  return (Array.isArray(list) ? list : [])
    .filter((entry) => entry?.access === 'public' && /^https:\/\//.test(entry.url) && !known.has(urlKey(entry.url)))
    .slice(0, 300)
    .map((entry) => {
      const url = String(entry.url).replace(/\/$/, '');
      return { id: `index:${clip(entry.slug || entry.id)}`, group: 'index', title: clip(entry.title), url, static: !entry.isApi || isStaticCatalogUrl(url), themes: clip(entry.summary).slice(0, 140), access: 'free', index: true };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

const ACCESS_KEY = 'gev-stac-access';
const ACCESS_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const ACCESS_PARALLEL = 6;
const ACCESS_MAX_PROBES = 400;

function browserStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Ob der Browser die Dateien eines Asset-Servers lesen darf: ein Byte per
 * Range-Abruf (CORS; 401/403 = nur mit Konto). Je Server und je Collection
 * im Browser gemerkt (7 Tage), damit nicht jedes Mal geprüft wird.
 */
export function createAccessChecker({ fetchImpl, storage = browserStorage(), now = () => Date.now() } = {}) {
  let saved = {};
  try {
    saved = JSON.parse(storage?.getItem(ACCESS_KEY) || '{}') || {};
  } catch {
    saved = {};
  }
  const pending = new Map();
  const fresh = (entry) => entry && now() - entry.at < ACCESS_MAX_AGE_MS;
  function set(key, ok) {
    saved[key] = { ok: Boolean(ok), at: now() };
    try {
      storage?.setItem(ACCESS_KEY, JSON.stringify(saved));
    } catch {
      /* Speicher voll oder gesperrt: nur für diese Sitzung */
    }
  }
  const get = (key) => (fresh(saved[key]) ? saved[key].ok : undefined);
  /** Darf der Browser von diesem Server lesen? (am Beispiel `href`) */
  function host(href) {
    let url;
    try {
      url = new URL(href);
    } catch {
      return Promise.resolve(false);
    }
    const key = `host:${url.host}`;
    const known = get(key);
    if (known !== undefined) return Promise.resolve(known);
    if (!pending.has(key))
      pending.set(
        key,
        (async () => {
          try {
            const response = await fetchImpl(href, { headers: { Range: 'bytes=0-1' }, cache: 'no-store' });
            return response.ok || response.status === 206;
          } catch {
            return false;
          }
        })().then((ok) => {
          set(key, ok);
          pending.delete(key);
          return ok;
        }),
      );
    return pending.get(key);
  }
  return { get, set, host };
}

/**
 * Zugriff auf eine Collection einer STAC-API: das erste Item, sein Asset
 * für "Als Layer", dessen Server. true/false; null = unbekannt (kein Item,
 * kein COG/COPC) – solche bleiben gelistet (Herunterladen geht).
 */
export async function probeCollectionAccess({ api, collection, checker, fetchImpl, signal }) {
  const key = `col:${urlKey(api)}|${collection}`;
  const known = checker.get(key);
  if (known !== undefined) return known;
  const response = await fetchImpl(`${api.replace(/\/$/, '')}/collections/${encodeURIComponent(collection)}/items?limit=1`, { signal });
  if (!response.ok) return null;
  const page = await response.json();
  const feature = (page?.features || [])[0];
  const asset = feature ? layerAsset(feature) : null;
  if (!asset) return null;
  const ok = await checker.host(asset.href);
  checker.set(key, ok);
  return ok;
}

/** Signierer für Assets des Planetary Computer (Token je Collection, gemerkt). */
export function createPcSigner(fetchImpl) {
  const tokens = new Map();
  return (collection) => async (url) => {
    let entry = tokens.get(collection);
    if (!entry || Date.now() > entry.until) {
      const response = await fetchImpl(`${PC_TOKEN}${encodeURIComponent(collection)}`);
      if (!response.ok) throw new Error(`Planetary Computer token: HTTP ${response.status}`);
      const body = await response.json();
      const expiry = Date.parse(body['msft:expiry']);
      entry = { token: body.token, expiry: body['msft:expiry'], until: Number.isFinite(expiry) ? expiry - 120_000 : Date.now() + 20 * 60_000 };
      tokens.set(collection, entry);
    }
    return { url: `${url.split('?')[0]}?${entry.token}`, expiry: entry.expiry };
  };
}

export function createStacSearchTool(ctx) {
  let state = null;
  let controller = null;
  let indexProviders = null;
  const collectionsByApi = new Map();
  const signPc = createPcSigner((...args) => ctx.fetchImpl(...args));
  const access = createAccessChecker({ fetchImpl: (...args) => ctx.fetchImpl(...args) });
  let probeToken = 0;
  let probing = false;

  const providers = () => [...STAC_PROVIDERS, ...(indexProviders || [])];
  const provider = () =>
    state.providerId === 'custom'
      ? state.customUrl
        ? { id: 'custom', title: state.customUrl, url: state.customUrl, static: isStaticCatalogUrl(state.customUrl), access: 'free' }
        : null
      : providers().find((entry) => entry.id === state.providerId) || null;
  const collections = () => collectionsByApi.get(provider()?.url) || null;
  /**
   * Collections nach Thema, dann nach Stichwort geordnet (beste zuerst).
   * `matched`: null ohne Stichwort, sonst die Zahl der Treffer (0 = keine,
   * dann bleibt die ganze Liste).
   */
  const filtered = () => {
    // Ohne Zugriff (CORS, Konto): nicht gelistet.
    const list = (collections() || []).filter((entry) => entry.access !== false && (state.theme === 'all' || entry.themes.includes(state.theme)));
    const query = expandQuery(state.keyword);
    if (!query.length) return { list, matched: null };
    const ranked = list
      .map((entry) => ({ entry, rank: rankFields(entry, query) }))
      .filter((scored) => scored.rank > 0)
      .sort((a, b) => b.rank - a.rank || a.entry.title.localeCompare(b.entry.title))
      .map((scored) => scored.entry);
    return ranked.length ? { list: ranked, matched: ranked.length } : { list, matched: 0 };
  };
  /**
   * Bei einem Stichwort die beste Collection wählen: immer, solange sie
   * automatisch gewählt war (beim Tippen folgt sie dem Wort), sonst nur,
   * wenn die von Hand gewählte nicht passt.
   */
  function pickBestCollection() {
    const { list, matched } = filtered();
    if (!matched) return;
    if (state.autoCollection || !list.some((entry) => entry.id === state.collection)) {
      if (state.collection !== list[0].id) state.items = null;
      state.collection = list[0].id;
      state.autoCollection = true;
    }
  }
  const providerLabel = (entry) => `${entry.title}${entry.static ? ` · ${t('static')}` : ''}${entry.access === 'login' ? ` (${t('account needed')})` : ''}`;
  const providerHint = (entry) => (entry.index ? entry.themes : t(entry.themes || ''));
  const hiddenCount = () => (collections() || []).filter((entry) => entry.access === false).length;
  const collectionLabel = (entry) => (entry.static || entry.title === entry.id ? entry.title : `${entry.title} (${entry.id})`);
  const providerFields = (entry) => ({
    title: entry.title,
    id: `${entry.id} ${entry.url}`,
    text: `${entry.themes || ''} ${entry.index ? '' : t(entry.themes || '')} ${t(PROVIDER_GROUPS[entry.group || 'index'] || '')}`,
  });
  /**
   * Die obersten Anbieter: mit Stichwort die besten Treffer (Titel, Themen,
   * schon geladene Collections; regionale im Kartenausschnitt höher),
   * ohne Stichwort die regionalen, die den Kartenausschnitt abdecken.
   */
  function topProviders() {
    const view = ctx.area?.()?.wgs84 || null;
    const query = expandQuery(state.keyword);
    if (!query.length) return { label: t('Covering the map view'), list: view ? providers().filter((entry) => entry.area && boxesOverlap(entry.area, view)) : [] };
    const scored = providers()
      .map((entry) => {
        let rank = rankFields(providerFields(entry), query);
        const hits = (collectionsByApi.get(entry.url) || []).filter((collection) => rankFields(collection, query) > 0).length;
        if (hits) rank += 10 + Math.min(6, hits);
        if (rank > 0 && entry.area && view) rank += boxesOverlap(entry.area, view) ? 6 : -4;
        return { entry, rank };
      })
      .filter((item) => item.rank > 0)
      .sort((a, b) => b.rank - a.rank)
      .slice(0, 8);
    return { label: t('Best matches for "{q}"', { q: state.keyword.trim() }), list: scored.map((item) => item.entry) };
  }
  /** Dropdown der Anbieter: oberste Treffer, dann die Gruppen, zuletzt die eigene Adresse. */
  const providerOptions = (top) => {
    const option = (entry, group) => ({ value: entry.id, label: providerLabel(entry), hint: providerHint(entry), group });
    const shown = new Set(top.list.map((entry) => entry.id));
    return [
      ...top.list.map((entry) => option(entry, top.label)),
      ...Object.keys(PROVIDER_GROUPS).flatMap((group) =>
        providers()
          .filter((entry) => (entry.group || 'index') === group && !shown.has(entry.id))
          .map((entry) => option(entry, t(PROVIDER_GROUPS[group]))),
      ),
      { value: 'custom', label: t('Own STAC API or catalog.json (enter the address) …'), group: t('Own address') },
    ];
  };
  /** Dropdown der Collections (gefiltert); die gewählte bleibt immer drin. */
  const collectionOptions = (list, chosen) => {
    const options = list.slice(0, 800).map((entry) => ({ value: entry.id, label: collectionLabel(entry) }));
    if (chosen && !list.includes(chosen)) options.unshift({ value: chosen.id, label: collectionLabel(chosen) });
    if (!chosen) options.unshift({ value: '', label: collections() ? t('— choose a collection —') : t('Loading collections …') });
    return options;
  };

  function present() {
    if (!state) {
      ctx.publish('stac-search', { open: false, icon: 'travel_explore', startLabel: t('New STAC search') });
      return;
    }
    const current = provider();
    const { list, matched } = filtered();
    const top = topProviders();
    const chosen = (collections() || []).find((entry) => entry.id === state.collection);
    const keys = [...new Set((state.items || []).flatMap((item) => item.keys))].sort();
    ctx.publish('stac-search', {
      open: true,
      note: t('Search STAC catalogues worldwide in the map view: choose a provider (DSM, DTM, orthophotos, satellite and EO data), then a collection. COG of any coordinate system and COPC in LV95 can be shown as layers (Imported layers) and used by every tool.'),
      fields: [
        {
          id: 'keyword',
          type: 'text',
          label: t('Keyword'),
          value: state.keyword,
          placeholder: t('e.g. elevation model, orthophoto, Sentinel, glacier, Bern'),
          hint: state.keyword.trim()
            ? top.list.length
              ? t('Best providers: {names}', { names: top.list.slice(0, 3).map((entry) => entry.title).join(' · ') })
              : t('No provider matches this keyword; try another word (German or English).')
            : t('Sorts providers and collections; German or English, e.g. "Höhenmodell" also finds DEM, DSM and swissALTI3D.'),
        },
        {
          id: 'provider',
          type: 'select',
          label: t('Provider'),
          value: state.providerId,
          options: providerOptions(top),
          hint: current
            ? `${current.id === 'custom' ? (current.static ? t('Static catalogue') : t('STAC API')) : providerHint(current)} · ${current.url}`
            : state.providerId === 'custom'
              ? t('Paste the address of a STAC API (…/stac/v1) or of a static catalogue (…/catalog.json) and press Enter.')
              : indexProviders
                ? t('{n} providers', { n: formatNumber(providers().length) })
                : t('Loading the STAC Index …'),
        },
        ...(state.providerId === 'custom'
          ? [{ id: 'customUrl', type: 'text', label: t('Address'), value: state.customText, placeholder: 'https://…/stac/v1 · https://…/catalog.json', submit: 'loadCustom' }]
          : []),
        { id: 'theme', type: 'segmented', label: t('Theme'), value: state.theme, options: Object.entries(THEMES).map(([value, label]) => ({ value, label: t(label) })) },
        {
          id: 'collection',
          type: 'select',
          label: t('Collection'),
          value: state.collection ?? '',
          options: collectionOptions(list, chosen),
          disabled: !collections()?.length,
          hint: collections()
            ? `${matched
              ? t('{n} matching collections, best first', { n: formatNumber(matched) })
              : matched === 0
                ? t('No collection of this provider matches the keyword; the best providers are at the top of the provider list.')
                : t('{n} of {total} collections', { n: formatNumber(list.length), total: formatNumber(collections().length) })
              }${hiddenCount() ? ` · ${t('{n} without access hidden (CORS or account needed)', { n: formatNumber(hiddenCount()) })}` : ''}${probing ? ` · ${t('checking access …')}` : ''}`
            : current
              ? t('Loading collections …')
              : '',
        },
        { id: 'from', type: 'text', label: t('From (year or date, optional)'), value: state.from, placeholder: '2023', submit: 'search' },
        { id: 'to', type: 'text', label: t('To (optional)'), value: state.to, placeholder: '2024-06-30', submit: 'search' },
        ...(chosen?.cloud || state.theme === 'eo' ? [{ id: 'cloud', type: 'number', label: t('Max. cloud cover (%)'), value: state.maxCloud, min: 0, max: 100, step: 5 }] : []),
        ...(keys.length > 1 ? [{ id: 'assetKey', type: 'select', label: t('Asset for "As layer"'), value: state.assetKey, options: [{ value: 'auto', label: t('Automatic (visual, data …)') }, ...keys.map((key) => ({ value: key, label: key }))] }] : []),
      ],
      busy: Boolean(controller),
      progress: null,
      message: state.message,
      actions: [
        { id: 'close', label: t('Close') },
        { id: 'search', label: t('Search in the map view'), primary: true, icon: 'travel_explore', disabled: Boolean(controller) || !state.collection || !current },
      ],
      list: state.items
        ? {
            title: t('Items'),
            empty: t('No items of this collection in the map view.'),
            items: state.items.map((item) => {
              const asset = layerAsset(item.raw, state.assetKey === 'auto' ? null : state.assetKey);
              return {
                id: item.id,
                title: item.id,
                subtitle: [item.date, item.cloud != null ? `☁ ${formatNumber(item.cloud, { maximumFractionDigits: 0 })} %` : '', asset ? `${asset.key} · ${asset.kind.toUpperCase()}` : t('no COG/COPC'), `${item.assets} ${t('assets')}`].filter(Boolean).join(' · '),
                click: 'zoom',
                buttons: [
                  { id: 'zoom', icon: 'zoom_in_map', label: t('Zoom to the item') },
                  { id: 'layer', icon: 'layers', label: t('Show as layer (Imported layers)'), disabled: !asset },
                  { id: 'download', icon: 'download', label: t('Download the asset'), disabled: !asset },
                ],
              };
            }),
          }
        : null,
    });
  }

  async function loadIndex() {
    if (indexProviders) return;
    try {
      indexProviders = await fetchIndexProviders({ fetchImpl: ctx.fetchImpl });
    } catch (error) {
      console.warn('[STAC] index failed:', error);
      indexProviders = [];
    }
    present();
  }

  async function loadCollections() {
    const current = provider();
    if (!current || collectionsByApi.has(current.url)) return;
    try {
      const list = current.static
        ? await fetchStaticCollections({ api: current.url, fetchImpl: ctx.fetchImpl })
        : await fetchCollections({ api: current.url, fetchImpl: ctx.fetchImpl });
      collectionsByApi.set(current.url, list);
      // Bekannter Zugriff gleich, der Rest im Hintergrund.
      for (const entry of list) {
        const known = access.get(`col:${urlKey(current.url)}|${entry.id}`);
        if (known !== undefined) entry.access = known;
      }
      void probeCollections(current, list);
      if (state && !list.some((entry) => entry.id === state.collection)) {
        state.collection = list.find((entry) => entry.id === 'ch.swisstopo.swissalti3d')?.id ?? null;
      }
      if (state && state.keyword.trim()) {
        pickBestCollection();
      }
    } catch (error) {
      if (state) state.message = { kind: 'error', text: t('The STAC collections could not be loaded ({error}).', { error: error?.message || error }) };
    }
    present();
  }

  /**
   * Zugriff der Collections im Hintergrund prüfen (je ein Item und ein Byte
   * des Assets, 6 gleichzeitig); ohne Zugriff verschwinden sie aus der Liste.
   * Statische Kataloge, signierte und geprüfte Anbieter werden nicht geprüft.
   */
  async function probeCollections(current, list) {
    if (!current || current.static || current.sign || current.trusted) return;
    const token = (probeToken += 1);
    const queue = list.filter((entry) => entry.access === undefined).slice(0, ACCESS_MAX_PROBES);
    if (!queue.length) return;
    probing = true;
    present();
    let next = 0;
    let refresh = null;
    const update = () => {
      refresh ||= setTimeout(() => {
        refresh = null;
        if (token === probeToken && state) {
          if ((collections() || []).find((entry) => entry.id === state.collection)?.access === false) {
            state.collection = null;
            state.autoCollection = true;
            pickBestCollection();
          }
          present();
        }
      }, 400);
    };
    const worker = async () => {
      while (next < queue.length && token === probeToken && state) {
        const entry = queue[next];
        next += 1;
        try {
          const ok = await probeCollectionAccess({ api: current.url, collection: entry.id, checker: access, fetchImpl: ctx.fetchImpl });
          entry.access = ok === null ? 'unknown' : ok;
          if (ok === false) update();
        } catch {
          entry.access = 'unknown';
        }
      }
    };
    await Promise.all(Array.from({ length: ACCESS_PARALLEL }, worker));
    if (token === probeToken) {
      probing = false;
      update();
    }
  }

  function chooseProvider(id) {
    probeToken += 1;
    probing = false;
    state.items = null;
    state.message = null;
    state.providerId = id === 'custom' || providers().some((entry) => entry.id === id) ? id : 'swisstopo';
    state.collection = null;
    state.autoCollection = true;
    // Schon geladen: mit Stichwort gleich die beste Collection.
    if (state.keyword.trim() && collections()) pickBestCollection();
    present();
    void loadCollections();
  }

  /** Eigene Adresse übernehmen (Enter oder kurz nach dem Tippen). */
  let customTimer = null;
  function useCustomUrl() {
    clearTimeout(customTimer);
    const value = state.customText.trim().replace(/\/$/, '');
    if (!/^https:\/\/\S+$/.test(value) || value === state.customUrl) return;
    state.customUrl = value;
    state.collection = null;
    state.items = null;
    state.message = null;
    present();
    void loadCollections();
  }

  function chooseCollection(id) {
    if ((collections() || []).some((entry) => entry.id === id)) {
      state.collection = id;
      state.autoCollection = false;
    }
    state.items = null;
    present();
  }

  async function search() {
    const bbox = ctx.area()?.wgs84;
    const current = provider();
    if (!bbox || !state.collection || !current) return;
    controller?.abort();
    controller = new AbortController();
    const own = controller;
    state.message = { kind: 'info', text: t('Searching …') };
    state.items = null;
    present();
    try {
      const maxCloud = state.maxCloud === '' || state.maxCloud == null ? null : Number(state.maxCloud);
      const { items, more, partial } = current.static
        ? await searchStaticItems({ href: state.collection, bbox, from: state.from, to: state.to, maxCloud, fetchImpl: ctx.fetchImpl, signal: own.signal })
        : await searchItems({ api: current.url, collection: state.collection, bbox, from: state.from, to: state.to, maxCloud, fetchImpl: ctx.fetchImpl, signal: own.signal });
      state.items = items;
      state.message = items.length
        ? { kind: more ? 'warn' : 'ok', text: more ? t('The first {n} items; zoom in for fewer.', { n: items.length }) : t('{n} items', { n: items.length }) }
        : partial
          ? { kind: 'warn', text: t('Static catalogue: only part of it was searched and nothing lies in the map view yet. Zoom to the area of the collection and search again.') }
          : null;
      if (current.access === 'login' && items.length) state.message = { kind: 'warn', text: t('{n} items found; this provider gives the data only with an account, so layers may fail.', { n: items.length }) };
    } catch (error) {
      if (error?.name !== 'AbortError') state.message = { kind: 'error', text: error?.message || String(error) };
    } finally {
      if (controller === own) controller = null;
      present();
    }
  }

  /** Signierer des Anbieters für ein Item (nur Planetary Computer), sonst null. */
  const signerFor = (item) => (provider()?.sign === 'pc' ? signPc(item.collection || state.collection) : null);

  async function showAsLayer(item) {
    const module = ctx.dataManager?.layers?.get(IMPORTED_LAYERS_ID)?.module;
    const asset = layerAsset(item.raw, state.assetKey === 'auto' ? null : state.assetKey);
    if (!module?.importUrl || !asset) return;
    const name = `${item.id}${asset.key && asset.key !== 'data' ? ` · ${asset.key}` : ''}`;
    state.message = { kind: 'info', text: t('Loading "{name}" …', { name }) };
    present();
    try {
      const result = await module.importUrl({ url: asset.href, name, kind: asset.kind, sign: signerFor(item), date: item.raw?.properties || null });
      await ctx.dataManager.setEnabled(IMPORTED_LAYERS_ID, true, { origin: 'user' });
      openLayerGroup('group:Imported layers');
      module.flyTo?.(result.id);
      state.message = { kind: 'ok', text: t('"{name}" is listed under Imported layers in Data Layers.', { name }) };
    } catch (error) {
      state.message = { kind: 'error', text: error instanceof ImportError ? error.message : error?.message || String(error) };
      // Kein Zugriff (CORS, 401/403): diese Collection nicht mehr listen.
      if (/CORS|\b40[13]\b/.test(state.message.text) && provider() && !provider().static) {
        access.set(`col:${urlKey(provider().url)}|${state.collection}`, false);
        const entry = (collections() || []).find((candidate) => candidate.id === state.collection);
        if (entry) entry.access = false;
        state.message.text += ` ${t('This collection is no longer listed.')}`;
      }
    }
    present();
  }

  async function download(item) {
    const asset = layerAsset(item.raw, state.assetKey === 'auto' ? null : state.assetKey);
    if (!asset) return;
    try {
      const sign = signerFor(item);
      const href = sign ? (await sign(asset.href)).url : asset.href;
      globalThis.open?.(href, '_blank', 'noopener');
    } catch (error) {
      state.message = { kind: 'error', text: error?.message || String(error) };
      present();
    }
  }

  return {
    id: 'stac-search',
    open() {
      state ||= { providerId: 'swisstopo', customText: '', customUrl: '', theme: 'all', collection: 'ch.swisstopo.swissalti3d', autoCollection: true, keyword: '', from: '', to: '', maxCloud: 30, assetKey: 'auto', items: null, message: null };
      present();
      void loadIndex();
      void loadCollections();
    },
    close() {
      controller?.abort();
      controller = null;
      clearTimeout(customTimer);
      state = null;
      present();
    },
    get isOpen() {
      return Boolean(state);
    },
    field(id, value) {
      if (!state) return;
      if (id === 'provider') return chooseProvider(value);
      if (id === 'collection') return chooseCollection(value);
      if (id === 'customUrl') {
        state.customText = String(value).slice(0, 500);
        clearTimeout(customTimer);
        customTimer = setTimeout(() => state && useCustomUrl(), 900);
        return;
      }
      if (id === 'theme') state.theme = value;
      else if (id === 'keyword') {
        state.keyword = String(value).slice(0, 80);
        pickBestCollection();
      }
      else if (id === 'from') state.from = String(value).slice(0, 10);
      else if (id === 'to') state.to = String(value).slice(0, 10);
      else if (id === 'cloud') state.maxCloud = Math.max(0, Math.min(100, Number(value)));
      else if (id === 'assetKey') state.assetKey = value;
      present();
    },
    action(id, payload) {
      if (!state) return;
      if (id === 'search') void search();
      else if (id === 'loadCustom') useCustomUrl();
      else if (id === 'close') this.close();
      else {
        const item = state.items?.find((entry) => entry.id === payload);
        if (!item) return;
        if (id === 'zoom' && item.bbox) ctx.flyToBbox(item.bbox);
        else if (id === 'layer') void showAsLayer(item);
        else if (id === 'download') void download(item);
      }
    },
    present,
  };
}
