import { collectionInfo } from './collectionInfo.js';
import { withPublicCopies } from './publicCopies.js';
import { msg, t } from '../i18n/index.js';
import { rasterMeasure } from '../import/heightRaster.js';
import { boxesOverlap, conceptScore } from './stacKeywords.js';
import { distanceTo } from './stacNearest.js';

/**
 * @file Zugriff auf STAC-Kataloge weltweit: Anbieterliste, Collections, Items
 * (APIs mit /search und statische catalog.json), Zeitspannen, Prüfung des
 * Browser-Zugriffs und Signieren (Planetary Computer). Ohne Oberfläche; diese
 * steht in stacSearchTool.js, die Auswahl nach Umkreis in stacCoverage.js.
 * @module gisTools/stacApi
 */

export const STAC_API = 'https://data.geo.admin.ch/api/stac/v1';
export const STAC_INDEX = 'https://stacindex.org/api/catalogs';
/** Kataloge anderer Himmelskörper: ihre Koordinaten liegen nicht auf der Erde. */
const NOT_EARTH = /cassini|rosetta|comet|\bmars\b|lunar|\bmoon\b/i;
const PC_TOKEN = 'https://planetarycomputer.microsoft.com/api/sas/v1/token/';
const MAX_ITEMS = 200;
const MAX_COLLECTIONS = 1500;
const MAX_TEXT = 200;
/** Statische Kataloge: höchstens so viele JSON-Abrufe je Suche, so viele gleichzeitig. */
const MAX_STATIC_FETCHES = 400;
const STATIC_PARALLEL = 8;
const clip = (text) => String(text ?? '').slice(0, MAX_TEXT);
/** Text für die Stichwortsuche: ganze Beschreibungen, sonst fände sie Wörter weiter hinten nicht. */
const MAX_SEARCH_TEXT = 4000;
export const searchText = (doc) => `${(Array.isArray(doc?.keywords) ? doc.keywords : []).join(' ')} ${String(doc?.description || '')}`.slice(0, MAX_SEARCH_TEXT);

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
export const urlKey = (url) => String(url || '').trim().replace(/\/+$/, '').toLowerCase();

export const THEMES = Object.freeze({
  all: msg('All'),
  heights: msg('Height rasters (DSM/DTM)'),
  pointcloud: msg('Height point clouds (DSM/DTM)'),
  ortho: msg('Orthophoto (DOP)'),
  eo: msg('Satellite (EO)'),
});

/**
 * Datenformate je Thema (Vorgabe von Lukas, 2026-12-27): Raster nur als COG oder GeoTIFF,
 * Punktwolken nur als COPC. Zu Satellitendaten gibt es neben Bildern auch
 * abgeleitete Vektordaten (z.B. Überflutungsflächen), aber keine Punktwolken.
 */
const THEME_FORMATS = Object.freeze({ heights: ['cog'], ortho: ['cog'], eo: ['all', 'cog', 'shapefile', 'geojson', 'kml'], pointcloud: ['copc'] });
export const formatsOf = (theme) => THEME_FORMATS[theme] ?? Object.keys(FORMATS);

