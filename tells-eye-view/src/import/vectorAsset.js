import { MAX_IMPORT_ENTITIES, MAX_IMPORT_POSITIONS, readZipEntries } from '../data/geoFileImport.js';
import { formatNumber, t } from '../i18n/index.js';
import { builtinInverse, dbfTable, epsgOfPrj, shapeGeometry, shapeRecords } from './shapefileReader.js';

/**
 * @file Vektor-Assets aus STAC als Dateien für den Import (ui/geoFileImport.js):
 * Shapefile im ZIP wird zu GeoJSON in WGS 84, GeoJSON und KML/KMZ gehen
 * unverändert weiter. Grosse Shapefiles werden auf den Kartenausschnitt
 * beschränkt (ganze Objekte, nicht zugeschnitten), damit der Import sie trägt.
 * @module import/vectorAsset
 */

export const MAX_VECTOR_BYTES = 100 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 500 * 1024 * 1024;
/** Der Import (geoFileImport.js) liest Dateien bis 50 MiB; etwas Luft lassen. */
const MAX_GEOJSON_BYTES = 48 * 1024 * 1024;

/** Datei lesen und bei `maxBytes` abbrechen, auch ohne Content-Length. */
async function readLimited(response, maxBytes) {
  const tooBig = () => new Error(t('The file is larger than {size} MB: please download it instead.', { size: formatNumber(maxBytes / 1024 / 1024) }));
  if (Number(response.headers?.get?.('content-length')) > maxBytes) {
    void response.body?.cancel?.().catch(() => {});
    throw tooBig();
  }
  const reader = response.body?.getReader?.();
  if (!reader) return new Uint8Array(await response.arrayBuffer());
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      void reader.cancel().catch(() => {});
      throw tooBig();
    }
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

/** Rückrechnung nach WGS 84: LV95 streng, sonst über proj4 (Definition von epsg.io). */
export async function inverseFor(epsg, fetchImpl) {
  const own = builtinInverse(epsg);
  if (own) return own;
  if (!epsg) throw new Error(t('The coordinate system of the shapefile is unknown.'));
  const { customProjection, transformerFor } = await import('../map2d/projections.js');
  const { inverse } = transformerFor(await customProjection(epsg, { fetchImpl }));
  return (x, y) => inverse([x, y]).slice(0, 2);
}

/** Ob ein Rechteck der Datei den Ausschnitt [W, S, O, N] berührt. */
function touches([x0, y0, x1, y1], project, [west, south, east, north]) {
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => project(x, y));
  const lon = corners.map((p) => p[0]);
  const lat = corners.map((p) => p[1]);
  return Math.min(...lon) <= east && Math.max(...lon) >= west && Math.min(...lat) <= north && Math.max(...lat) >= south;
}

/**
 * Alle Shapefiles eines ZIP als GeoJSON.
 * @param {Uint8Array} bytes
 * @param {{view?: number[]|null, epsg?: number|null, fetchImpl?: Function,
 *   maxObjects?: number, maxPositions?: number}} [options] `view`: Ausschnitt
 *   [W, S, O, N] für grosse Dateien; `epsg`: Angabe aus STAC, wenn die .prj
 *   keinen Code verrät.
 * @returns {Promise<Array<{name: string, geojson: object, total: number, clipped: boolean}>>}
 */
export async function shapefileZipToGeoJson(bytes, options = {}) {
  let entries;
  try {
    entries = await readZipEntries(bytes, { maxInflatedBytes: MAX_UNPACKED_BYTES, filter: (name) => /\.(shp|dbf|prj|cpg)$/i.test(name) });
  } catch (error) {
    throw new Error(t('The ZIP file could not be read.'), { cause: error });
  }
  return shapefilesToGeoJson(entries, options);
}

