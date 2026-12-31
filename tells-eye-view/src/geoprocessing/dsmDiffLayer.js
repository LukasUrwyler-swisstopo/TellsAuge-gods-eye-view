import * as Cesium from 'cesium';
import { WEB_MERCATOR } from '../data/webMercatorScheme.js';
import { formatNumber, t } from '../i18n/index.js';
import { NO_IMAGERY_HOST, resolveImageryHost } from '../maps/imageryHost.js';
import { FIXED_BREAKS, GREENS, REDS, defaultSymbology, diffScheme, schemeColor, schemeLegend } from './diffClasses.js';
import { lv95ToWgs84, mercatorTileLattice } from '../data/lv95.js';
import { crsSync, transformBox } from '../data/crsRegistry.js';
import { SWISS_IMAGERY_RANK, addRankedImageryLayer } from '../data/swissImageryOrder.js';
import { writeGeoTiff } from '../export/geotiff.js';
import { requestExport } from '../export/exportDialog.js';
import { mergeAbout, resolveAbout } from '../export/layerMetadata.js';
import { unionBoxes, zoomToExtent } from '../ui/zoomToLayer.js';

/**
 * @file Temporärer Layer "DSM-DIFF": das Ergebnis des Werkzeugs
 * DSM-Differenz (geoprocessing/dsmDiffTool.js), farbig über der Karte.
 *
 * Vorgabe sind feste Klassen (gleich für jedes Ergebnis, damit Läufe
 * vergleichbar sind; andere Stufen und Farben im Pane Symbology, diffClasses.js):
 * |Δh| < 1 m bleibt durchsichtig (wie NoData, im Rauschen der DSM), darüber
 * die Stufen 1, 2, 3, 5, 7, 10, 20 und 50 m. Rot = DSM-1 tiefer als DSM-2
 * (z.B. Abtrag, Gletscherschwund, wenn DSM-1 die jüngere Befliegung ist),
 * Grün = höher; je grösser |Δh|, desto dunkler (ColorBrewer "Reds" und
 * "Greens", 9 Klassen ohne die hellste; Brewer 2003, colorbrewer2.org).
 * Der Layer steht im Contents Pane erst, wenn es ein Ergebnis gibt; er
 * gilt nur für die Sitzung (nicht in Links oder im Speicher). Mehrere
 * Ergebnisse stehen nebeneinander, je mit Name, Auge und Transparenz.
 * @module geoprocessing/dsmDiffLayer
 */

export const DSM_DIFF_LAYER_ID = 'ch-dsm-diff';
const TILE_SIZE = 256;

/** Untere Grenzen der festen Stufen von |Δh| in m; darunter durchsichtig. */
export const DIFF_CLASS_BREAKS = FIXED_BREAKS;

/** Klasse von |Δh| (0 = 1–2 m … 7 = ab 50 m), oder -1 unter 1 m und für NoData. */
export function diffClass(value) {
  const size = Math.abs(value);
  if (!(size >= DIFF_CLASS_BREAKS[0])) return -1;
  let k = 0;
  while (k + 1 < DIFF_CLASS_BREAKS.length && size >= DIFF_CLASS_BREAKS[k + 1]) k += 1;
  return k;
}

/** Farbe für Δh (RGB), oder null: durchsichtig (|Δh| < 1 m, NoData). */
export function diffColor(value) {
  const k = diffClass(value);
  if (k < 0) return null;
  return (value < 0 ? REDS : GREENS)[k];
}

const metres = (value, digits = 2) =>
  `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} m`;
const signed = (value, digits = 2) => `${value > 0 ? '+' : ''}${metres(value, digits)}`;
/** Volumen lesbar: m³, ab 1 Mio. in Mio. m³. */
export function formatVolume(value) {
  const abs = Math.abs(value);
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  if (abs >= 1e6)
    return `${sign}${formatNumber(abs / 1e6, { maximumFractionDigits: 3 })} Mio. m³`;
  return `${sign}${formatNumber(Math.round(abs))} m³`;
}