/** Themen einer Collection aus Id, Titel, Stichworten und Beschreibung. */
export function collectionThemes(entry) {
  const name = `${entry?.id || ''} ${entry?.title || ''} ${(entry?.keywords || []).join(' ')}`;
  const about = String(entry?.description || '').slice(0, 400);
  const text = `${name} ${about}`.toLowerCase();
  const themes = [];
  // "DEM" gross oder in der Id: klein ist es im Deutschen der Artikel "dem". In der
  // Beschreibung zählen nur eindeutige Wörter ("in der Höhe von …" ist kein Höhenmodell).
  if (
    conceptScore({ id: entry?.id, title: entry?.title }, 'heights') > 1 ||
    /(dsm|dtm|elevation|height|höhe|hoehe|alti3d|surface3d|terrain|relief|arcticdem|rema\b|nasadem|cop-dem|geländemodell|gelaendemodell)/i.test(name) ||
    /dem\b/i.test(entry?.id || '') ||
    /DEM\b/.test(`${name} ${about}`) ||
    /(\bdsm\b|\bdtm\b|elevation|height (model|raster)|höhenmodell|höhenraster|terrainmodell|oberflächenmodell|geländemodell|alti3d|surface3d)/i.test(about)
  )
    themes.push('heights');
  if (conceptScore({ id: entry?.id, title: entry?.title }, 'ortho') > 1 || /(ortho|aerial|swissimage|\bq?dop\b|naip|luftbild|drone|uav|imagery)/.test(text)) themes.push('ortho');
  if (/(sentinel|landsat|modis|satellite|\bhls\b|\bspot\b|cbers|planet|swisseo|\baster|viirs|\bsar\b|radar)/.test(text)) themes.push('eo');
  if (/(point ?cloud|punktwolke|lidar|\blaz\b|copc)/.test(text)) themes.push('pointcloud');
  // Heisst die Collection selbst Punktwolke, ist sie kein Höhen-Raster, auch
  // wenn "Höhenmodell" im Namen steht (Rohdaten LIDAR des Kantons Bern).
  if (entry?.id && /(point ?cloud|punktwolke|\blaz\b|copc)/i.test(`${entry.id} ${entry.title || ''}`)) return themes.filter((theme) => theme !== 'heights');
  return themes;
}

/**
 * Themen und Suchtext aus gelesenen Items: viele Collections beschreiben sich
 * nur knapp ("Special flights"), ihre Dateien heissen aber "DOP-RGB-MOSAIC".
 * Für die Themen zählt nur der Name der Dateien; die Beschreibung nennt auch
 * Zutaten (Geländemodell eines Orthofotos).
 */
export function learnFromItems(items) {
  const assets = (items || []).flatMap((item) => Object.entries(item?.assets || {})).filter(([key, asset]) => !/thumb|preview|metadata/i.test(`${key} ${asset?.roles || ''}`));
  const names = [...new Set(assets.map(([key, asset]) => `${key} ${asset?.title || ''}`.replace(/_/g, ' ')))].join(' ');
  const notes = [...new Set(assets.map(([, asset]) => String(asset?.description || '').slice(0, 300)).filter(Boolean))].slice(0, 20).join(' ');
  return { themes: collectionThemes({ title: names }), text: `${names} ${notes}`.slice(0, MAX_SEARCH_TEXT) };
}

/** `s3://bucket/key` → HTTPS-Adresse (öffentliche AWS-Buckets). */
export function s3ToHttps(href) {
  const match = /^s3:\/\/([^/]+)\/(.+)$/.exec(String(href || ''));
  return match ? `https://${match[1]}.s3.amazonaws.com/${match[2]}` : href;
}

/**
 * Ob ein Asset als Layer zeigbar ist: GeoTIFF (COG oder gewöhnlich, Art 'cog'), COPC oder Vektordaten
 * (Shapefile im ZIP, GeoJSON, KML/KMZ; import/vectorAsset.js).
 */
export function assetKind(asset) {
  const type = String(asset?.type || '').toLowerCase();
  const href = String(asset?.href || '').toLowerCase().split('?')[0];
  if (type.includes('cloud-optimized') || (/geotiff|image\/tiff/.test(type) && !/\.(zip|gz|tar|tgz|7z|png|jpe?g)$/.test(href)) || (!type && /\.tiff?$/.test(href))) return 'cog';
  if (type.includes('copc') || /\.copc\.laz$/.test(href)) return 'copc';
  if ((/shape-?file/.test(type) && !/\.(shp|gz|7z)$/.test(href)) || /\.shp\.zip$/.test(href)) return 'shapefile';
  if (/\.geojson$/.test(href) || (type.includes('geo+json') && !/\.(gz|zip)$/.test(href))) return 'geojson';
  if (/\.kmz$/.test(href)) return 'kmz';
  if (/\.kml$/.test(href)) return 'kml';
  return null;
}

