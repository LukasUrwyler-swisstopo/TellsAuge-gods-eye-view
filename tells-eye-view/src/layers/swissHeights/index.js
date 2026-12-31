import * as Cesium from 'cesium';
import { WEB_MERCATOR } from '../../data/webMercatorScheme.js';
import { formatNumber, msg, t } from '../../i18n/index.js';
import { NO_IMAGERY_HOST, resolveImageryHost } from '../../maps/imageryHost.js';
import { lv95ToWgs84, mercatorTileBounds, mercatorTileLattice, wgs84ToLv95 } from '../../data/lv95.js';
import { bilinearAt } from '../../data/rasterGrid.js';
import { crsSync } from '../../data/crsRegistry.js';
import { rampRgb } from '../../data/colorRamps.js';
import { HEIGHT_PRODUCTS, MOSAIC_FRAME, createHeightMosaic, inMosaic } from '../../data/swissHeightMosaic.js';
import { SWISS_IMAGERY_RANK, addRankedImageryLayer } from '../../data/swissImageryOrder.js';
import { SWISSTOPO_WMTS_BOUNDS } from '../../data/swisstopoOverlays.js';
import { terrainDerivative } from '../../gisTools/terrain.js';
import { stacCollectionBrowserUrl, stacItemApiUrl, stacItemBrowserUrl } from '../../probe/probeModel.js';
import { SWISS_EXTENT } from '../../ui/zoomToLayer.js';
import { chooseCogLevel } from '../swissSpecialFlights/model.js';
import { OVERVIEW_CREDIT, createHeightOverview } from './overview.js';

/**
 * @file Die Rasterlayer "swissALTI3D DTM-Raster" und "swissSURFACE3D
 * DSM-Raster": die Höhenwerte selbst (Float32, 0.5 m, LN02), nach Höhe
 * eingefärbt und schattiert, für die ganze Schweiz aus den 1-km-COG von
 * swisstopo (data/swissHeightMosaic.js). Eingeschaltet stehen sie allen
 * Höhenwerkzeugen als Eingang zur Wahl (`rasterSource`) und lassen sich
 * exportieren (`rasterExport`).
 *
 * Gröber als `minLevel` müsste das Kartenbild Hunderte von Dateien lesen;
 * dort färbt overview.js die Höhen eines groben Modells ein, mit der amtlichen
 * Reliefschattierung (WMTS). Die Farben strecken sich über die Höhen im Kartenausschnitt (wie
 * DRA in ArcGIS Pro) und folgen ihm, sobald er sich deutlich ändert.
 * @module layers/swissHeights
 */

const TILE = 256;
/** 0.4 m je Pixel in der Schweiz: feiner als die Zellen. */
const MAX_LEVEL = 18;
const CREDIT = '© swisstopo (geo.admin.ch)';
const DEFAULT_STYLE = Object.freeze({ ramp: 'height', invert: false, stretch: 'view', shade: 0.45 });
/** Tiefster und höchster Punkt der Schweiz (Lago Maggiore, Dufourspitze), gerundet. */
const COUNTRY_RANGE = Object.freeze([190, 4640]);
/** Ab dieser Abweichung (Anteil der Spanne) folgen die Farben dem Ausschnitt. */
const RANGE_STEP = 0.08;
/** So viele km um die Bildmitte zählen höchstens für die Streckung. */
const RANGE_KM = 8;
const STYLE_DELAY = 180;
const VIEW_DELAY = 250;
const MAX_STATS = 40_000;

export const SWISS_HEIGHT_LAYERS = Object.freeze([
  Object.freeze({
    id: 'ch-swissalti3d-raster',
    name: 'swissALTI3D DTM-Raster',
    icon: '⛰️',
    source: 'swisstopo · DTM 0.5 m',
    product: HEIGHT_PRODUCTS.dtm,
    relief: 'ch.swisstopo.swissalti3d-reliefschattierung',
    minLevel: 14,
    about: msg('Terrain model (DTM): the bare ground without vegetation and buildings.'),
  }),
  Object.freeze({
    id: 'ch-swisssurface3d-raster',
    name: 'swissSURFACE3D DSM-Raster',
    icon: '🌲',
    source: 'swisstopo · DSM 0.5 m',
    product: HEIGHT_PRODUCTS.dsm,
    relief: 'ch.swisstopo.swisssurface3d-reliefschattierung-multidirektional',
    minLevel: 15,
    about: msg('Surface model (DSM): ground with vegetation and buildings.'),
  }),
]);

