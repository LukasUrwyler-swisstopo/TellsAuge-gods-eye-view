import { formatNumber, msg, t } from '../i18n/index.js';
import { crsFor, crsSync, gridTransform, inSwissArea, transformBox } from '../data/crsRegistry.js';
import { cogBox, gridFromBand } from '../data/cogBands.js';
import { bilinearAt, gridAnchor, sameRes, snapGridOut } from '../data/rasterGrid.js';
import { LV95_FRAME } from '../data/cloudFrame.js';
import { createHeightShift, rasterHeights } from '../data/heightShift.js';
import { inSwissPerimeter, wgs84ToLv95 } from '../data/lv95.js';
import { rampRgb } from '../data/colorRamps.js';
import { utmZone } from '../map2d/projections.js';
import { writeGeoTiffBands, writeGeoTiffStreamed } from './geotiff.js';
import { boxOfGeometries, gdalItems, layerMetadata, pamText, qmdText, resolveAbout } from './layerMetadata.js';
import { toKml } from './kml.js';
import { shapefileFiles } from './shapefile.js';
import { writeGeoPackage } from './geopackage.js';
import { zipStored } from './zip.js';
import {
  ascText,
  csvText,
  dxfText,
  geoJsonText,
  gpxText,
  pointsXyzText,
  prjFor,
  projectGeometry,
  textBytes,
  worldFile,
  writeLas,
  xyzText,
} from './exportFormats.js';

/**
 * @file Das Pop-up "Export-Eigenschaften": jeder Export (Contents Pane,
 * Werkzeuge, Ribbon) geht hier durch. Gewählt werden Dateiname, Format,
 * Koordinatensystem (EPSG, mit Umprojektion), Ausdehnung (alles,
 * Kartenausschnitt, gezeichnete Fläche) und je Art die Einstellungen:
 * Raster Zellgrösse, Resampling, Bänder, Datentyp, NoData; Vektoren
 * Nachkommastellen; Punktwolken Ausdünnung. Ziel: Download oder ein Ordner.
 *
 * Beschreibungen (`requestExport`):
 * - `{kind: 'raster', raster: {grid} | {cog, crs, fetchImpl, bands, heights, style}}`
 * - `{kind: 'vector', vector: {features}}` (WGS 84, `{name, kind, color, geometry, properties}`)
 * - `{kind: 'pointcloud', pointcloud: {url, fetchImpl}}` (COPC, LV95)
 * - `{kind: 'files', files: async (name) => [{name, bytes, type}]}` (fertige Dateien; `name` aus dem Pop-up)
 * je mit `about` (Herkunft, Lizenz, Zeitstand; layerMetadata.js), `title`, `baseName`, `bbox` (WGS 84) und `sourceEpsg`.
 * @module export/exportDialog
 */

export const RASTER_FORMATS = Object.freeze([
  { id: 'cog', label: msg('Cloud Optimized GeoTIFF (COG)') },
  { id: 'tif', label: msg('GeoTIFF with world file (.tfw)') },
  { id: 'asc', label: msg('ESRI ASCII Grid (.asc, one band)') },
  { id: 'xyz', label: msg('XYZ text (.xyz, one band)') },
  { id: 'png', label: msg('Image PNG with world file (as shown)') },
]);
export const VECTOR_FORMATS = Object.freeze([
  { id: 'geojson', label: msg('GeoJSON') },
  { id: 'gpkg', label: msg('GeoPackage (.gpkg)') },
  { id: 'shp', label: msg('Shapefile (ZIP)') },
  { id: 'kml', label: msg('KML (Google Earth, WGS 84)'), wgs84: true },
  { id: 'gpx', label: msg('GPX (GPS, WGS 84)'), wgs84: true },
  { id: 'dxf', label: msg('DXF (CAD, R12)') },
  { id: 'csv', label: msg('CSV with WKT') },
]);
export const POINT_FORMATS = Object.freeze([
  { id: 'las', label: msg('LAS 1.2') },
  { id: 'xyz', label: msg('XYZ text (x y z class)') },
]);
const MAX_EXPORT_CELLS = 64_000_000;
/** Raster-Funktionen, blockweise als GeoTIFF: bis 1 Mrd. Zellen (Dateigrenze 4 GB). */
const MAX_STREAMED_CELLS = 1_000_000_000;
const MAX_EXPORT_POINTS = 20_000_000;

let current = null;
/** Fängt die nächste Anfrage ab, statt das Pop-up zu öffnen (`exportOf`). */
let capture = null;

/**
 * Einen Export anfragen: öffnet immer das Pop-up "Export-Eigenschaften".
 * @returns {boolean} false ohne Pop-up (Tests, vor dem Start).
 */
export function requestExport(descriptor) {
  if (capture) {
    capture(descriptor);
    return true;
  }
  if (!current) {
    console.warn('[Export] no export dialog');
    return false;
  }
  current.open(descriptor);
  return true;
}

/**
 * Die Beschreibung, die ein Export-Knopf im Contents Pane (`onExport`) dem
 * Pop-up gäbe, ohne es zu öffnen; null, wenn er keine liefert.
 */
export function exportOf(onExport) {
  let found = null;
  capture = (descriptor) => (found = descriptor);
  try {
    onExport?.();
  } finally {
    capture = null;
  }
  return found;
}

/** Ausdehnungen zur Wahl: alles, Kartenausschnitt, gezeichnete Flächen. */
export const extentOptions = (areas) => [
  { value: 'full', label: t('Whole layer') },
  { value: 'view', label: t('Map view') },
  ...areas.map((area) => ({ value: `area:${area.id}`, label: `${t('Drawn area')}: ${area.name}` })),
];

/** Feld "Nur selektierte Features" mit ihrer Anzahl. */
export const selectedField = (value, count) => ({
  id: 'onlySelected',
  type: 'check',
  label: `${t('Only selected features')} (${formatNumber(count)})`,
  value: value && count > 0,
  disabled: count === 0,
  hint: count ? '' : t('No feature of these layers is selected.'),
});