/** System eines Rasters: LV95 als Vorgabe, ausserhalb der Schweiz UTM (Importe). */
const crsOfGrid = (grid) => crsSync(grid.epsg || 2056);
const isLv95 = (grid) => !grid.epsg || grid.epsg === 2056;
/** Bezugssystem als Text; die Höhen von Importen haben ihren eigenen Bezug. */
const crsLine = ({ grid, mixed }) =>
  `${isLv95(grid) ? 'CH1903+ / LV95 (EPSG:2056)' : `EPSG:${grid.epsg} · ${crsOfGrid(grid)?.name ?? ''}`} · ${mixed ? t('heights as in the input rasters') : 'LN02 (EPSG:5728)'}`;

/** Umschliessendes WGS84-Rechteck [W, S, O, N] eines Rasters. */
export function gridBoundsWgs84(grid) {
  const { originX, originY, width, height, res } = grid;
  if (!isLv95(grid)) return transformBox([originX, originY - height * res, originX + width * res, originY], crsOfGrid(grid), crsSync(4326));
  const corners = [
    lv95ToWgs84(originX, originY),
    lv95ToWgs84(originX + width * res, originY),
    lv95ToWgs84(originX, originY - height * res),
    lv95ToWgs84(originX + width * res, originY - height * res),
  ];
  const lons = corners.map((c) => c[0]);
  const lats = corners.map((c) => c[1]);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

/**
 * Das Ergebnis als GeoTIFF (Float32, NoData −9999, System des Rasters) mit den
 * Herkunftsangaben als GDAL-Metadaten; `cog`: mit Übersichten (COG).
 */
export function dsmDiffTiff({ grid, a, b, mixed = false }, { cog = true } = {}) {
  return writeGeoTiff({
    ...grid,
    cog,
    description: 'DSM-DIFF (DSM-1 - DSM-2)',
    metadata: {
      DSM_1: `${a.flightId} (${a.date}) ${a.href}`,
      DSM_2: `${b.flightId} (${b.date}) ${b.href}`,
      METHOD: `DSM-1 minus DSM-2, bilinear, cell ${grid.res} m`,
      CRS: `${isLv95(grid) ? 'CH1903+ / LV95 (EPSG:2056)' : `EPSG:${grid.epsg}`}, heights ${mixed ? 'as in the input rasters' : 'LN02 (EPSG:5728)'}`,
      // TIFF-ASCII: einfacher Apostroph.
      SOFTWARE: "Tell's Auge",
      CREATED: new Date().toISOString(),
    },
  });
}

/**
 * Legende von tief (dunkelrot) über "durchsichtig" bis hoch (dunkelgrün):
 * "≤ −50 m", "−50…−20 m", …, "−2…−1 m", "±1 m", "+1…+2 m", …, "≥ +50 m".
 */
export function diffLegend(scheme = diffScheme(defaultSymbology())) {
  return schemeLegend(scheme);
}

/** Vorgabe für die Deckkraft eines neuen Ergebnisses (Transparenz 15 %). */
// Deckend als Vorgabe: Transparenz 0 % (Vorgabe von Lukas, 2026-12-25).
export const DEFAULT_DIFF_OPACITY = 1;
const clampOpacity = (value) => Math.min(1, Math.max(0.05, value));

/**
 * Der Layer (ein Modul des Layer-Managers). Er hält beliebig viele
 * Ergebnisse (je Name, sichtbar, Deckkraft); im Contents Pane stehen sie als
 * Unterzeilen unter "DSM-DIFF" mit Auge, Transparenz-Regler und Papierkorb.
 * Der Layer-Schalter blendet alle zusammen ein und aus.
 */
export function createDsmDiffLayer({ host = resolveImageryHost } = {}) {
  let viewer = null;
  let mapStack = null;
  let unsubscribeMap = null;
  let enabled = false;
  let counter = 0;
  /** @type {Array<{id:string,name:string,grid:object,stats:object,a:object,b:object,created:number,visible:boolean,opacity:number}>} */
  let results = [];
  /** Angezeigte Bildlayer je Ergebnis-Id. */
  const owned = new Map();
  let hostInfo = { collection: null, kind: 'none' };
  let rowListener = null;
  const listeners = new Set();

  const usable = (collection) => collection && !collection.isDestroyed?.();
  const latest = () => results.at(-1) ?? null;
  const byId = (id) => results.find((entry) => entry.id === id) ?? null;
  /** Herkunft, Lizenz und Rechenweg für Export und Layer-Eigenschaften. */
  const aboutOf = async (entry) =>
    mergeAbout(
      {
        abstract: t('Height difference DSM-1 minus DSM-2 ({a} − {b}); mean {mean}, net volume {volume}', { a: entry.a.date, b: entry.b.date, mean: signed(entry.stats.mean), volume: formatVolume(entry.stats.volumeNet) }),
        source: `${entry.a.label || entry.a.date} − ${entry.b.label || entry.b.date}`,
        keywords: ['DSM-DIFF'],
        history: [`DSM-DIFF: ${summaryOf(entry)}`],
      },
      await Promise.all((entry.origin ?? []).map(resolveAbout)),
    );
  const summaryOf = (entry) => `${entry.a.date} − ${entry.b.date} · ${formatNumber(entry.grid.res)} m`;

  function changed() {
    rowListener?.();
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        console.warn('[DSM-DIFF] listener failed:', error);
      }
    }
  }

  /** Δh der Zelle unter einem LV95-Punkt (NaN = NoData), undefined ausserhalb. */
  function valueAt(entry, point) {
    if (!entry || !Number.isFinite(point?.east) || !Number.isFinite(point?.north)) return undefined;
    const { grid } = entry;
    const [x, y] = isLv95(grid) ? [point.east, point.north] : crsOfGrid(grid).forward(...crsSync(2056).inverse(point.east, point.north));
    const col = Math.floor((x - grid.originX) / grid.res);
    const row = Math.floor((grid.originY - y) / grid.res);
    if (col < 0 || row < 0 || col >= grid.width || row >= grid.height) return undefined;
    return grid.values[row * grid.width + col];
  }

  /** Das oberste sichtbare Ergebnis mit Daten an der Stelle. */
  function hitAt(point) {
    if (!enabled) return null;
    for (let i = results.length - 1; i >= 0; i -= 1) {
      const entry = results[i];
      if (!entry.visible) continue;
      const value = valueAt(entry, point);
      if (value !== undefined) return { entry, value };
    }
    return null;
  }

  function detach(id) {
    const item = owned.get(id);
    if (!item) return;
    const { collection, layer } = item;
    if (usable(collection) && collection.contains(layer)) collection.remove(layer, true);
    owned.delete(id);
  }

  function provider(entry) {
    const { originX, originY, width, height, values } = entry.grid;
    const { scheme } = entry;
    // Rechteck in WGS84 (umschliessend).
    const [west, south, east, north] = gridBoundsWgs84(entry.grid);
    const empty = document.createElement('canvas');
    empty.width = TILE_SIZE;
    empty.height = TILE_SIZE;
    return {
      tilingScheme: WEB_MERCATOR,
      rectangle: Cesium.Rectangle.fromDegrees(west, south, east, north),
      tileWidth: TILE_SIZE,
      tileHeight: TILE_SIZE,
      minimumLevel: 0,
      maximumLevel: 22,
      tileDiscardPolicy: undefined,
      errorEvent: new Cesium.Event(),
      credit: new Cesium.Credit(entry.mixed ? t('DSM-DIFF · own calculation') : t('DSM-DIFF · own calculation from swisstopo special flights')),
      proxy: undefined,
      hasAlphaChannel: true,
      getTileCredits: () => undefined,
      pickFeatures: () => undefined,
      // Cesium erwartet ein Promise (oder undefined); ein direkt zurückgegebenes
      // Bild hält die ganze Darstellung an ("imagePromise.then is not a function").
      async requestImage(x, y, level) {
        const lattice = mercatorTileLattice(x, y, level, TILE_SIZE, 8, crsOfGrid(entry.grid).forward);
        const { step, nodes, eastAt, northAt } = lattice;
        const rgba = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
        let painted = false;
        for (let py = 0; py < TILE_SIZE; py += 1) {
          const r = Math.floor(py / step);
          const fy = (py - r * step) / step;
          for (let px = 0; px < TILE_SIZE; px += 1) {
            const c = Math.floor(px / step);
            const fx = (px - c * step) / step;
            const i00 = r * nodes + c;
            const i01 = i00 + nodes;
            const e =
              (eastAt[i00] * (1 - fx) + eastAt[i00 + 1] * fx) * (1 - fy) +
              (eastAt[i01] * (1 - fx) + eastAt[i01 + 1] * fx) * fy;
            const n =
              (northAt[i00] * (1 - fx) + northAt[i00 + 1] * fx) * (1 - fy) +
              (northAt[i01] * (1 - fx) + northAt[i01 + 1] * fx) * fy;
            const col = Math.floor((e - originX) / entry.grid.res);
            const row = Math.floor((originY - n) / entry.grid.res);
            if (col < 0 || row < 0 || col >= width || row >= height) continue;
            // NoData (NaN) und |Δh| < 1 m bleiben durchsichtig.
            const color = schemeColor(scheme, values[row * width + col]);
            if (!color) continue;
            const [cr, cg, cb] = color;
            const o = (py * TILE_SIZE + px) * 4;
            rgba[o] = cr;
            rgba[o + 1] = cg;
            rgba[o + 2] = cb;
            rgba[o + 3] = 255;
            painted = true;
          }
        }
        if (!painted) return empty;
        const canvas = document.createElement('canvas');
        canvas.width = TILE_SIZE;
        canvas.height = TILE_SIZE;
        const context = canvas.getContext('2d');
        const image = context.createImageData(TILE_SIZE, TILE_SIZE);
        image.data.set(rgba);
        context.putImageData(image, 0, 0);
        return canvas;
      },
    };
  }

  function sync() {
    if (!viewer) return;
    const any = enabled && results.some((entry) => entry.visible);
    hostInfo = any
      ? host({ viewer, tileset: mapStack?.getImageryHostTileset?.() }) || { collection: null, kind: 'none' }
      : { collection: null, kind: 'none' };
    const collection = usable(hostInfo.collection) ? hostInfo.collection : null;
    // Was nicht mehr gezeigt wird (aus, gelöscht, anderer Host), weg.
    for (const [id, item] of [...owned]) {
      const entry = byId(id);
      if (!enabled || !entry?.visible || !collection || item.collection !== collection || item.grid !== entry.grid || item.scheme !== entry.scheme) detach(id);
    }
    if (collection && enabled)
      results.forEach((entry, index) => {
        if (!entry.visible) return;
        const item = owned.get(entry.id);
        if (item) {
          item.layer.alpha = entry.opacity;
          return;
        }
        const layer = new Cesium.ImageryLayer(provider(entry));
        layer.alpha = entry.opacity;
        // Über allen Schweizer Rasterebenen, das jüngste Ergebnis zuoberst.
        addRankedImageryLayer(collection, layer, SWISS_IMAGERY_RANK.survey + 0.5 + index / 1000, {
          layerId: DSM_DIFF_LAYER_ID,
          offset: index / 1000,
        });
        owned.set(entry.id, { layer, collection, grid: entry.grid, scheme: entry.scheme });
      });
    viewer.scene?.requestRender?.();
  }

  /**
   * Ein Ergebnis hinzufügen; gibt seine Id zurück.
   * @param {{grid:object, stats:object, a:object, b:object}} next
   * @param {{name?: string, opacity?: number, visible?: boolean}} [options]
   */
  function addResult(next, { name = '', opacity = DEFAULT_DIFF_OPACITY, visible = true } = {}) {
    if (!next) return null;
    counter += 1;
    const id = `dsm-diff-${counter}`;
    results = [
      ...results,
      {
        ...next,
        id,
        name: String(name || `DSM-DIFF ${counter}`).slice(0, 120),
        created: Date.now(),
        visible: visible !== false,
        opacity: clampOpacity(Number.isFinite(opacity) ? opacity : DEFAULT_DIFF_OPACITY),
        symbology: defaultSymbology(),
        scheme: diffScheme(defaultSymbology()),
      },
    ];
    sync();
    changed();
    return id;
  }

  /** Ein Ergebnis über das Pop-up "Export-Eigenschaften" speichern. */
  function exportResult(id) {
    const entry = byId(id);
    if (!entry) return;
    requestExport({
      kind: 'raster',
      about: () => aboutOf(entry),
      title: entry.name,
      baseName: entry.name === 'DSM-DIFF' ? `DSM-DIFF_${entry.a.date}_${entry.b.date}` : entry.name,
      bbox: gridBoundsWgs84(entry.grid),
      sourceEpsg: entry.grid.epsg || 2056,
      raster: { grid: entry.grid, heights: false, unit: 'm', style: { mode: 'single', bands: [0], ramp: 'rdbu', min: [-5], max: [5] } },
    });
  }

  function removeResult(id) {
    if (!byId(id)) return false;
    detach(id);
    results = results.filter((entry) => entry.id !== id);
    sync();
    changed();
    return true;
  }

  /** Farbstufen ändern (Pane Symbology); neue Stufen setzen die eigenen Farben zurück. */
  function restyle(entry, patch) {
    const next = { ...entry.symbology, ...patch };
    if (!('colors' in patch) && ['method', 'count', 'threshold', 'custom', 'palette', 'invert'].some((key) => key in patch)) next.colors = {};
    // Auf eigene Grenzen gewechselt: mit den jetzigen beginnen.
    if (patch.method === 'custom' && !next.custom.trim()) next.custom = entry.scheme.edges.join(', ');
    next.count = Math.min(12, Math.max(2, Math.round(Number(next.count)) || 8));
    next.threshold = Math.max(0, Number(next.threshold) || 0);
    entry.symbology = next;
    entry.scheme = diffScheme(next, entry.grid.values);
  }

  /** Sichtbarkeit, Deckkraft, Name oder Farbstufen eines Ergebnisses ändern. */
  function updateResult(id, patch = {}) {
    const entry = byId(id);
    if (!entry) return false;
    if (typeof patch.visible === 'boolean') entry.visible = patch.visible;
    if (patch.opacity !== undefined && Number.isFinite(Number(patch.opacity))) entry.opacity = clampOpacity(Number(patch.opacity));
    if (typeof patch.name === 'string' && patch.name.trim()) entry.name = patch.name.trim().slice(0, 120);
    if (patch.symbology) restyle(entry, patch.symbology);
    sync();
    changed();
    return true;
  }

  const exportOf = (entry) => {
    // Eigener Name als Dateiname; der Standardname mit den beiden Daten.
    const base = entry.name === 'DSM-DIFF' ? `DSM-DIFF_${entry.a.date}_${entry.b.date}` : entry.name;
    const name = `${base}.tif`.replace(/[^\w.-]+/g, '_');
    return {
      id: `temp:${DSM_DIFF_LAYER_ID}:${entry.id}`,
      title: entry.name,
      label: summaryOf(entry),
      file: name,
      bbox: gridBoundsWgs84(entry.grid),
      files: async () => [{ name, bytes: await dsmDiffTiff(entry, { cog: true }), type: 'image/tiff' }],
    };
  };

  /** Für die Werkzeuge: die Ergebnisse ohne Raster. */
  const describe = (entry) => ({
    id: entry.id,
    name: entry.name,
    visible: entry.visible,
    opacity: entry.opacity,
    summary: summaryOf(entry),
    bbox: gridBoundsWgs84(entry.grid),
  });

  return {
    id: DSM_DIFF_LAYER_ID,
    name: 'DSM-DIFF',
    icon: '±',
    source: 'DSM-DIFF',
    updateInterval: 0,
    /** Im Contents Pane erst mit einem Ergebnis. */
    get showInTogglePanel() {
      return results.length > 0;
    },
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
    enable() {
      enabled = true;
      sync();
    },
    disable() {
      enabled = false;
      sync();
    },
    update() {
      return true;
    },
    addResult,
    removeResult,
    updateResult,
    getResults: () => results.map(describe),
    getResultById: (id) => byId(id),
    exportResult,
    /** Ein eigener Bildlayer eines Ergebnisses (Swipe); der Aufrufer hängt ihn ein und ab. */
    imageryFor: (id) => (byId(id) ? new Cesium.ImageryLayer(provider(byId(id))) : null),
    /** Änderungen an den Ergebnissen (Werkzeug DSM-Differenz). */
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /**
     * Ein Ergebnis zeigen und alle anderen verwerfen (frühere Schnittstelle,
     * ein Ergebnis zur Zeit).
     * @param {{grid:object, stats:object, a:object, b:object}|null} next
     */
    setResult(next) {
      for (const id of [...owned.keys()]) detach(id);
      results = [];
      if (next) addResult(next, { name: 'DSM-DIFF' });
      else {
        sync();
        changed();
      }
    },
    /** Das jüngste Ergebnis (frühere Schnittstelle). */
    getResult: () => latest(),
    /** Für "Exportieren": das jüngste Ergebnis als Datei (COG), auch ausgeschaltet. */
    getExport() {
      const entry = latest();
      return entry ? exportOf(entry) : null;
    },
    /** Für "Exportieren": alle Ergebnisse als Dateien (COG). */
    getExports: () => results.map(exportOf),
    /** Zoom auf Layer: alle Differenzen. */
    getExtent: () => unionBoxes(results.map((entry) => gridBoundsWgs84(entry.grid))),
    getParams: () => ({
      opacity: latest()?.opacity ?? DEFAULT_DIFF_OPACITY,
      results: Object.fromEntries(results.map((entry) => [entry.id, { visible: entry.visible, opacity: entry.opacity }])),
    }),
    setParams(params = {}) {
      let applied = false;
      if (params.results && typeof params.results === 'object')
        for (const [id, patch] of Object.entries(params.results)) applied = updateResult(id, patch || {}) || applied;
      if (params.opacity !== undefined && !params.results) {
        const value = Number(params.opacity);
        if (!Number.isFinite(value)) return applied;
        for (const entry of results) entry.opacity = clampOpacity(value);
        sync();
        changed();
        applied = true;
      }
      return applied;
    },
    setRowControlsListener(listener) {
      rowListener = typeof listener === 'function' ? listener : null;
    },
    /** Alles für das Pop-up "Layer-Eigenschaften" (features/layerDetails.js). */
    factsOf(id) {
      const entry = results.find((result) => result.id === id);
      if (!entry) return null;
      const { grid, stats } = entry;
      return {
        source: [
          { label: t('Data type'), value: t('Calculated raster of this session') },
          { label: 'DSM-1', value: entry.a.label || entry.a.date },
          { label: 'DSM-2', value: entry.b.label || entry.b.date },
        ],
        bbox: gridBoundsWgs84(grid),
        box: [grid.originX, grid.originY - grid.height * grid.res, grid.originX + grid.width * grid.res, grid.originY],
        epsg: grid.epsg || 2056,
        heights: entry.mixed ? t('heights as in the input rasters') : 'LN02 (EPSG:5728)',
        grid,
        unit: 'm',
        statistics: [
          { label: t('Mean'), value: signed(stats.mean) },
          { label: t('Net volume'), value: formatVolume(stats.volumeNet) },
          { label: t('Area'), value: `${formatNumber(stats.area / 1e6, { maximumFractionDigits: 3 })} km²` },
        ],
        about: () => aboutOf(entry),
      };
    },
    getRowControls() {
      if (!results.length) return null;
      // Jüngstes zuoberst, wie in der Karte.
      const sublayers = [...results].reverse().map((entry) => {
        const transparency = Math.round((1 - entry.opacity) * 100);
        return {
          id: entry.id,
          name: entry.name,
          title: summaryOf(entry),
          // Register "Kontext": womit gerechnet.
          facts: [
            { label: 'DSM-1', value: entry.a.label || entry.a.date },
            { label: 'DSM-2', value: entry.b.label || entry.b.date },
            { label: t('Cell size'), value: `${formatNumber(entry.grid.res)} m` },
          ],
          visible: entry.visible,
          visibleLabel: t('Show {name} on the map', { name: entry.name }),
          removeLabel: t('Delete {name}', { name: entry.name }),
          slider: {
            id: `transparency:${entry.id}`,
            label: t('Transparency'),
            ariaLabel: `${entry.name} · ${t('Transparency')}`,
            min: 0,
            max: 95,
            step: 5,
            value: transparency,
            valueText: `${transparency}%`,
          },
          info: t('Mean {mean} · net volume {volume} · {area} km²', {
            mean: signed(entry.stats.mean),
            volume: formatVolume(entry.stats.volumeNet),
            area: formatNumber(entry.stats.area / 1e6, { maximumFractionDigits: 3 }),
          }),
          onToggle: () => updateResult(entry.id, { visible: !entry.visible }),
          onTransparency: (value) => updateResult(entry.id, { opacity: 1 - Number(value) / 100 }),
          onRename: (name) => updateResult(entry.id, { name }),
          // Pane Symbology: Stufen und Farben je Ergebnis.
          symbology: { ...entry.symbology, scheme: entry.scheme },
          legend: diffLegend(entry.scheme),
          onSymbology: (patch) => updateResult(entry.id, { symbology: patch }),
          onRemove: () => removeResult(entry.id),
          exportLabel: t('Export {name}', { name: entry.name }),
          onZoom: () => zoomToExtent(gridBoundsWgs84(entry.grid)),
          onExport: () => exportResult(entry.id),
        };
      });
      return {
        sublayers,
        legend: diffLegend((results.findLast((entry) => entry.visible) ?? latest()).scheme),
        infoTitle: t('Red: DSM-1 lower than DSM-2 · green: higher · below ±1 m transparent'),
      };
    },
    getStats() {
      const entry = latest();
      return {
        count: results.reduce((sum, item) => sum + item.stats.count, 0),
        lastUpdate: null,
        // Was gerechnet wurde, statt eines Anbieters.
        source: !entry
          ? 'DSM-DIFF'
          : results.length === 1
            ? summaryOf(entry)
            : t('{count} results · newest {summary}', { count: results.length, summary: summaryOf(entry) }),
        sourceVerbatim: true,
        error: enabled && results.some((item) => item.visible) && hostInfo.kind === 'none' ? NO_IMAGERY_HOST : null,
      };
    },
    /**
     * Info-XYZ: Δh an der Stelle (LV95) als oberste Sektion des Pop-ups, aus
     * dem obersten sichtbaren Ergebnis; ausserhalb null.
     */
    probeSection(point) {
      const hit = hitAt(point);
      if (!hit) return null;
      const { entry, value } = hit;
      return {
        title: entry.name || 'DSM-DIFF',
        accent: true,
        rows: [
          {
            label: 'Δh (DSM-1 − DSM-2)',
            hint: `${entry.a.date} − ${entry.b.date}`,
            value: value === value ? signed(value) : t('No data'),
            crs: entry.mixed ? undefined : 'EPSG:5728',
          },
        ],
        copy: value === value ? value.toFixed(2) : '',
      };
    },
    /** Sichtbare Ergebnisse mit Daten an der Stelle, oberstes zuerst (assetPick.js). */
    assetsAt(point) {
      if (!enabled) return [];
      return [...results]
        .reverse()
        .filter((entry) => entry.visible && Number.isFinite(valueAt(entry, point)))
        .map((entry) => `diff:${entry.id}`);
    },
    /** Data-Info: Δh an der Stelle und woraus es gerechnet wurde, je sichtbarem Ergebnis. */
    async describeAt(point) {
      if (!enabled || !Number.isFinite(point?.east)) return [];
      const list = [];
      for (let i = results.length - 1; i >= 0; i -= 1) {
        const entry = results[i];
        if (!entry.visible) continue;
        const value = valueAt(entry, point);
        if (value === undefined) continue;
        list.push({
          rank: 0,
          title: entry.name || 'DSM-DIFF',
          subtitle: [`${entry.a.date} − ${entry.b.date}`, `${entry.a.flightId} − ${entry.b.flightId}`].filter((text, i, all) => all.indexOf(text) === i).join(' · '),
          rows: [
            { label: 'Δh (DSM-1 − DSM-2)', value: value === value ? signed(value) : t('No data') },
            { label: 'DSM-1', value: `${entry.a.date} · ${entry.a.groupLabel}` },
            { label: 'DSM-2', value: `${entry.b.date} · ${entry.b.groupLabel}` },
            { label: t('Cell size'), value: metres(entry.grid.res, entry.grid.res < 1 ? 1 : 0) },
            { label: t('Reference system'), value: crsLine(entry) },
          ],
        });
      }
      return list;
    },
    diagnostics: () => ({ enabled, results: results.length, owned: owned.size }),
    destroy() {
      enabled = false;
      for (const id of [...owned.keys()]) detach(id);
      unsubscribeMap?.();
      unsubscribeMap = null;
      results = [];
      listeners.clear();
      viewer = null;
    },
  };
}