const VECTOR_KINDS = ['shapefile', 'geojson', 'kml', 'kmz'];
export const isVectorKind = (kind) => VECTOR_KINDS.includes(kind);

/** Datenformate zur Auswahl in der Suche: alles, was Tell’s Auge als Layer zeigen kann. */
export const FORMATS = Object.freeze({
  all: { label: msg('All'), kinds: null },
  cog: { label: msg('COG / GeoTIFF'), kinds: ['cog'] },
  copc: { label: msg('COPC (point cloud)'), kinds: ['copc'] },
  shapefile: { label: 'Shapefile', kinds: ['shapefile'] },
  geojson: { label: 'GeoJSON', kinds: ['geojson'] },
  kml: { label: 'KML / KMZ', kinds: ['kml', 'kmz'] },
});
const fits = (kind, format) => FORMATS[format]?.kinds?.includes(kind) ?? true;
/** Ob ein Item etwas hat, das sich im gewählten Format als Layer zeigen lässt. */
export const hasFormat = (item, format) => layerAssets(item).some((asset) => fits(asset.kind, format));

/** Formate einer Collection aus `item_assets`, oder null, wenn sie keine nennt. */
export function collectionKinds(doc) {
  const kinds = Object.values(doc?.item_assets ?? {})
    .map((asset) => assetKind(asset) ?? (/geotiff|image\/tiff/i.test(asset?.type || '') ? 'cog' : null))
    .filter(Boolean);
  return kinds.length ? [...new Set(kinds)] : null;
}

/**
 * Ob eine Collection das Format haben kann. Nennt der Katalog keine Formate,
 * entscheidet das Thema: COPC bei Punktwolken, COG nicht bei reinen Punktwolken.
 * Eine Collection, deren Items nichts Zeigbares haben, passt nie (Vorgabe von Lukas, 2026-12-28).
 */
export function collectionFits({ kinds = null, themes = [], partial = false }, format) {
  if (!FORMATS[format]?.kinds) return !kinds || kinds.length > 0 || partial;
  if (kinds?.some((kind) => fits(kind, format))) return true;
  // Nur ein Teil der Items gelesen: das Thema lässt das Format noch zu.
  if (kinds) return partial && ((format === 'copc' && themes.includes('pointcloud')) || (format === 'cog' && themes.some((theme) => theme !== 'pointcloud')));
  if (format === 'copc') return themes.includes('pointcloud');
  if (format === 'cog') return !(themes.length === 1 && themes[0] === 'pointcloud');
  return true;
}

const PREFERRED = ['visual', 'data', 'dsm', 'dtm', 'image', 'cog', 'rgb'];