/** Der Farbbereich, der gelten soll: der bisherige, solange er noch ungefähr passt. */
export function nextRange(current, found) {
  if (!found || !(found[1] >= found[0])) return current;
  // Ebene Flächen: mindestens 1 m Spanne.
  const wanted = found[1] - found[0] < 1 ? [found[0] - 0.5, found[1] + 0.5] : found;
  if (!current) return wanted;
  const step = RANGE_STEP * (current[1] - current[0]);
  return Math.abs(wanted[0] - current[0]) <= step && Math.abs(wanted[1] - current[1]) <= step ? current : wanted;
}

/**
 * Eine Web-Mercator-Kachel der Höhen als RGBA, oder null (keine Daten).
 * Höhen bilinear je Pixel samt 1 Pixel Rand, damit die Schattierung (Horn)
 * über die Kachelgrenzen hinweg stimmt.
 * @param {object} mosaic aus data/swissHeightMosaic.js
 * @param {{ramp: string, invert: boolean, shade: number}} style
 * @param {number[]} range tiefste und höchste Farbe (m)
 */
export async function paintHeightTile(mosaic, style, [lo, hi], x, y, level, onError = () => {}) {
  const lattice = mercatorTileLattice(x, y, level, TILE, 8);
  const { step, nodes, eastAt, northAt } = lattice;
  if (lattice.eastMax < MOSAIC_FRAME.west || lattice.eastMin > MOSAIC_FRAME.east || lattice.northMax < MOSAIC_FRAME.south || lattice.northMin > MOSAIC_FRAME.north) return null;
  const cell = (lattice.eastMax - lattice.eastMin) / TILE;
  const levelIndex = chooseCogLevel(mosaic.cog.levels, cell);
  const pad = 2 * Math.max(cell, mosaic.cog.levels[levelIndex].pixelSize);
  const { res, pixel, failed, empty } = await mosaic.loadWindow(levelIndex, [lattice.eastMin - pad, lattice.northMin - pad, lattice.eastMax + pad, lattice.northMax + pad]);
  if (failed) onError(failed);
  if (empty) return null;
  const side = TILE + 2;
  const heights = new Float32Array(side * side);
  for (let row = 0; row < side; row += 1) {
    const r = Math.min(nodes - 2, Math.max(0, Math.floor((row - 1) / step)));
    const fy = (row - 1 - r * step) / step;
    for (let col = 0; col < side; col += 1) {
      const c = Math.min(nodes - 2, Math.max(0, Math.floor((col - 1) / step)));
      const fx = (col - 1 - c * step) / step;
      const a = r * nodes + c;
      const b = a + nodes;
      const east = (eastAt[a] * (1 - fx) + eastAt[a + 1] * fx) * (1 - fy) + (eastAt[b] * (1 - fx) + eastAt[b + 1] * fx) * fy;
      const north = (northAt[a] * (1 - fx) + northAt[a + 1] * fx) * (1 - fy) + (northAt[b] * (1 - fx) + northAt[b + 1] * fx) * fy;
      heights[row * side + col] = bilinearAt(pixel, (east - MOSAIC_FRAME.west) / res - 0.5, (MOSAIC_FRAME.north - north) / res - 0.5);
    }
  }
  const shade = style.shade > 0 ? terrainDerivative({ values: heights, width: side, height: side, res: cell }, { mode: 'hillshade' }) : null;
  const lut = Array.from({ length: 256 }, (_, i) => rampRgb(style.ramp, i / 255, style.invert));
  const rgba = new Uint8ClampedArray(TILE * TILE * 4);
  let painted = false;
  for (let row = 0; row < TILE; row += 1)
    for (let col = 0; col < TILE; col += 1) {
      const at = (row + 1) * side + col + 1;
      const value = heights[at];
      if (value !== value) continue;
      const color = lut[Math.max(0, Math.min(255, Math.round(((value - lo) / (hi - lo || 1)) * 255)))];
      // Dieselbe Mischung wie die DSM-Raster der Spezialbefliegungen.
      const light = shade && Number.isFinite(shade[at]) ? 1 - style.shade + style.shade * Math.min(1.25, (shade[at] / 255) * 1.25) : 1;
      const target = (row * TILE + col) * 4;
      rgba[target] = color[0] * light;
      rgba[target + 1] = color[1] * light;
      rgba[target + 2] = color[2] * light;
      rgba[target + 3] = 255;
      painted = true;
    }
  return painted ? rgba : null;
}

