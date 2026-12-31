import { MAX_IMPORT_ENTITIES, MAX_IMPORT_POSITIONS } from '../data/geoFileImport.js';
import { formatNumber, t } from '../i18n/index.js';
import { crsFor } from '../data/crsRegistry.js';
import { readGeoPackage } from './geopackageReader.js';
import { MAX_VECTOR_BYTES, inverseFor, shapefilesToGeoJson, shapefileZipToGeoJson } from './vectorAsset.js';

/**
 * @file Lokale GeoPackages (OGC 12-128) und Shapefiles (im ZIP oder als lose
 * Dateien) für "Add Data": jede Tabelle wird eine GeoJSON-Datei in WGS 84, die
 * der übliche Import (ui/geoFileImport.js) weiterliest. Zu grosse Tabellen
 * werden auf den Kartenausschnitt beschränkt (ganze Objekte).
 * @module import/vectorFiles
 */

const PARTS = /\.(shp|dbf|cpg|prj)$/i;
/** Beilagen eines Shapefiles ohne eigenen Inhalt für die Karte. */
const IGNORED = /\.(shx|sbn|sbx|qix|qmd|qpj|shp\.xml)$/i;
const stemOf = (name) => name.replace(PARTS, '').toLowerCase();
const countOf = (geometry) => {
  let n = 0;
  const walk = (list) => (typeof list?.[0] === 'number' ? (n += 1) : list?.forEach(walk));
  if (geometry.type === 'GeometryCollection') for (const part of geometry.geometries) n += countOf(part);
  else walk(geometry.coordinates);
  return n;
};

const toFile = (name, features) => new File([JSON.stringify({ type: 'FeatureCollection', features })], `${name.replace(/[\\/:*?"<>|]+/g, '_')}.geojson`, { type: 'application/geo+json' });

async function geoPackageFiles(file, { view, fetchImpl }) {
  let found;
  try {
    found = readGeoPackage(new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    throw new Error(t('The GeoPackage could not be read: it is damaged or encrypted.'), { cause: error });
  }
  if (!found.layers.length) throw new Error(found.tiles ? t('This GeoPackage only holds images; only vector tables can be read.') : t('That file has nothing to draw.'));
  const out = [];
  for (const layer of found.layers) {
    const project = await inverseFor(layer.epsg, fetchImpl);
    const fits = (features) => features.length <= MAX_IMPORT_ENTITIES && features.reduce((sum, { geometry }) => sum + countOf(geometry), 0) <= MAX_IMPORT_POSITIONS;
    let features = layer.read(project);
    let clipped = false;
    if (!fits(features) && view) {
      // Ausschnitt im System der Datei: die vier Ecken genügen für ein Suchrechteck.
      const crs = await crsFor(layer.epsg);
      const corners = [[view[0], view[1]], [view[2], view[1]], [view[2], view[3]], [view[0], view[3]]].map(([lon, lat]) => crs.forward(lon, lat));
      const [xs, ys] = [corners.map((p) => p[0]), corners.map((p) => p[1])];
      features = layer.read(project, { within: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
      clipped = true;
    }
    if (!fits(features)) throw new Error(t('Too many objects for one layer ({n}): zoom in and try again, only the map view is loaded then.', { n: formatNumber(features.length) }));
    if (features.length) out.push({ file: toFile(layer.name, features), clipped });
  }
  if (!out.length) throw new Error(t('No objects in the map view: move the map to the data and try again.'));
  return out;
}

/**
 * GeoPackages und Shapefiles in der Auswahl durch GeoJSON-Dateien ersetzen.
 * @param {File[]} chosen
 * @param {{view?: number[]|null, fetchImpl?: Function}} [options] `view`: Kartenausschnitt [W, S, O, N]
 * @returns {Promise<{files: File[], failed: {name: string, error: string}[], clipped: string[]}>}
 */
export async function expandVectorFiles(chosen, { view = null, fetchImpl = (...args) => globalThis.fetch(...args) } = {}) {
  const list = [...chosen];
  const [files, failed, clipped] = [[], [], []];
  const shapes = new Set(list.filter((file) => /\.shp$/i.test(file?.name ?? '')).map((file) => stemOf(file.name)));
  const take = async (file, read) => {
    try {
      if (file.size > MAX_VECTOR_BYTES) throw new Error(t('The file is larger than {size} MB: please download it instead.', { size: formatNumber(MAX_VECTOR_BYTES / 1024 / 1024) }));
      for (const part of await read()) {
        files.push(part.file);
        if (part.clipped) clipped.push(part.file.name);
      }
    } catch (error) {
      console.warn('[Import] vector file failed:', error);
      failed.push({ name: file.name, error: error?.message || String(error) });
    }
  };
  const asFiles = (layers) => layers.map(({ name, geojson, clipped: cut }) => ({ file: toFile(name, geojson.features), clipped: cut }));
  for (const file of list) {
    const name = String(file?.name ?? '');
    if (/\.gpkg$/i.test(name)) await take(file, () => geoPackageFiles(file, { view, fetchImpl }));
    else if (/\.zip$/i.test(name)) await take(file, async () => asFiles(await shapefileZipToGeoJson(new Uint8Array(await file.arrayBuffer()), { view, fetchImpl })));
    else if (/\.shp$/i.test(name)) {
      await take(file, async () => {
        const parts = list.filter((entry) => PARTS.test(entry?.name ?? '') && stemOf(entry.name) === stemOf(name));
        const entries = new Map(await Promise.all(parts.map(async (entry) => [entry.name, new Uint8Array(await entry.arrayBuffer())])));
        return asFiles(await shapefilesToGeoJson(entries, { view, fetchImpl }));
      });
    } else if (!(PARTS.test(name) && shapes.has(stemOf(name))) && !(shapes.size && IGNORED.test(name)) && !/\.(dbf|cpg)$/i.test(name)) files.push(file);
    else if (/\.(dbf|cpg)$/i.test(name) && !shapes.has(stemOf(name))) failed.push({ name, error: t('Choose this file together with its .shp file (same name).') });
  }
  return { files, failed, clipped };
}