/** Alle zeigbaren Assets eines Items (COG, COPC, Vektor; http(s) bzw. öffentliches S3). */
export function layerAssets(item) {
  return Object.entries(withPublicCopies(item)?.assets || {})
    .map(([key, asset]) => ({ key, ...asset, href: s3ToHttps(asset?.href), kind: assetKind(asset) }))
    .filter((asset) => asset.kind && typeof asset.href === 'string' && /^https?:\/\//.test(asset.href));
}

/**
 * Das Asset eines Items für "Als Layer": mit `key` dieses, sonst bevorzugt
 * visual/data/dsm …, dann die feinste Auflösung (`gsd`, früher `eo:gsd`); null, wenn keines taugt.
 */
export function layerAsset(item, key = null, format = 'all') {
  const assets = layerAssets(item).filter((asset) => fits(asset.kind, format));
  if (!assets.length) return null;
  const gsdOf = (asset) => Number(asset.gsd ?? asset['eo:gsd']) || 1e9;
  const derived = (asset) => Boolean(rasterMeasure(`${asset.key} ${asset.title ?? ''}`));
  if (key) return assets.find((asset) => asset.key === key) ?? null;
  const rank = (asset) => {
    const index = PREFERRED.indexOf(asset.key.toLowerCase());
    return index < 0 ? PREFERRED.length : index;
  };
  // Raster und Punktwolken vor Vektordaten desselben Items, Höhenmodell vor Neigung, Exposition und Relief.
  assets.sort((a, b) => isVectorKind(a.kind) - isVectorKind(b.kind) || derived(a) - derived(b) || rank(a) - rank(b) || gsdOf(a) - gsdOf(b));
  return assets[0];
}

/** Name eines Assets für Listen: der Titel ohne "Cloud-optimierte GeoTiff-Datei - ", sonst der Schlüssel. */
export function assetLabel(asset) {
  const title = String(asset?.title || '').replace(/^.*?(?:datei|file)\s+[-–]\s+/i, '').trim();
  return clip(title && title.length <= 80 ? title : asset?.key || '');
}

/** Ein Item kurz: Id, Collection, Datum, Bewölkung, Assets, Rechteck. */
export function itemSummary(item, key = null) {
  const asset = layerAsset(item, key);
  const date = clip(item?.properties?.datetime || item?.properties?.start_datetime || item?.properties?.created || '').slice(0, 10);
  const gsd = Number(asset?.gsd ?? asset?.['eo:gsd'] ?? item?.properties?.gsd);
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
          ...extentOf(entry),
          kinds: collectionKinds(entry),
          // Für die Stichwortsuche: Stichworte und Anfang der Beschreibung.
          text: searchText(entry),
          info: collectionInfo(entry),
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

const overlaps = (a, b) => !a || !b || boxesOverlap(a, b);

/**
 * Räumliche und zeitliche Ausdehnung einer Collection: `boxes` [W, S, O, N]
 * (mehrere: das erste Rechteck ist nach STAC die Hülle der übrigen) und
 * `years` [von, bis] (bis null = laufend). Einzelne Kataloge vertauschen
 * Länge und Breite; das ist an Breiten über 90° erkennbar.
 */
export function extentOf(doc) {
  const all = (doc?.extent?.spatial?.bbox || [])
    .map(boxOf)
    .filter(Boolean)
    .map((box) => (Math.abs(box[1]) > 90 || Math.abs(box[3]) > 90 ? [box[1], box[0], box[3], box[2]] : box));
  const [from, to] = (doc?.extent?.temporal?.interval?.[0] || []).map((value) => Number(String(value ?? '').slice(0, 4)) || null);
  return { boxes: all.length > 1 ? all.slice(1) : all, years: from || to ? [from ?? null, to ?? null] : null };
}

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
    const title = clip(link.title || href.replace(/\/(catalog|collection)\.json$/i, '').split('/').pop() || href).replace(/_(catalog|collection)\.json$/i, '');
    list.push({ id: href, title, themes: collectionThemes({ id: href, title }), cloud: /sentinel-2|landsat/i.test(title), static: true });
  }
  if (!list.length && (root?.links || []).some((link) => link?.rel === 'item')) {
    const title = clip(root.title || root.id || api);
    list.push({ id: api, title, themes: collectionThemes(root), cloud: false, static: true });
  }
  return list.sort((a, b) => a.title.localeCompare(b.title));
}

/**
 * Kachelsammlungen: Manche Kataloge (OpenTopography: COP30, AW3D30, NASADEM,
 * SRTM …) führen die ganze Welt als ein Item mit Tausenden Dateien, jede mit
 * eigener `bbox`. Daraus wird je Datei im Rechteck ein eigenes Item, das
 * Nächste zu dessen Mitte zuerst; ohne Datei dort eine leere Liste. Andere Items bleiben, wie sie sind.
 */
export function splitTiles(item, bbox) {
  const tiles = Object.entries(item?.assets || {})
    .filter(([, asset]) => assetKind(asset))
    .map(([key, asset]) => ({ key, asset, box: boxOf(asset.bbox) }));
  if (tiles.some(({ box }) => !box) || new Set(tiles.map(({ box }) => String(box))).size < 2) return [item];
  return tiles
    .filter(({ box }) => overlaps(box, bbox))
    .sort((a, b) => distanceTo(a.box, bbox) - distanceTo(b.box, bbox))
    .map(({ key, asset, box: [w, s, e, n] }) => ({
      ...item,
      id: key.replace(/\.tiff?$/i, ''),
      bbox: [w, s, e, n],
      geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] },
      assets: { data: asset },
    }));
}