const defaultCanvas = (width, height) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

/** Cesium-ImageryProvider: Originalhöhen ab `minLevel`, darunter die Übersicht (overview.js). */
function createProvider({ descriptor, mosaic, overview, style, range, createCanvas, onError }) {
  const empty = createCanvas(TILE, TILE);
  empty.getContext('2d');
  const { west, south, east, north } = SWISSTOPO_WMTS_BOUNDS;
  return {
    tilingScheme: WEB_MERCATOR,
    rectangle: Cesium.Rectangle.fromDegrees(west, south, east, north),
    tileWidth: TILE,
    tileHeight: TILE,
    minimumLevel: 0,
    maximumLevel: MAX_LEVEL,
    tileDiscardPolicy: undefined,
    errorEvent: new Cesium.Event(),
    credit: new Cesium.Credit(`${CREDIT} · ${OVERVIEW_CREDIT}`),
    proxy: undefined,
    hasAlphaChannel: true,
    getTileCredits: () => undefined,
    pickFeatures: () => undefined,
    async requestImage(x, y, level) {
      const bounds = mercatorTileBounds(x, y, level);
      if (bounds[0] > east || bounds[2] < west || bounds[1] > north || bounds[3] < south) return empty;
      try {
        const rgba = await (level < descriptor.minLevel ? overview.tile(x, y, level, style, range) : paintHeightTile(mosaic, style, range, x, y, level, onError));
        if (!rgba) return empty;
        const canvas = createCanvas(TILE, TILE);
        const context = canvas.getContext('2d');
        const pixels = context.createImageData(TILE, TILE);
        pixels.data.set(rgba);
        context.putImageData(pixels, 0, 0);
        return canvas;
      } catch (error) {
        onError(error);
        return empty;
      }
    },
  };
}

const metres = (value, digits = 2) => `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} m`;