/** Wie `shapefileZipToGeoJson`, mit schon gelesenen Dateien: Name → Inhalt. */
export async function shapefilesToGeoJson(entries, { view = null, epsg = null, fetchImpl, maxObjects = MAX_IMPORT_ENTITIES, maxPositions = MAX_IMPORT_POSITIONS } = {}) {
  const files = new Map([...entries].map(([name, content]) => [name.toLowerCase(), content]));
  const layers = [...entries.keys()].filter((name) => /\.shp$/i.test(name));
  if (!layers.length) throw new Error(t('The ZIP file holds no shapefile.'));
  const out = [];
  for (const path of layers) {
    const part = (extension) => files.get(path.toLowerCase().replace(/shp$/, extension));
    const shp = entries.get(path);
    const prj = part('prj');
    const project = await inverseFor(epsgOfPrj(prj && new TextDecoder().decode(prj)) ?? epsg, fetchImpl);
    const all = shapeRecords(shp);
    const size = (list) => list.reduce((sum, record) => [sum[0] + record.parts, sum[1] + record.points], [0, 0]);
    const fits = (list) => {
      const [parts, points] = size(list);
      return parts <= maxObjects && points <= maxPositions;
    };
    let records = all;
    if (!fits(all)) {
      if (view) records = all.filter((record) => touches(record.box, project, view));
      if (!view || !fits(records))
        throw new Error(t('Too many objects for one layer ({n}): zoom in and try again, only the map view is loaded then.', { n: formatNumber(records.length) }));
      if (!records.length) throw new Error(t('No objects in the map view: move the map to the data and try again.'));
    }
    const table = dbfTable(part('dbf'), part('cpg'));
    const features = [];
    for (const record of records) {
      const properties = table.row(record.index);
      const geometry = properties && shapeGeometry(shp, record, project);
      if (geometry) features.push({ type: 'Feature', properties, geometry });
    }
    if (features.length)
      out.push({ name: path.split('/').pop().replace(/\.shp$/i, ''), geojson: { type: 'FeatureCollection', features }, total: all.length, clipped: records.length < all.length });
  }
  if (!out.length) throw new Error(t('That file has nothing to draw.'));
  return out;
}

/** Der EPSG-Code aus den STAC-Angaben (proj:epsg oder proj:code). */
const stacEpsg = (...sources) => {
  for (const source of sources) {
    const code = Number(source?.['proj:epsg'] ?? /^EPSG:(\d+)$/i.exec(source?.['proj:code'] || '')?.[1]);
    if (code) return code;
  }
  return null;
};

/**
 * Ein Vektor-Asset laden und als Dateien für den Import bereitstellen.
 * @param {{asset: object, item?: object, name: string, view?: number[]|null,
 *   sign?: Function|null, fetchImpl: Function}} options
 * @returns {Promise<{files: File[], clipped: {shown: number, total: number}|null}>}
 */
export async function vectorAssetFiles({ asset, item = null, name, view = null, sign = null, fetchImpl }) {
  const href = sign ? (await sign(asset.href)).url : asset.href;
  let response;
  try {
    response = await fetchImpl(href, { signal: AbortSignal.timeout(120_000) });
  } catch (error) {
    if (error?.name === 'TimeoutError') throw new Error(t('The server does not answer in time.'), { cause: error });
    throw new Error(t('The server does not allow reading this file in the browser: please download it instead.'), { cause: error });
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bytes = await readLimited(response, MAX_VECTOR_BYTES);
  if (asset.kind !== 'shapefile') return { files: [new File([bytes], `${name}.${asset.kind}`)], clipped: null };
  const layers = await shapefileZipToGeoJson(bytes, { view, epsg: stacEpsg(asset, item?.properties), fetchImpl });
  let shown = 0;
  let total = 0;
  const files = layers.map((layer) => {
    if (layer.clipped) {
      shown += layer.geojson.features.length;
      total += layer.total;
    }
    const file = new File([JSON.stringify(layer.geojson)], `${layer.name}.geojson`);
    if (file.size > MAX_GEOJSON_BYTES) throw new Error(t('The file is larger than {size} MB: please download it instead.', { size: formatNumber(MAX_GEOJSON_BYTES / 1024 / 1024) }));
    return file;
  });
  return { files, clipped: total ? { shown, total } : null };
}