/**
 * Items einer Collection eines statischen Katalogs im Rechteck [W, S, O, N]:
 * Kinder (bis 3 Stufen) und Items werden durchlaufen, Teile ausserhalb des
 * Ausschnitts übersprungen; höchstens MAX_STATIC_FETCHES Abrufe. Relative
 * Asset-Adressen werden gegen das Item aufgelöst.
 * @returns {Promise<{items: object[], more: boolean, partial: boolean}>}
 */
export async function searchStaticItems({ href, bbox, from = '', to = '', maxCloud = null, key = null, maxItems = MAX_ITEMS, maxFetches = MAX_STATIC_FETCHES, fetchImpl, signal }) {
  const range = datetimeRange(from, to);
  const [t0, t1] = range ? range.split('/').map((value) => (value === '..' ? null : Date.parse(value))) : [null, null];
  const items = [];
  const queue = [{ href, depth: 0 }];
  const seen = new Set();
  let fetched = 0;
  while (queue.length && items.length < maxItems && fetched < maxFetches) {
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
      if (!found || items.length >= maxItems) continue;
      const { entry, doc } = found;
      if (doc?.type === 'Feature') {
        if (!overlaps(boxOf(doc.bbox), bbox)) continue;
        const props = doc.properties || {};
        const when = Date.parse(props.datetime || props.end_datetime || props.start_datetime || '');
        if (Number.isFinite(when) && ((t0 !== null && when < t0) || (t1 !== null && when > t1))) continue;
        const cloud = Number(props['eo:cloud_cover']);
        if (Number.isFinite(maxCloud) && Number.isFinite(cloud) && cloud > maxCloud) continue;
        for (const asset of Object.values(doc.assets || {})) if (asset && typeof asset.href === 'string') asset.href = resolveHref(s3ToHttps(asset.href), entry.href) || asset.href;
        // Links des Items absolut (Data-Info: STAC Browser, Collection, Lizenz).
        const links = (Array.isArray(doc.links) ? doc.links : []).filter((link) => link?.rel !== 'self').map((link) => ({ ...link, href: resolveHref(link?.href, entry.href) || link?.href }));
        doc.links = [...links, { rel: 'self', href: entry.href }];
        items.push(...splitTiles(doc, bbox).slice(0, maxItems - items.length).map((part) => itemSummary(part, key)));
        continue;
      }
      // Katalog oder Collection: ausserhalb des Ausschnitts nicht weiter.
      const { boxes } = extentOf(doc);
      if (boxes.length && !boxes.some((box) => overlaps(box, bbox))) continue;
      for (const link of doc?.links || []) {
        const next = resolveHref(link?.href, entry.href);
        if (!next) continue;
        if (link.rel === 'item') queue.push({ href: next, depth: entry.depth + 1 });
        else if (link.rel === 'child' && entry.depth < 3) queue.push({ href: next, depth: entry.depth + 1 });
      }
    }
  }
  return { items, more: items.length >= maxItems, partial: queue.length > 0, fetched };
}

/** Ein Datum als 2023-03-13; liest 13.03.2023, 13.3.23, 13032023 und ISO, sonst ''. */
export function isoDate(text) {
  const value = String(text ?? '').trim();
  const swiss = /^(\d{1,2})[.\s/-](\d{1,2})[.\s/-](\d{4}|\d{2})$/.exec(value) || /^(\d{2})(\d{2})(\d{4})$/.exec(value);
  const iso = swiss ? `${swiss[3].length === 2 ? `20${swiss[3]}` : swiss[3]}-${swiss[2].padStart(2, '0')}-${swiss[1].padStart(2, '0')}` : value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : '';
}
/** Schweizer Schreibweise: 2023-03-13 → 13.03.2023; anderes bleibt. */
export const swissDate = (iso) => String(iso ?? '').replace(/^(\d{4})-(\d{2})-(\d{2}).*$/, '$3.$2.$1');