/** Ein Höhenlayer aus `SWISS_HEIGHT_LAYERS`. */
export function createSwissHeightLayer(
  descriptor,
  {
    host = resolveImageryHost,
    fetchImpl = (...args) => globalThis.fetch(...args),
    createCanvas = defaultCanvas,
    mosaic = createHeightMosaic(descriptor.product, { fetchImpl }),
    overview = createHeightOverview({ relief: descriptor.relief, fetchImpl, createCanvas }),
  } = {},
) {
  let viewer = null;
  let mapStack = null;
  let unsubscribeMap = null;
  let enabled = false;
  let opacity = 1;
  let style = { ...DEFAULT_STYLE };
  /** Höhen im Ausschnitt; null, solange keine gelesen sind. */
  let viewRange = null;
  let hostInfo = { collection: null, kind: 'none' };
  let owned = null; // { layer, collection, key }
  /** Die bisherige Ebene, sichtbar, bis die neue geladen ist. */
  let retiring = null;
  let styleTimer = null;
  let viewTimer = null;
  let rowListener = null;
  /** Kartenausschnitt (Globus oder 2D-Karte), von gisTools/index.js. */
  let readView = null;
  /** Ausschnitt zu gross für die Originalhöhen: der Layer zeigt die Übersicht. */
  let coarse = false;
  let rangeRun = 0;
  let loading = false;
  let lastError = null;
  let lastErrorAt = 0;

  const usable = (collection) => collection && !collection.isDestroyed?.();
  const range = () => (style.stretch === 'view' && viewRange) || COUNTRY_RANGE;
  const styleKey = () => JSON.stringify([style, range()]);
  const onError = (error) => {
    lastError = error?.message || String(error);
    lastErrorAt = Date.now();
  };
  const recentError = () => (lastError && Date.now() - lastErrorAt < 15_000 ? lastError : null);
  /** Solange die 2D-Karte gezeigt wird, ruht der Globus (map2d/map2dView.js). */
  const flat = () => viewer?.useDefaultRenderLoop === false;

  function drop({ collection, layer }) {
    if (usable(collection) && collection.contains(layer)) collection.remove(layer, true);
    else if (!layer.isDestroyed?.()) layer.destroy?.();
  }
  function retire() {
    if (!retiring) return;
    const old = retiring;
    retiring = null;
    old.off?.();
    clearTimeout(old.timer);
    if (owned && !owned.layer.isDestroyed?.()) owned.layer.alpha = opacity;
    drop(old);
    viewer?.scene?.requestRender?.();
  }
  function detach() {
    retire();
    if (owned) drop(owned);
    owned = null;
  }
  const resolveHost = () => host({ viewer, tileset: mapStack?.getImageryHostTileset?.() }) || { collection: null, kind: 'none' };

  function sync() {
    if (!viewer) return;
    hostInfo = enabled ? resolveHost() : { collection: null, kind: 'none' };
    const key = styleKey();
    if (!enabled || !usable(hostInfo.collection)) detach();
    else if (!owned || owned.collection !== hostInfo.collection || owned.key !== key) {
      if (owned && owned.collection === hostInfo.collection) {
        // Nur andere Farben: die alte Ebene bleibt, bis die neue geladen ist.
        retire();
        retiring = { ...owned };
        owned = null;
      } else detach();
      const layer = new Cesium.ImageryLayer(createProvider({ descriptor, mosaic, overview, style: { ...style }, range: [...range()], createCanvas, onError }));
      const globe = hostInfo.kind === 'globe' && !flat() ? viewer.scene?.globe : null;
      layer.alpha = retiring && globe ? 0 : opacity;
      addRankedImageryLayer(hostInfo.collection, layer, SWISS_IMAGERY_RANK.base, { layerId: descriptor.id });
      owned = { layer, collection: hostInfo.collection, key };
      if (retiring) {
        const started = Date.now();
        retiring.timer = setTimeout(retire, globe ? 8000 : 1500);
        retiring.off =
          globe?.tileLoadProgressEvent?.addEventListener((queued) => {
            if (queued === 0 && Date.now() - started > 300) retire();
          }) || null;
      }
    }
    viewer.scene?.requestRender?.();
  }

  /** Der Ausschnitt in LV95 und der Boden je Bildpunkt (m), oder null. */
  function viewNow() {
    let area = null;
    try {
      area = readView?.() ?? null;
    } catch {
      area = null;
    }
    const canvas = viewer?.scene?.canvas;
    const width = canvas?.clientWidth || 1600;
    const height = canvas?.clientHeight || 900;
    let box = area?.wgs84;
    if (!box) {
      const rect = viewer?.camera?.computeViewRectangle?.();
      if (!rect) return null;
      box = [rect.west, rect.south, rect.east, rect.north].map((v) => (v * 180) / Math.PI);
    }
    const corners = [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]].map(([lon, lat]) => wgs84ToLv95(lon, lat));
    const lv95 = [Math.min(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[1]))];
    const [lon, lat] = area?.centre ?? [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    let perPixel = (lv95[2] - lv95[0]) / width;
    const carto = flat() ? null : viewer?.camera?.positionCartographic;
    // Schräger Blick: das Rechteck reicht bis zum Horizont, es zählt die Flughöhe.
    if (carto) perPixel = Math.min(perPixel, (2 * carto.height * Math.tan((viewer.camera.frustum?.fovy ?? 1) / 2)) / height);
    return { lv95, centre: wgs84ToLv95(lon, lat), perPixel };
  }

  /** Tiefste und höchste Höhe im Ausschnitt (um die Bildmitte), aus der gröbsten Stufe. */
  async function readRange({ lv95, centre, perPixel }) {
    const half = coarse ? perPixel * 1000 : (RANGE_KM * 1000) / 2;
    const box = [Math.max(lv95[0], centre[0] - half), Math.max(lv95[1], centre[1] - half), Math.min(lv95[2], centre[0] + half), Math.min(lv95[3], centre[1] + half)];
    if (box[0] >= box[2] || box[1] >= box[3]) return null;
    if (coarse) {
      const found = await overview.range([lv95ToWgs84(box[0], box[1]), lv95ToWgs84(box[2], box[3])].flatMap(([lon, lat]) => [lon, lat]));
      return found && [Math.max(COUNTRY_RANGE[0], found[0]), Math.min(COUNTRY_RANGE[1], found[1])];
    }
    const levelIndex = mosaic.cog.levels.length - 1;
    const { res, pixel } = await mosaic.loadWindow(levelIndex, box);
    const [c0, c1] = [Math.floor((box[0] - MOSAIC_FRAME.west) / res), Math.ceil((box[2] - MOSAIC_FRAME.west) / res)];
    const [r0, r1] = [Math.floor((MOSAIC_FRAME.north - box[3]) / res), Math.ceil((MOSAIC_FRAME.north - box[1]) / res)];
    const stride = Math.max(1, Math.floor(Math.sqrt(((c1 - c0) * (r1 - r0)) / MAX_STATS)));
    let lo = Infinity;
    let hi = -Infinity;
    for (let row = r0; row < r1; row += stride)
      for (let col = c0; col < c1; col += stride) {
        const value = pixel(col, row);
        if (value < lo) lo = value;
        if (value > hi) hi = value;
      }
    return hi >= lo ? [lo, hi] : null;
  }

  /** Nach einer Kartenbewegung: Hinweis und Farbbereich nachführen. */
  async function followView() {
    if (!enabled) return;
    const run = (rangeRun += 1);
    const view = viewNow();
    if (!view) return;
    const before = coarse;
    // 6.5 m je Bildpunkt auf Stufe 14; der Globus wählt etwa eine halbe Stufe gröber.
    coarse = view.perPixel > 6.54 * 2 ** (14 - descriptor.minLevel) * 1.4;
    if (coarse !== before) rowListener?.();
    if (style.stretch !== 'view') return;
    const found = await readRange(view).catch((error) => {
      onError(error);
      return null;
    });
    if (!enabled || run !== rangeRun) return;
    const next = nextRange(viewRange, found);
    if (next === viewRange) return;
    viewRange = next;
    sync();
    rowListener?.();
  }
  function onMove() {
    if (!enabled) return;
    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => void followView(), VIEW_DELAY);
  }

  const about = () => ({
    source: `swisstopo · ${descriptor.product.name}`,
    organisations: ['swisstopo'],
    licences: [t('OGD swisstopo: free use with attribution')],
    links: [{ name: 'STAC', url: stacCollectionBrowserUrl(descriptor.product.collection) }],
  });
  /** Der Layer als Eingang der Werkzeuge, wie ein importiertes Raster (gisTools/rasterSources.js). */
  const rasterSource = () => ({
    id: null,
    layerId: descriptor.id,
    name: descriptor.name,
    kind: 'cog',
    product: 'dsmRaster',
    url: null,
    cog: mosaic.cog,
    crs: crsSync(2056),
    epsg: 2056,
    bbox: [...SWISS_EXTENT],
    bands: 1,
    dataDate: null,
    /** Aufnahmejahre in LV95-Rechtecken (DSM-Qualität). */
    years: (boxes) => mosaic.years(boxes),
    fetchImpl,
    about,
  });

  return {
    id: descriptor.id,
    name: descriptor.name,
    icon: descriptor.icon,
    source: descriptor.source,
    updateInterval: 0,
    settingsKind: 'heightMosaic',
    init(nextViewer) {
      viewer = nextViewer;
    },
    attachMapStackController(controller) {
      unsubscribeMap?.();
      mapStack = controller || null;
      const off = controller?.subscribe?.(() => {
        if (enabled) sync();
      });
      unsubscribeMap = typeof off === 'function' ? off : null;
    },
    /** Woher der Kartenausschnitt kommt und wann er sich bewegt hat (gisTools/index.js). */
    setViewSource(read) {
      readView = typeof read === 'function' ? read : null;
    },
    viewMoved: onMove,
    async enable() {
      enabled = true;
      loading = true;
      // Zuerst die Höhen im Ausschnitt, damit die Farben nicht gleich wechseln.
      await Promise.race([followView(), new Promise((resolve) => setTimeout(resolve, 4000))]);
      loading = false;
      if (enabled) sync();
    },
    disable() {
      enabled = false;
      rangeRun += 1;
      clearTimeout(styleTimer);
      clearTimeout(viewTimer);
      sync();
    },
    update() {
      return true;
    },
    getExtent: () => [...SWISS_EXTENT],
    getParams: () => ({ opacity, ...style }),
    setParams(params = {}) {
      let applied = false;
      if (params.opacity !== undefined) {
        const value = Number(params.opacity);
        if (!Number.isFinite(value)) return false;
        opacity = Math.min(1, Math.max(0.05, value));
        for (const entry of [owned, retiring]) if (entry && entry.layer.alpha > 0) entry.layer.alpha = opacity;
        applied = true;
      }
      const next = { ...style };
      if (typeof params.ramp === 'string' && /^[a-z]+$/.test(params.ramp)) next.ramp = params.ramp;
      if (params.invert !== undefined) next.invert = params.invert === true || params.invert === 'true';
      if (['view', 'country'].includes(params.stretch)) next.stretch = params.stretch;
      if (params.shade !== undefined && Number.isFinite(Number(params.shade))) next.shade = Math.max(0, Math.min(1, Number(params.shade)));
      if (['ramp', 'invert', 'stretch', 'shade'].some((key) => params[key] !== undefined)) applied = true;
      if (JSON.stringify(next) !== JSON.stringify(style)) {
        const follow = next.stretch !== style.stretch;
        style = next;
        clearTimeout(styleTimer);
        styleTimer = setTimeout(() => {
          sync();
          if (follow) void followView();
          rowListener?.();
        }, STYLE_DELAY);
      }
      if (applied) viewer?.scene?.requestRender?.();
      return applied;
    },
    setRowControlsListener(listener) {
      rowListener = typeof listener === 'function' ? listener : null;
    },
    getRowControls() {
      const [lo, hi] = range();
      return {
        info: enabled && coarse ? t('Overview from a coarse terrain model; zoom in for the original heights (0.5 m).') : undefined,
        infoTitle: coarse ? `${CREDIT} · ${OVERVIEW_CREDIT}` : CREDIT,
        legend: Array.from({ length: 6 }, (_, i) => ({
          label: `${formatNumber(Math.round(lo + (i / 5) * (hi - lo)))} m`,
          color: `rgb(${rampRgb(style.ramp, i / 5, style.invert).map(Math.round).join(',')})`,
          blurb: style.stretch === 'view' ? t('Heights LN02; the colours stretch over the heights in the map view.') : t('Heights LN02; the same colours all over Switzerland.'),
        })),
      };
    },
    getStats() {
      if (enabled && !unsubscribeMap && resolveHost().collection !== hostInfo.collection) sync();
      return {
        count: enabled ? 1 : 0,
        loading,
        error: enabled ? (recentError() ?? (hostInfo.kind === 'none' && !loading ? NO_IMAGERY_HOST : null)) : null,
      };
    },
    rasterSource,
    /** Beschreibung für den Export (export/exportDialog.js); `viewOnly`: nie das ganze Land. */
    rasterExport: () => ({
      kind: 'raster',
      about,
      title: descriptor.name,
      baseName: descriptor.name.replace(/\s+/g, '_'),
      bbox: [...SWISS_EXTENT],
      sourceEpsg: 2056,
      viewOnly: true,
      raster: { cog: mosaic.cog, crs: crsSync(2056), fetchImpl, bands: 1, heights: true, style: { mode: 'single', ramp: style.ramp, invert: style.invert, min: [range()[0]], max: [range()[1]] } },
    }),
    /** Zeiger-Wahl des Eingangs (geoprocessing/assetPick.js). */
    async assetsAt(point) {
      if (!enabled || !Number.isFinite(point?.east) || !inMosaic(point.lon, point.lat)) return [];
      return (await mosaic.itemAtPoint(point.east, point.north).catch(() => null)) ? [`layer:${descriptor.id}`] : [];
    },
    /** Info-XYZ: die Höhe der Originalzelle. */
    async probeSection(point) {
      if (!enabled || !Number.isFinite(point?.east) || !inMosaic(...lv95ToWgs84(point.east, point.north))) return null;
      const [item, value] = await Promise.all([mosaic.itemAtPoint(point.east, point.north), mosaic.heightAt(point.east, point.north)]).catch(() => [null, Number.NaN]);
      if (!item || !Number.isFinite(value)) return null;
      const text = `${metres(value)} (LN02)`;
      return { title: descriptor.name, accent: true, rows: [{ label: `${t('Height')} · ${item.year}`, hint: item.id, value: text, crs: 'EPSG:5728' }], copy: text };
    },
    /** Data-Info: Höhe, Kachel und Jahr an der Stelle. */
    async describeAt(point) {
      if (!enabled || !Number.isFinite(point?.east) || !inMosaic(point.lon, point.lat)) return [];
      const { collection } = descriptor.product;
      const [item, value] = await Promise.all([
        mosaic.itemAtPoint(point.east, point.north).catch(() => null),
        mosaic.heightAt(point.east, point.north).catch(() => Number.NaN),
      ]);
      if (!item) return [];
      return [
        {
          rank: 1,
          title: descriptor.name,
          subtitle: `${item.year} · ${item.id}`,
          rows: [
            { label: t('Height at this point'), value: Number.isFinite(value) ? `${metres(value)} (LN02)` : t('No data') },
            { label: t('STAC item (tile)'), value: item.id },
            { label: t('Year of the tile'), value: String(item.year) },
            { label: t('Cell size'), value: '0.5 m' },
            { label: t('Reference system'), value: 'CH1903+ / LV95 (EPSG:2056) · LN02 (EPSG:5728)' },
            { label: t('Source'), value: 'swisstopo' },
          ],
          note: t(descriptor.about),
          links: [
            { label: t('STAC Browser: item'), href: stacItemBrowserUrl(collection, item.id) },
            { label: t('STAC API: item (JSON)'), href: stacItemApiUrl(collection, item.id) },
            { label: t('File (COG)'), href: item.href },
            { label: t('STAC Browser: collection'), href: stacCollectionBrowserUrl(collection) },
          ],
        },
      ];
    },
    clearCache: () => mosaic.clear() + overview.clear(),
    diagnostics: () => ({ host: hostInfo.kind, owned: Boolean(owned), retiring: Boolean(retiring), range: [...range()], coarse, error: recentError() }),
    destroy() {
      this.disable();
      detach();
      unsubscribeMap?.();
      unsubscribeMap = null;
      mapStack = null;
      viewer = null;
      rowListener = null;
      readView = null;
    },
  };
}

export const createSwissHeightLayers = (options) => SWISS_HEIGHT_LAYERS.map((descriptor) => createSwissHeightLayer(descriptor, options));