/** Wahl des Höhensystems (LN02 nur in der Schweiz). */
export const heightOptions = (swiss) => [
  { value: 'auto', label: t('Automatic (LN02 with LV95/LV03, otherwise as the source)') },
  { value: 'source', label: t('As the source') },
  { value: 'ln02', label: 'LN02 (EPSG:5728)', disabled: !swiss },
  { value: 'ellipsoid', label: t('Ellipsoidal (WGS 84 / ETRS89)') },
];
/** Ob die Mitte eines WGS-84-Rechtecks im Perimeter von LV95 liegt. */
export function inLv95(bbox) {
  if (!bbox) return true;
  const [east, north] = wgs84ToLv95((bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2);
  return inSwissPerimeter(east, north);
}
const isSwiss = (epsg) => epsg === 2056 || epsg === 21781;

/** Die Features einer Vektor-Beschreibung (WGS 84), wahlweise nur die selektierten. */
export async function vectorFeatures(descriptor, { onlySelected = false, isSelected = () => false } = {}) {
  const { features, layerId } = descriptor.vector;
  const list = (typeof features === 'function' ? await features() : features) ?? [];
  return onlySelected ? list.filter((feature) => isSelected(layerId, feature.featureId ?? feature.id)) : list;
}

/**
 * Die wählbaren Koordinatensysteme für ein Gebiet (WGS 84): Quelle, in der
 * Schweiz LV95/LV03, WGS 84, Web Mercator, UTM der Mitte, in Europa ETRS89
 * UTM und LAEA, dazu "anderer Code".
 */
export function crsChoices(bbox, sourceEpsg) {
  const lon = bbox ? (bbox[0] + bbox[2]) / 2 : 8.2;
  const lat = bbox ? (bbox[1] + bbox[3]) / 2 : 46.8;
  const zone = utmZone(lon);
  const codes = [];
  if (sourceEpsg) codes.push(sourceEpsg);
  if (!bbox || inSwissArea(bbox)) codes.push(2056, 21781);
  codes.push(4326, 3857, (lat < 0 ? 32700 : 32600) + zone);
  if (lon > -32 && lon < 45 && lat > 30 && lat < 72) codes.push(25800 + zone, 3035);
  return [...new Set(codes)];
}

/** Zellgrösse von einem System ins andere (Grad ↔ Meter an der Breite `lat`). */
export function convertRes(res, from, to, lat) {
  const perDegree = 111_320 * Math.cos((lat * Math.PI) / 180);
  if (from.geographic && !to.geographic) return res * perDegree;
  if (!from.geographic && to.geographic) return res / perDegree;
  return res;
}

/** Ein Rechteck an der Zellgrösse bzw. am Gitter mit der Zellecke `anchor` ausgerichtet. */
export const alignGrid = (box, res, anchor) => snapGridOut(box, res, anchor);

/** Ein Band aus einem Raster im Speicher in ein anderes Gitter (bilinear/nächster). */
export function resampleGrid(source, sourceCrs, target, targetCrs, resampling = 'bilinear') {
  const at = gridTransform(target, targetCrs, sourceCrs);
  const out = new Float32Array(target.width * target.height);
  const { values, width, height, originX, originY, res } = source;
  const pixel = (c, r) => (c < 0 || r < 0 || c >= width || r >= height ? Number.NaN : values[r * width + c]);
  for (let row = 0; row < target.height; row += 1)
    for (let col = 0; col < target.width; col += 1) {
      const [x, y] = at(col, row);
      const fc = (x - originX) / res - 0.5;
      const fr = (originY - y) / res - 0.5;
      let v;
      if (resampling === 'nearest') v = pixel(Math.round(fc), Math.round(fr));
      else v = bilinearAt(pixel, fc, fr);
      out[row * target.width + col] = v;
    }
  return out;
}

/** Bänder eines Rasters im Speicher: eines, oder Rot, Grün, Blau eines Farbbilds (`rgba`). */
const gridBands = ({ values, rgba }) =>
  rgba ? [0, 1, 2].map((c) => () => Float32Array.from({ length: rgba.length / 4 }, (_, i) => (rgba[i * 4 + 3] ? rgba[i * 4 + c] : Number.NaN))) : [() => values];

/** Bänder als RGBA nach einer Symbolisierung (PNG "wie dargestellt"). */
export function colorizeBands(bands, style, heights) {
  const n = bands[0].length;
  const rgba = new Uint8ClampedArray(n * 4);
  const rgb = style?.mode === 'rgb' && bands.length >= 3;
  let lo = style?.min?.[0];
  let hi = style?.max?.[0];
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = Infinity;
    hi = -Infinity;
    for (const v of bands[0]) if (Number.isFinite(v)) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  for (let i = 0; i < n; i += 1) {
    if (rgb) {
      let ok = true;
      for (let k = 0; k < 3; k += 1) {
        const v = bands[k][i];
        if (!Number.isFinite(v)) ok = false;
        const min = style.min?.[k] ?? 0;
        const max = style.max?.[k] ?? 255;
        rgba[i * 4 + k] = (255 * (v - min)) / (max - min || 1);
      }
      rgba[i * 4 + 3] = ok ? 255 : 0;
    } else {
      const v = bands[0][i];
      if (!Number.isFinite(v)) continue;
      const [r, g, b] = style?.palette ? style.palette.subarray(v * 3, v * 3 + 3) : rampRgb(style?.ramp || (heights ? 'height' : 'gray'), (v - lo) / (hi - lo || 1), style?.invert);
      rgba.set([r, g, b, 255], i * 4);
    }
  }
  return rgba;
}

async function pngBytes(rgba, width, height) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  const image = context.createImageData(width, height);
  image.data.set(rgba);
  context.putImageData(image, 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
}

const safe = (name, fallback = 'export') =>
  String(name || '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 100) || fallback;

/**
 * Das Pop-up "Export-Eigenschaften".
 * @param {object} options
 * @param {(view: object|null) => void} options.publish
 * @param {object} options.saver export/fileSaver.js
 * @param {() => ({wgs84: number[]}|null)} [options.viewArea] Kartenausschnitt
 * @param {() => Array<{id: string, name: string, bbox: number[]}>} [options.areas] gezeichnete Flächen (WGS 84)
 * @param {Function} [options.readCopcBox] Punktwolken lesen
 * @param {(text: string) => void} [options.toast]
 * @param {(layerId: string, featureId: string) => boolean} [options.isSelected] Feature-Selektion
 * @param {(layerId: string) => string[]} [options.selectedIds]
 * @param {boolean} [options.register] false: ohne Pop-up, nur für `filesFor`
 */
export function initExportDialog({ publish, saver, viewArea = () => null, areas = () => [], readCopcBox = null, toast = () => {}, isSelected = () => false, selectedIds = () => [], register = true, fetchImpl = (...args) => globalThis.fetch(...args) }) {
  let state = null;
  let controller = null;

  const formatsOf = (kind) => (kind === 'raster' ? RASTER_FORMATS : kind === 'vector' ? VECTOR_FORMATS : kind === 'pointcloud' ? POINT_FORMATS : []);
  const formatOf = () => formatsOf(state.descriptor.kind).find((entry) => entry.id === state.format);
  const lockedWgs84 = () => Boolean(formatOf()?.wgs84);

  function sourceCrs() {
    const d = state.descriptor;
    if (d.kind === 'raster' && d.raster.crs) return d.raster.crs;
    if (d.kind === 'raster' && d.raster.function) return d.raster.function.crs;
    return crsSync(d.sourceEpsg || (d.kind === 'vector' ? 4326 : 2056));
  }

  /** Natürliche Zellgrösse der Quelle in ihrem System. */
  function nativeRes() {
    const r = state.descriptor.raster;
    if (r.function) return r.function.nativeRes;
    return r.grid ? r.grid.res : r.cog.pixelSize;
  }

  function defaultRes(target) {
    const d = state.descriptor;
    const lat = d.bbox ? (d.bbox[1] + d.bbox[3]) / 2 : 46.8;
    return convertRes(nativeRes(), sourceCrs(), target, lat);
  }

  function epsgValue() {
    if (lockedWgs84()) return 4326;
    return state.crs === 'custom' ? Number(state.customEpsg) : Number(state.crs);
  }

  function present() {
    if (!state) {
      publish(null);
      return;
    }
    const d = state.descriptor;
    const kind = d.kind;
    const fields = [{ id: 'name', type: 'text', label: t('File name'), value: state.name }];
    if (kind !== 'files') {
      fields.push({
        id: 'format',
        type: 'select',
        label: t('Format'),
        value: state.format,
        options: formatsOf(kind).map((entry) => ({ value: entry.id, label: t(entry.label) })),
        hint: d.raster?.function && (state.format === 'cog' || state.format === 'tif') ? t('Calculated block by block in full resolution: a tiled GeoTIFF with overviews, also for the whole input raster.') : '',
      });
      const choices = crsChoices(d.bbox, d.sourceEpsg);
      fields.push({
        id: 'crs',
        type: 'select',
        label: t('Coordinate system'),
        value: lockedWgs84() ? '4326' : state.crs,
        disabled: lockedWgs84(),
        options: [
          ...choices.map((code) => ({ value: String(code), label: `EPSG:${code} · ${crsSync(code)?.name ?? ''}${code === d.sourceEpsg ? ` (${t('source')})` : ''}` })),
          { value: 'custom', label: t('Other EPSG code …') },
        ],
        hint: lockedWgs84() ? t('This format is always WGS 84 (EPSG:4326).') : '',
      });
      if (state.crs === 'custom' && !lockedWgs84())
        fields.push({ id: 'customEpsg', type: 'text', label: t('EPSG code'), value: state.customEpsg, placeholder: 'z. B. 25832' });
    }
    if (kind === 'pointcloud' || (kind === 'raster' && d.raster.heights))
      fields.push({ id: 'heights', type: 'select', label: t('Height system'), value: state.heights, options: heightOptions(inLv95(d.bbox)), hint: isSwiss(d.sourceEpsg) ? '' : t('Heights of other countries are taken as heights above the geoid EGM96; the result can differ by up to about 1 m.') });
    if (kind === 'vector' && d.vector.layerId) fields.push(selectedField(state.onlySelected, selectedIds(d.vector.layerId).filter((id) => !d.vector.only || d.vector.only.includes(id)).length));
    if (kind !== 'files')
      fields.push({
        id: 'extent',
        type: 'select',
        label: t('Extent'),
        value: state.extent,
        options: extentOptions(areas()),
        hint: kind === 'vector' && state.extent !== 'full' ? t('Features touching the extent are exported whole.') : '',
      });
    if (kind === 'raster') {
      const r = d.raster;
      const bandCount = r.grid ? gridBands(r.grid).length : r.bands || 1;
      fields.push({ id: 'res', type: 'number', label: t('Cell size ({unit})', { unit: epsgValue() === 4326 || crsSync(epsgValue())?.geographic ? '°' : 'm' }), value: state.res, min: 0, step: 'any', hint: state.resHint });
      fields.push({
        id: 'resampling',
        type: 'segmented',
        label: t('Resampling'),
        value: state.resampling,
        options: [
          { value: 'bilinear', label: t('Bilinear'), title: t('Smooth: heights and continuous values') },
          { value: 'nearest', label: t('Nearest'), title: t('Unchanged values: classes, codes') },
        ],
      });
      if (bandCount > 1)
        fields.push({
          id: 'bands',
          type: 'select',
          label: t('Bands'),
          value: state.bands,
          options: [{ value: 'all', label: t('All {n} bands', { n: bandCount }) }, ...Array.from({ length: bandCount }, (_, i) => ({ value: String(i), label: `${t('Band')} ${i + 1}` }))],
        });
      if (state.format === 'cog' || state.format === 'tif')
        fields.push({
          id: 'dataType',
          type: 'select',
          label: t('Data type'),
          value: state.dataType,
          options: [
            { value: 'float32', label: 'Float32' },
            { value: 'uint16', label: 'UInt16' },
            { value: 'uint8', label: 'UInt8' },
          ],
        });
      if (state.format !== 'png') fields.push({ id: 'noData', type: 'number', label: t('NoData value'), value: state.noData, step: 'any' });
    }
    if (kind === 'vector') fields.push({ id: 'digits', type: 'number', label: t('Decimal places of coordinates'), value: state.digits, min: 0, max: 12, step: 1 });
    if (kind === 'pointcloud')
      fields.push({
        id: 'spacing',
        type: 'select',
        label: t('Points'),
        value: state.spacing,
        options: [
          { value: '0', label: t('All points') },
          { value: '0.5', label: t('Thinned to ≈ {d}', { d: '0.5 m' }) },
          { value: '1', label: t('Thinned to ≈ {d}', { d: '1 m' }) },
          { value: '2', label: t('Thinned to ≈ {d}', { d: '2 m' }) },
        ],
      });
    if (saver?.canPickFolder)
      fields.push({
        id: 'destination',
        type: 'segmented',
        label: t('Save to'),
        value: state.destination,
        options: [
          { value: 'download', label: t('Downloads') },
          { value: 'folder', label: saver.folderName?.() ? `${t('Folder')}: ${saver.folderName()}` : t('Choose folder …') },
        ],
      });
    publish({
      open: true,
      title: t('Export properties'),
      subtitle: d.title,
      fields,
      busy: Boolean(controller),
      progress: state.progress,
      message: state.message,
      actions: [
        { id: controller ? 'cancel' : 'close', label: controller ? t('Cancel') : t('Close') },
        { id: 'export', label: t('Export'), icon: 'download', primary: true, disabled: Boolean(controller) },
      ],
    });
  }

  function open(descriptor) {
    controller?.abort();
    controller = null;
    const kind = descriptor?.kind;
    if (!['raster', 'vector', 'pointcloud', 'files'].includes(kind)) return;
    const formats = formatsOf(kind);
    const heights = descriptor.raster?.heights ?? true;
    const bits = descriptor.raster?.cog?.bits;
    state = {
      descriptor,
      name: safe(descriptor.baseName || descriptor.title),
      format: formats[0]?.id ?? null,
      crs: String(descriptor.sourceEpsg || (kind === 'vector' ? (descriptor.bbox && inSwissArea(descriptor.bbox) ? 2056 : 4326) : 2056)),
      customEpsg: '',
      extent: 'full',
      onlySelected: false,
      heights: 'auto',
      res: 0,
      resHint: '',
      resampling: heights ? 'bilinear' : 'nearest',
      bands: 'all',
      dataType: descriptor.raster?.grid?.rgba ? 'uint8' : !descriptor.raster || heights || descriptor.raster.grid ? 'float32' : bits > 16 ? 'float32' : bits === 16 ? 'uint16' : 'uint8',
      noData: !descriptor.raster?.grid?.rgba && (!descriptor.raster || heights || descriptor.raster.grid || bits > 16) ? -9999 : 0,
      digits: 3,
      spacing: '0',
      destination: 'download',
      progress: null,
      message: null,
    };
    if (kind === 'vector' && state.crs === '4326') state.digits = 7;
    if (kind === 'raster') updateRes();
    for (const [id, value] of Object.entries(descriptor.preset ?? {})) field(id, value);
    present();
  }

  /** Zellgrösse auf die natürliche der Quelle im gewählten System setzen. */
  function updateRes() {
    const target = crsSync(epsgValue());
    if (!target) return;
    const res = defaultRes(target);
    state.res = Number(res.toPrecision(6));
    state.resHint = t('Source: {res}', { res: `${formatNumber(state.res, { maximumSignificantDigits: 6 })} ${target.geographic ? '°' : 'm'}` });
  }

  function field(id, value) {
    if (!state || controller) return;
    if (id === 'name') state.name = String(value).slice(0, 120);
    else if (id === 'format') {
      state.format = value;
      if (value === 'asc' || value === 'xyz') state.bands = state.bands === 'all' ? '0' : state.bands;
    } else if (id === 'crs') {
      state.crs = value;
      if (state.descriptor.kind === 'raster') updateRes();
      if (state.descriptor.kind === 'vector') state.digits = value === '4326' ? 7 : 3;
    } else if (id === 'customEpsg') state.customEpsg = String(value).replace(/\D/g, '').slice(0, 6);
    else if (id === 'extent') state.extent = value;
    else if (id === 'heights') state.heights = value;
    else if (id === 'onlySelected') state.onlySelected = Boolean(value);
    else if (id === 'res') state.res = Number(value);
    else if (id === 'resampling') state.resampling = value;
    else if (id === 'bands') state.bands = value;
    else if (id === 'dataType') state.dataType = value;
    else if (id === 'noData') state.noData = Number(value);
    else if (id === 'digits') state.digits = Math.max(0, Math.min(12, Math.round(Number(value) || 0)));
    else if (id === 'spacing') state.spacing = value;
    else if (id === 'destination') {
      state.destination = value;
      // Die Ordnerwahl muss im Klick beginnen.
      if (value === 'folder') void saver.pickFolder().then(present, () => {});
    }
    state.message = null;
    present();
  }

  /** Das Gebiet in WGS 84 nach der Wahl "Ausdehnung". */
  function extentWgs84() {
    // Landesweite Mosaike (`viewOnly`) nie als Ganzes: Zehntausende Dateien.
    if (state.extent === 'view' || (state.extent === 'full' && state.descriptor.viewOnly)) {
      const box = viewArea()?.wgs84 ?? null;
      if (!box && state.descriptor.viewOnly) throw new Error(t('The map view could not be determined.'));
      return box;
    }
    if (state.extent.startsWith('area:')) return areas().find((area) => `area:${area.id}` === state.extent)?.bbox ?? null;
    return null;
  }

  /**
   * Umrechnung der Höhen nach der Wahl "Höhensystem", oder null (unverändert).
   * @param {object} crs System, in dem die Punkte (x, y) übergeben werden
   */
  async function heightShift(crs, target) {
    const d = state.descriptor;
    const frame = d.kind === 'pointcloud' ? (d.pointcloud.frame ?? LV95_FRAME) : null;
    const from = frame?.epsg ?? sourceCrs().epsg;
    const mode = state.heights === 'auto' ? (isSwiss(target.epsg) && !isSwiss(from) && inLv95(d.bbox) ? 'ln02' : 'source') : state.heights;
    if (mode === 'ln02' && !inLv95(d.bbox)) throw new Error(t('LN02 heights exist only in Switzerland.'));
    if (mode === 'source' || (mode === 'ln02' && isSwiss(from))) return { apply: null, name: isSwiss(from) ? 'LN02 (EPSG:5728)' : frame?.heights || '' };
    const toEllipsoid = frame
      ? (lon, lat, h) => {
          const [x, y] = frame.crs.forward(lon, lat);
          return frame.toWgs84(x, y, h / frame.zUnit)[2];
        }
      : await rasterHeights(from);
    return { apply: createHeightShift({ crs, toEllipsoid, target: mode }), name: mode === 'ln02' ? 'LN02 (EPSG:5728)' : t('Ellipsoidal (WGS 84 / ETRS89)') };
  }
  /** Höhen eines Rasters im Zielgitter umrechnen (am Ort). */
  function shiftGrid(values, { originX, originY, width, res }, apply) {
    if (apply)
      for (let i = 0; i < values.length; i += 1)
        if (Number.isFinite(values[i])) values[i] = apply(originX + ((i % width) + 0.5) * res, originY - (Math.floor(i / width) + 0.5) * res, values[i]);
    return values;
  }

  /** Metadaten des Exports, vor dem Schreiben (das GeoTIFF trägt sie auch in sich). */
  async function describeExport(target, box, facts) {
    const d = state.descriptor;
    return layerMetadata({ kind: d.kind, title: d.title || state.name, about: await resolveAbout(d.about), crs: target, box, facts });
  }
  const qmdFile = (name, meta, main) => ({ name: `${name}.qmd`, bytes: textBytes(qmdText(meta, main)), type: 'application/xml' });

  /** GeoTIFF (nicht COG): World-File daneben, für Programme, die keine GeoTIFF-Tags lesen. */
  const tfw = (name, grid) => (state.format === 'tif' ? [{ name: `${name}.tfw`, bytes: textBytes(worldFile(grid)), type: 'text/plain' }] : []);

  async function rasterFiles(target, signal) {
    const d = state.descriptor;
    const r = d.raster;
    const source = sourceCrs();
    let res = Number(state.res);
    // Das Eingabefeld rundet auf 6 Ziffern: die Originalgrösse exakt nehmen.
    if (source.epsg === target.epsg && sameRes(res, nativeRes())) res = nativeRes();
    if (!(res > 0)) throw new Error(t('Please enter a cell size greater than 0.'));
    const own = r.function ? r.function.box : r.grid ? [r.grid.originX, r.grid.originY - r.grid.height * r.grid.res, r.grid.originX + r.grid.width * r.grid.res, r.grid.originY] : cogBox(r.cog);
    let box = transformBox(own, source, target);
    const cut = extentWgs84();
    if (cut) {
      const area = transformBox(cut, crsSync(4326), target);
      box = box && area ? [Math.max(box[0], area[0]), Math.max(box[1], area[1]), Math.min(box[2], area[2]), Math.min(box[3], area[3])] : null;
    }
    if (!box || box[0] >= box[2] || box[1] >= box[3]) throw new Error(t('The layer has no data in this extent.'));
    // Gleiches System und gleiche Zellgrösse: das Gitter der Quelle, ohne Resampling.
    const origin = r.function ? { originX: r.function.origin[0], originY: r.function.origin[1] } : r.grid ?? r.cog;
    const grid = alignGrid(box, res, gridAnchor(origin, nativeRes(), res, source.epsg === target.epsg));
    const name0 = safe(state.name);
    const isTiff = state.format === 'cog' || state.format === 'tif';
    const heights = r.heights ? await heightShift(target, target) : null;
    const meta = await describeExport(target, [grid.originX, grid.originY - grid.height * grid.res, grid.originX + grid.width * grid.res, grid.originY], [
      `${t('Cell size')}: ${formatNumber(grid.res, { maximumSignificantDigits: 6 })} ${target.geographic ? '°' : 'm'} · ${formatNumber(grid.width)} × ${formatNumber(grid.height)}`,
      heights?.name ? `${t('Heights')}: ${heights.name}` : '',
      r.unit ? `${t('Unit')}: ${r.unit}` : r.heights ? `${t('Unit')}: m` : '',
      isTiff ? `${t('Data type')}: ${{ float32: 'Float32', uint16: 'UInt16', uint8: 'UInt8' }[state.dataType]}` : '',
      state.format !== 'png' ? `NoData: ${state.noData}` : '',
    ]);
    // Raster-Funktionen und grosse einbandige COG als GeoTIFF: Kachelzeile für Kachelzeile in voller Auflösung.
    const oneBand = r.cog && ((r.bands || 1) === 1 || state.bands !== 'all');
    const stream = r.function
      ? (block, signal2) => r.function.computeBlock(block, target, { signal: signal2 })
      : oneBand && grid.width * grid.height > MAX_EXPORT_CELLS
        ? (block, signal2) => cogBlock(r, source, block, target, signal2)
        : null;
    if (stream && isTiff) {
      if (grid.width * grid.height > MAX_STREAMED_CELLS)
        throw new Error(t('Too many cells ({n} million): choose a larger cell size or a smaller extent.', { n: formatNumber((grid.width * grid.height) / 1e6, { maximumFractionDigits: 0 }) }));
      const blob = await writeGeoTiffStreamed({
        width: grid.width,
        height: grid.height,
        originX: grid.originX,
        originY: grid.originY,
        res: grid.res,
        epsg: target.epsg,
        geographic: target.geographic,
        dataType: state.dataType,
        noData: state.noData,
        description: d.title,
        unit: r.unit || '',
        metadata: gdalItems(meta),
        signal,
        rows: async (row0, count) => {
          const block = { originX: grid.originX, originY: grid.originY - row0 * grid.res, width: grid.width, height: count, res: grid.res };
          return shiftGrid(await stream(block, signal), block, heights?.apply);
        },
        onProgress: (share) => {
          state.progress = share;
          present();
        },
      });
      return [{ name: `${name0}.tif`, bytes: blob, type: 'image/tiff' }, ...tfw(name0, grid), qmdFile(name0, meta, `${name0}.tif`)];
    }
    if (grid.width * grid.height > MAX_EXPORT_CELLS) throw new Error(t('Too many cells ({n} million): choose a larger cell size or a smaller extent.', { n: formatNumber((grid.width * grid.height) / 1e6, { maximumFractionDigits: 0 }) }));
    const single = state.format === 'asc' || state.format === 'xyz';
    const total = r.grid ? gridBands(r.grid).length : r.bands || 1;
    const wanted = state.bands === 'all' && !single ? Array.from({ length: total }, (_, i) => i) : [Number(state.bands === 'all' ? 0 : state.bands)];
    const bands = [];
    for (const [k, band] of wanted.entries()) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (r.grid) bands.push(resampleGrid({ ...r.grid, values: gridBands(r.grid)[band]() }, source, grid, target, state.resampling));
      else if (r.function) {
        const values = new Float32Array(grid.width * grid.height);
        for (let row0 = 0; row0 < grid.height; row0 += 512) {
          const count = Math.min(512, grid.height - row0);
          values.set(await r.function.computeBlock({ originX: grid.originX, originY: grid.originY - row0 * grid.res, width: grid.width, height: count, res: grid.res }, target, { signal }), row0 * grid.width);
          state.progress = (row0 + count) / grid.height;
          present();
        }
        bands.push(values);
      } else {
        const out = await gridFromBand({ cog: r.cog, crs: source, band }, target, box, res, {
          fetchImpl: r.fetchImpl,
          signal,
          resampling: state.resampling,
          grid,
          maxCells: MAX_EXPORT_CELLS,
          onProgress: (share) => {
            state.progress = (k + share) / wanted.length;
            present();
          },
        });
        bands.push(out.values);
      }
    }
    if (heights?.apply) for (const band of bands) shiftGrid(band, grid, heights.apply);
    const name = safe(state.name);
    const prj = await prjFor(target.epsg, fetchImpl);
    const extras = [
      ...(prj ? [{ name: `${name}.prj`, bytes: textBytes(prj), type: 'text/plain' }] : []),
      // PNG und XYZ nennen ihr Bezugssystem nicht selbst, GDAL liest es hier.
      ...(state.format === 'png' || state.format === 'xyz' ? [{ name: `${name}.${state.format}.aux.xml`, bytes: textBytes(pamText(target.epsg)), type: 'application/xml' }] : []),
      qmdFile(name, meta, `${name}.${isTiff ? 'tif' : state.format}`),
    ];
    if (state.format === 'cog' || state.format === 'tif') {
      const bytes = await writeGeoTiffBands({
        bands,
        ...grid,
        epsg: target.epsg,
        geographic: target.geographic,
        dataType: state.dataType,
        noData: state.noData,
        cog: state.format === 'cog',
        description: d.title,
        unit: r.unit || '',
        metadata: gdalItems(meta),
      });
      return [{ name: `${name}.tif`, bytes, type: 'image/tiff' }, ...tfw(name, grid), qmdFile(name, meta, `${name}.tif`)];
    }
    if (state.format === 'asc') return [{ name: `${name}.asc`, bytes: textBytes(ascText({ ...grid, values: bands[0] }, state.noData)), type: 'text/plain' }, ...extras];
    if (state.format === 'xyz') return [{ name: `${name}.xyz`, bytes: textBytes(xyzText({ ...grid, values: bands[0] }, 3, target.geographic ? 8 : 3)), type: 'text/plain' }, ...extras];
    const rgba = colorizeBands(bands, r.style, r.heights ?? Boolean(r.grid));
    return [
      { name: `${name}.png`, bytes: await pngBytes(rgba, grid.width, grid.height), type: 'image/png' },
      { name: `${name}.pgw`, bytes: textBytes(worldFile(grid)), type: 'text/plain' },
      ...extras,
    ];
  }

  /** Ein Block eines entfernten COG im Zielgitter; ohne Daten NaN. */
  async function cogBlock(r, source, block, target, signal) {
    const box = [block.originX, block.originY - block.height * block.res, block.originX + block.width * block.res, block.originY];
    try {
      const { values } = await gridFromBand({ cog: r.cog, crs: source, band: state.bands === 'all' ? 0 : Number(state.bands) }, target, box, block.res, { fetchImpl: r.fetchImpl, signal, resampling: state.resampling, grid: block, maxCells: MAX_EXPORT_CELLS });
      return values;
    } catch (error) {
      if (error?.code !== 'no-data') throw error;
      return new Float32Array(block.width * block.height).fill(Number.NaN);
    }
  }

  async function vectorFiles(target) {
    const d = state.descriptor;
    let features = await vectorFeatures(d, { onlySelected: state.onlySelected, isSelected });
    if (!features.length) throw new Error(state.onlySelected ? t('No feature of these layers is selected.') : t('Nothing to export.'));
    const cut = extentWgs84();
    if (cut) {
      features = features.filter((feature) => {
        const box = boxOfGeometries([feature.geometry]);
        return box && box[0] <= cut[2] && box[2] >= cut[0] && box[1] <= cut[3] && box[3] >= cut[1];
      });
      if (!features.length) throw new Error(t('The layer has no data in this extent.'));
    }
    const name = safe(state.name);
    const digits = state.digits;
    const project = (lon, lat) => target.forward(lon, lat);
    const projected = features.map((feature) => ({ ...feature, geometry: target.epsg === 4326 ? feature.geometry : projectGeometry(feature.geometry, project) }));
    const prj = await prjFor(target.epsg, fetchImpl);
    const meta = await describeExport(target, boxOfGeometries(projected.map((feature) => feature.geometry)), [`${t('Objects')}: ${formatNumber(features.length)}`]);
    const qmd = qmdFile(name, meta, `${name}.${state.format}`);
    const extras = [...(prj ? [{ name: `${name}.prj`, bytes: textBytes(prj), type: 'text/plain' }] : []), qmd];
    switch (state.format) {
      case 'geojson':
        return [{ name: `${name}.geojson`, bytes: textBytes(geoJsonText(projected, target.epsg, digits)), type: 'application/geo+json' }, qmd];
      case 'gpkg':
        return [{ name: `${name}.gpkg`, bytes: writeGeoPackage([{ name: d.title || name, features: projected }], { epsg: target.epsg, name: target.name || `EPSG:${target.epsg}`, wkt: prj }), type: 'application/geopackage+sqlite3' }, qmd];
      case 'kml':
        return [{ name: `${name}.kml`, bytes: textBytes(toKml(features.map((f) => ({ ...f, color: f.color || 'primary' })), { name: d.title, created: new Date().toISOString() })), type: 'application/vnd.google-earth.kml+xml' }, qmd];
      case 'gpx':
        return [{ name: `${name}.gpx`, bytes: textBytes(gpxText(features, { name: d.title })), type: 'application/gpx+xml' }, qmd];
      case 'dxf':
        return [{ name: `${name}.dxf`, bytes: textBytes(dxfText(projected, digits)), type: 'application/dxf' }, ...extras];
      case 'csv':
        return [{ name: `${name}.csv`, bytes: textBytes(csvText(projected, digits)), type: 'text/csv' }, ...extras];
      case 'shp': {
        const files = shapefileFiles(
          features.map((f) => ({ ...f, color: f.color || 'primary' })),
          { project, prj: prj || '' },
          name,
        );
        // Je Shapefile im ZIP seine Metadaten.
        const notes = [];
        for (const file of files.filter((entry) => entry.name.endsWith('.shp') && entry.bytes?.length > 100)) {
          // Ausdehnung aus dem Dateikopf, Anzahl aus dem Index (8 Byte je Objekt).
          const head = new DataView(file.bytes.buffer, file.bytes.byteOffset, 100);
          const base = file.name.slice(0, -4);
          const count = (files.find((entry) => entry.name === `${base}.shx`).bytes.length - 100) / 8;
          notes.push(qmdFile(base, await describeExport(target, [36, 44, 52, 60].map((at) => head.getFloat64(at, true)), [`${t('Objects')}: ${formatNumber(count)}`]), file.name));
        }
        return [{ name: `${name}.zip`, bytes: zipStored([...files.filter((file) => file.bytes?.length || !file.name.endsWith('.prj')), ...notes]), type: 'application/zip' }];
      }
      default:
        throw new Error(`Unknown format ${state.format}`);
    }
  }

  async function pointFiles(target, signal) {
    const d = state.descriptor;
    if (!readCopcBox) throw new Error(t('Point clouds cannot be exported here.'));
    const cut = extentWgs84() || d.bbox;
    const [w, s, e, n] = cut;
    const frame = d.pointcloud.frame ?? LV95_FRAME;
    const corners = [[w, s], [e, s], [w, n], [e, n]].map(([lon, lat]) => frame.crs.forward(lon, lat));
    const box = [Math.min(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[1]))];
    let capacity = 1 << 20;
    let x = new Float64Array(capacity);
    let y = new Float64Array(capacity);
    let z = new Float64Array(capacity);
    let cls = new Uint8Array(capacity);
    const heights = await heightShift(frame.crs, target);
    let count = 0;
    const grow = (need) => {
      if (need <= capacity) return;
      while (capacity < need) capacity *= 2;
      const copy = (old, Type) => {
        const next = new Type(capacity);
        next.set(old.subarray(0, count));
        return next;
      };
      x = copy(x, Float64Array);
      y = copy(y, Float64Array);
      z = copy(z, Float64Array);
      cls = copy(cls, Uint8Array);
    };
    const toTarget = target.epsg === frame.epsg ? null : (x0, y0) => target.forward(...frame.crs.inverse(x0, y0));
    await readCopcBox(d.pointcloud.url, box, {
      spacing: Number(state.spacing) / frame.unit,
      maxPoints: MAX_EXPORT_POINTS,
      thin: Number(state.spacing) > 0,
      signal,
      fetchImpl: d.pointcloud.fetchImpl,
      onPoints: (xs, ys, zs, cs, kept) => {
        grow(count + kept);
        for (let i = 0; i < kept; i += 1) {
          let height = zs[i] * frame.zUnit;
          if (heights.apply) height = heights.apply(xs[i], ys[i], height);
          // Ausserhalb des Perimeters gibt es kein LN02.
          if (!Number.isFinite(height)) continue;
          if (toTarget) {
            const [px, py] = toTarget(xs[i], ys[i]);
            x[count] = px;
            y[count] = py;
          } else {
            x[count] = xs[i];
            y[count] = ys[i];
          }
          z[count] = height;
          cls[count] = cs[i];
          count += 1;
        }
      },
      onProgress: (done, total) => {
        state.progress = done / Math.max(1, total);
        present();
      },
    });
    if (!count) throw new Error(t('No points in this extent.'));
    const name = safe(state.name);
    const points = { x, y, z, cls, count };
    const limits = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < count; i += 1) {
      limits[0] = Math.min(limits[0], x[i]);
      limits[1] = Math.min(limits[1], y[i]);
      limits[2] = Math.max(limits[2], x[i]);
      limits[3] = Math.max(limits[3], y[i]);
    }
    const meta = await describeExport(target, limits, [`${t('Points')}: ${formatNumber(count)}`, heights.name ? `${t('Heights')}: ${heights.name}` : '']);
    const qmd = qmdFile(name, meta, `${name}.${state.format}`);
    if (state.format === 'las') return [{ name: `${name}.las`, bytes: writeLas(points, { epsg: target.epsg, geographic: target.geographic }), type: 'application/octet-stream' }, qmd];
    const prj = await prjFor(target.epsg, fetchImpl);
    return [{ name: `${name}.xyz`, bytes: textBytes(pointsXyzText(points, target.geographic ? 8 : 3)), type: 'text/plain' }, ...(prj ? [{ name: `${name}.prj`, bytes: textBytes(prj), type: 'text/plain' }] : []), qmd];
  }

  /** Die Dateien des Exports nach den Angaben in `state`. */
  async function build(signal) {
    const d = state.descriptor;
    if (d.kind === 'files') {
      const files = await d.files(safe(state.name));
      // Eine Datei: der Name aus dem Pop-up, die Endung bleibt.
      if (files.length !== 1) return files;
      return [{ ...files[0], name: `${safe(state.name)}${files[0].name.match(/\.[^.]+$/)?.[0] || ''}` }];
    }
    const epsg = epsgValue();
    if (!Number.isInteger(epsg) || epsg <= 0) throw new Error(t('Please enter an EPSG code.'));
    let target;
    try {
      target = await crsFor(epsg, { fetchImpl });
    } catch {
      throw new Error(t('Unknown coordinate system EPSG:{code}.', { code: epsg }));
    }
    if (d.kind === 'raster') return rasterFiles(target, signal);
    return d.kind === 'vector' ? vectorFiles(target) : pointFiles(target, signal);
  }

  /**
   * Ohne Pop-up exportieren (Ribbon ▸ Exportieren, mehrere Layer): `fields`
   * wie im Pop-up; `cellSize` ist die Zellgrösse in Metern.
   * @returns {Promise<Array<{name: string, bytes: any, type: string}>>}
   */
  async function filesFor(descriptor, fields = {}, { signal = new AbortController().signal } = {}) {
    open(descriptor);
    const { cellSize = null, ...rest } = fields;
    // Das System muss bekannt sein, bevor die Zellgrösse umgerechnet wird.
    if (rest.crs) {
      try {
        await crsFor(Number(rest.crs), { fetchImpl });
      } catch {
        throw new Error(t('Unknown coordinate system EPSG:{code}.', { code: rest.crs }));
      }
    }
    for (const [id, value] of Object.entries(rest)) if (value !== null && value !== undefined && value !== '') field(id, value);
    if (cellSize > 0 && descriptor.kind === 'raster') {
      const lat = descriptor.bbox ? (descriptor.bbox[1] + descriptor.bbox[3]) / 2 : 46.8;
      field('res', convertRes(cellSize, { geographic: false }, crsSync(epsgValue()), lat));
    }
    return build(signal);
  }

  async function run() {
    const own = new AbortController();
    controller = own;
    state.progress = 0;
    state.message = { kind: 'info', text: t('Exporting …') };
    present();
    try {
      const files = await build(own.signal);
      if (own.signal.aborted) return;
      let result;
      if (state.destination === 'folder' && saver?.canPickFolder) result = await saver.writeFiles(files, { overwrite: true });
      else {
        for (const file of files) saver.download(file.name, file.bytes, file.type);
        result = { status: 'downloaded', names: files.map((file) => file.name) };
      }
      const names = result.names.join(', ');
      state.message =
        result.status === 'saved'
          ? { kind: 'ok', text: t('Saved in "{folder}": {names}', { folder: result.folder, names }) }
          : result.status === 'cancelled'
            ? { kind: 'warn', text: t('Export cancelled.') }
            : { kind: 'ok', text: t('Downloaded: {names}', { names }) };
      if (result.status !== 'cancelled') toast(state.message.text);
    } catch (error) {
      if (error?.name !== 'AbortError') {
        console.warn('[Export] failed:', error);
        state.message = { kind: 'error', text: error?.message || String(error) };
      }
    } finally {
      if (controller === own) controller = null;
      if (state) {
        state.progress = null;
        present();
      }
    }
  }

  function action(id) {
    if (!state) return;
    if (id === 'export') {
      if (controller) return;
      // Ordner: die Wahl beginnt im Klick (Benutzeraktion), das Schreiben danach.
      if (state.destination === 'folder' && saver?.canPickFolder && !saver.folderName?.())
        void saver.ensureFolder().then(() => run(), () => {});
      else void run();
    } else if (id === 'cancel') {
      controller?.abort();
      controller = null;
      state.message = { kind: 'warn', text: t('Export cancelled.') };
      present();
    } else if (id === 'close') close();
  }

  function close() {
    controller?.abort();
    controller = null;
    state = null;
    present();
  }

  const api = { open, field, action, close, filesFor, get isOpen() { return Boolean(state); } };
  if (register) current = api;
  present();
  return {
    ...api,
    destroy() {
      close();
      if (current === api) current = null;
    },
  };
}