/** Zeitspanne für `datetime` aus "2023", "13.03.2023" oder "2023-03-13"; null ohne Angabe. */
export function datetimeRange(from, to) {
  const start = (text, end) => {
    const value = String(text || '').trim();
    if (!value) return '..';
    if (/^\d{4}$/.test(value)) return end ? `${value}-12-31T23:59:59Z` : `${value}-01-01T00:00:00Z`;
    const date = isoDate(value);
    if (date) return end ? `${date}T23:59:59Z` : `${date}T00:00:00Z`;
    throw new Error(t('Please enter dates as 13.03.2023 or 2023.'));
  };
  const a = start(from, false);
  const b = start(to || (/^\d{4}$/.test(String(from || '').trim()) && !to ? from : ''), true);
  return a === '..' && b === '..' ? null : `${a}/${b}`;
}

/**
 * Items einer Collection im Rechteck [W, S, O, N], höchstens `MAX_ITEMS` je
 * Aufruf; `next` ist die Adresse der nächsten Seite für "Mehr laden" (`start`).
 */
export async function searchItems({ api = STAC_API, collection, bbox, year = null, from = '', to = '', maxCloud = null, key = null, start = null, fetchImpl, signal }) {
  const params = new URLSearchParams({ collections: collection, bbox: bbox.map((v) => v.toFixed(5)).join(','), limit: '100' });
  const range = Number.isInteger(year) ? `${year}-01-01T00:00:00Z/${year}-12-31T23:59:59Z` : datetimeRange(from, to);
  if (range) params.set('datetime', range);
  const items = [];
  let url = start || `${api.replace(/\/$/, '')}/search?${params}`;
  let pages = 0;
  // Ganze Seiten, damit "Mehr laden" nichts überspringt.
  while (url && items.length < MAX_ITEMS && pages < 6) {
    pages += 1;
    const response = await fetchImpl(url, { signal });
    if (!response.ok) throw new Error(`STAC: HTTP ${response.status}`);
    const page = await response.json();
    for (const feature of page.features || []) {
      const cloud = Number(feature?.properties?.['eo:cloud_cover']);
      if (Number.isFinite(maxCloud) && Number.isFinite(cloud) && cloud > maxCloud) continue;
      items.push(itemSummary(feature, key));
    }
    const next = (page.links || []).find((link) => link.rel === 'next');
    url = next && (!next.method || next.method === 'GET') ? next.href : null;
  }
  return { items, more: Boolean(url), next: url };
}

/** Öffentliche Kataloge aus dem STAC Index (APIs und statische), ohne die schon ausgewählten. */
export async function fetchIndexProviders({ fetchImpl, signal } = {}) {
  const response = await fetchImpl(STAC_INDEX, { signal });
  if (!response.ok) throw new Error(`STAC Index: HTTP ${response.status}`);
  const list = await response.json();
  const known = new Set(STAC_PROVIDERS.map((entry) => urlKey(entry.url)));
  return (Array.isArray(list) ? list : [])
    .filter((entry) => entry?.access === 'public' && /^https:\/\//.test(entry.url) && !NOT_EARTH.test(`${entry.slug} ${entry.title}`) && !known.has(urlKey(entry.url)))
    .slice(0, 300)
    .map((entry) => {
      const url = String(entry.url).replace(/\/$/, '');
      return { id: `index:${clip(entry.slug || entry.id)}`, group: 'index', title: clip(entry.title), url, static: !entry.isApi || isStaticCatalogUrl(url), themes: clip(entry.summary).slice(0, 140), access: 'free', index: true };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

// v2: Server ohne CORS liest jetzt der lokale Server (publicCopies.js), alte Absagen gelten nicht mehr.
const ACCESS_KEY = 'gev-stac-access-3';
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
          } catch (error) {
            // Nur langsam: nichts merken, später nochmals prüfen.
            return error?.name === 'TimeoutError' ? undefined : false;
          }
        })().then((ok) => {
          if (ok !== undefined) set(key, ok);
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
