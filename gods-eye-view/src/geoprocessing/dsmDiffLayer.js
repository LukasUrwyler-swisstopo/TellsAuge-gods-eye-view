import * as Cesium from 'cesium';
import { formatNumber, t } from '../i18n/index.js';
import { NO_IMAGERY_HOST, resolveImageryHost } from '../maps/imageryHost.js';
import { lv95ToWgs84, mercatorTileLattice } from '../data/lv95.js';
import { SWISS_IMAGERY_RANK, addRankedImageryLayer } from '../data/swissImageryOrder.js';
import { writeGeoTiff } from '../export/geotiff.js';

/**
 * @file Temporärer Layer "DSM-DIFF": das Ergebnis des Werkzeugs
 * DSM-Differenz (geoprocessing/dsmDiffTool.js), farbig über der Karte.
 *
 * Feste Klassen (gleich für jedes Ergebnis, damit Läufe vergleichbar sind):
 * |Δh| < 1 m bleibt durchsichtig (wie NoData, im Rauschen der DSM), darüber
 * die Stufen 1, 2, 3, 5, 7, 10, 20 und 50 m. Rot = DSM-1 tiefer als DSM-2
 * (z.B. Abtrag, Gletscherschwund, wenn DSM-1 die jüngere Befliegung ist),
 * Grün = höher; je grösser |Δh|, desto dunkler (ColorBrewer "Reds" und
 * "Greens", 9 Klassen ohne die hellste; Brewer 2003, colorbrewer2.org).
 * Der Layer steht im Contents Pane erst, wenn es ein Ergebnis gibt; er
 * gilt nur für die Sitzung (nicht in Links oder im Speicher).
 * @module geoprocessing/dsmDiffLayer
 */

export const DSM_DIFF_LAYER_ID = 'ch-dsm-diff';
const TILE_SIZE = 256;

/** Untere Grenzen der Klassen von |Δh| in m; darunter durchsichtig. */
export const DIFF_CLASS_BREAKS = Object.freeze([1, 2, 3, 5, 7, 10, 20, 50]);
/** Je Klasse von hell (1–2 m) bis dunkel (ab 50 m). */
const LOWER = [
  [254, 224, 210],
  [252, 187, 161],
  [252, 146, 114],
  [251, 106, 74],
  [239, 59, 44],
  [203, 24, 29],
  [165, 15, 21],
  [103, 0, 13],
];
const HIGHER = [
  [229, 245, 224],
  [199, 233, 192],
  [161, 217, 155],
  [116, 196, 118],
  [65, 171, 93],
  [35, 139, 69],
  [0, 109, 44],
  [0, 68, 27],
];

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
  return (value < 0 ? LOWER : HIGHER)[k];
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

const toCss = ([r, g, b]) => `rgb(${r}, ${g}, ${b})`;

/** Umschliessendes WGS84-Rechteck [W, S, O, N] eines LV95-Rasters. */
export function gridBoundsWgs84({ originX, originY, width, height, res }) {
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
 * Das Ergebnis als GeoTIFF (Float32, NoData −9999, EPSG:2056) mit den
 * Herkunftsangaben als GDAL-Metadaten; `cog`: mit Übersichten (COG).
 */
export function dsmDiffTiff({ grid, a, b }, { cog = true } = {}) {
  return writeGeoTiff({
    ...grid,
    cog,
    description: 'DSM-DIFF (DSM-1 - DSM-2)',
    metadata: {
      DSM_1: `${a.flightId} (${a.date}) ${a.href}`,
      DSM_2: `${b.flightId} (${b.date}) ${b.href}`,
      METHOD: `DSM-1 minus DSM-2, bilinear, cell ${grid.res} m`,
      CRS: 'CH1903+ / LV95 (EPSG:2056), heights LN02 (EPSG:5728)',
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
export function diffLegend() {
  const n = (value) => formatNumber(value);
  const last = DIFF_CLASS_BREAKS.length - 1;
  const classes = DIFF_CLASS_BREAKS.map((low, k) => ({ low, high: DIFF_CLASS_BREAKS[k + 1], k }));
  const lower = classes
    .map(({ low, high, k }) => ({
      color: toCss(LOWER[k]),
      label: k === last ? `≤ −${n(low)} m` : `−${n(high)}…−${n(low)} m`,
    }))
    .reverse();
  const higher = classes.map(({ low, high, k }) => ({
    color: toCss(HIGHER[k]),
    label: k === last ? `≥ +${n(low)} m` : `+${n(low)}…+${n(high)} m`,
  }));
  return [
    ...lower,
    { color: 'transparent', label: t('−1…+1 m: transparent'), blurb: t('Height differences between −1 and +1 m are not coloured.') },
    ...higher,
  ];
}

/** Der Layer (ein Modul des Layer-Managers). */
export function createDsmDiffLayer({ host = resolveImageryHost } = {}) {
  let viewer = null;
  let mapStack = null;
  let unsubscribeMap = null;
  let enabled = false;
  let opacity = 0.85;
  let result = null; // { grid, stats, a, b, range, created }
  let owned = null;
  let hostInfo = { collection: null, kind: 'none' };
  let rowListener = null;

  const usable = (collection) => collection && !collection.isDestroyed?.();

  /** Δh der Zelle unter einem LV95-Punkt (NaN = NoData), undefined ausserhalb. */
  function valueAt(point) {
    if (!result || !Number.isFinite(point?.east) || !Number.isFinite(point?.north)) return undefined;
    const { grid } = result;
    const col = Math.floor((point.east - grid.originX) / grid.res);
    const row = Math.floor((grid.originY - point.north) / grid.res);
    if (col < 0 || row < 0 || col >= grid.width || row >= grid.height) return undefined;
    return grid.values[row * grid.width + col];
  }

  function detach() {
    if (!owned) return;
    const { collection, layer } = owned;
    if (usable(collection) && collection.contains(layer)) collection.remove(layer, true);
    owned = null;
  }

  function provider(res) {
    const { originX, originY, width, height, values } = res.grid;
    // Rechteck in WGS84 (umschliessend).
    const [west, south, east, north] = gridBoundsWgs84(res.grid);
    const empty = document.createElement('canvas');
    empty.width = TILE_SIZE;
    empty.height = TILE_SIZE;
    return {
      tilingScheme: new Cesium.WebMercatorTilingScheme(),
      rectangle: Cesium.Rectangle.fromDegrees(west, south, east, north),
      tileWidth: TILE_SIZE,
      tileHeight: TILE_SIZE,
      minimumLevel: 0,
      maximumLevel: 22,
      tileDiscardPolicy: undefined,
      errorEvent: new Cesium.Event(),
      credit: new Cesium.Credit(t('DSM-DIFF · own calculation from swisstopo special flights')),
      proxy: undefined,
      hasAlphaChannel: true,
      getTileCredits: () => undefined,
      pickFeatures: () => undefined,
      // Cesium erwartet ein Promise (oder undefined); ein direkt zurückgegebenes
      // Bild hält die ganze Darstellung an ("imagePromise.then is not a function").
      async requestImage(x, y, level) {
        const lattice = mercatorTileLattice(x, y, level, TILE_SIZE, 8);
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
            const col = Math.floor((e - originX) / res.grid.res);
            const row = Math.floor((originY - n) / res.grid.res);
            if (col < 0 || row < 0 || col >= width || row >= height) continue;
            // NoData (NaN) und |Δh| < 1 m bleiben durchsichtig.
            const color = diffColor(values[row * width + col]);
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
    hostInfo =
      enabled && result
        ? host({ viewer, tileset: mapStack?.getImageryHostTileset?.() }) || {
            collection: null,
            kind: 'none',
          }
        : { collection: null, kind: 'none' };
    const wanted = enabled && result && usable(hostInfo.collection);
    if (owned && (!wanted || owned.collection !== hostInfo.collection || owned.result !== result))
      detach();
    if (wanted && !owned) {
      const layer = new Cesium.ImageryLayer(provider(result));
      layer.alpha = opacity;
      // Über allen Schweizer Rasterebenen.
      addRankedImageryLayer(hostInfo.collection, layer, SWISS_IMAGERY_RANK.survey + 0.5);
      owned = { layer, collection: hostInfo.collection, result };
    }
    viewer.scene?.requestRender?.();
  }

  return {
    id: DSM_DIFF_LAYER_ID,
    name: 'DSM-DIFF',
    icon: '±',
    source: 'DSM-DIFF',
    updateInterval: 0,
    /** Im Contents Pane erst mit einem Ergebnis. */
    get showInTogglePanel() {
      return Boolean(result);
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
    /**
     * Ein neues Ergebnis zeigen (ersetzt das vorherige).
     * @param {{grid:object, stats:object, a:object, b:object}} next
     */
    setResult(next) {
      result = next ? { ...next, created: Date.now() } : null;
      sync();
      rowListener?.();
    },
    getResult: () => result,
    /**
     * Für "Exportieren": das Ergebnis als Datei (COG), auch wenn der Layer
     * ausgeschaltet ist; null ohne Ergebnis.
     */
    getExport() {
      if (!result) return null;
      const current = result;
      const name = `DSM-DIFF_${current.a.date}_${current.b.date}.tif`.replace(/[^\w.-]+/g, '_');
      return {
        id: `temp:${DSM_DIFF_LAYER_ID}`,
        title: 'DSM-DIFF',
        label: `${current.a.date} − ${current.b.date} · ${formatNumber(current.grid.res)} m`,
        file: name,
        bbox: gridBoundsWgs84(current.grid),
        files: async () => [{ name, bytes: await dsmDiffTiff(current, { cog: true }), type: 'image/tiff' }],
      };
    },
    getParams: () => ({ opacity }),
    setParams(params = {}) {
      if (params.opacity === undefined) return false;
      const value = Number(params.opacity);
      if (!Number.isFinite(value)) return false;
      opacity = Math.min(1, Math.max(0.05, value));
      if (owned) owned.layer.alpha = opacity;
      viewer?.scene?.requestRender?.();
      return true;
    },
    setRowControlsListener(listener) {
      rowListener = typeof listener === 'function' ? listener : null;
    },
    getRowControls() {
      if (!result) return null;
      const { stats } = result;
      const percent = Math.round(opacity * 100);
      return {
        slider: {
          id: 'opacity',
          label: t('Opacity'),
          ariaLabel: `DSM-DIFF · ${t('Opacity')}`,
          min: 5,
          max: 100,
          step: 5,
          value: percent,
          valueText: `${percent}%`,
          params: (value) => ({ opacity: Number(value) / 100 }),
        },
        legend: diffLegend(),
        info: t('Mean {mean} · net volume {volume} · {area} km²', {
          mean: signed(stats.mean),
          volume: formatVolume(stats.volumeNet),
          area: formatNumber(stats.area / 1e6, { maximumFractionDigits: 3 }),
        }),
        infoTitle: t('Red: DSM-1 lower than DSM-2 · green: higher · below ±1 m transparent'),
      };
    },
    getStats() {
      return {
        count: result ? result.stats.count : 0,
        lastUpdate: null,
        // Was gerechnet wurde, statt eines Anbieters.
        source: result
          ? `${result.a.date} − ${result.b.date} · ${formatNumber(result.grid.res)} m`
          : 'DSM-DIFF',
        sourceVerbatim: true,
        error: enabled && result && hostInfo.kind === 'none' ? NO_IMAGERY_HOST : null,
      };
    },
    /**
     * Info-XYZ: Δh an der Stelle (LV95) als oberste Sektion des Pop-ups,
     * solange der Layer eingeschaltet ist; ausserhalb des Rasters null.
     */
    probeSection(point) {
      const value = enabled ? valueAt(point) : undefined;
      if (value === undefined) return null;
      return {
        title: 'DSM-DIFF',
        accent: true,
        rows: [
          {
            label: 'Δh (DSM-1 − DSM-2)',
            hint: `${result.a.date} − ${result.b.date}`,
            value: value === value ? signed(value) : t('No data'),
            crs: 'EPSG:5728',
          },
        ],
        copy: value === value ? value.toFixed(2) : '',
      };
    },
    /** Data-Info: Δh an der Stelle und woraus es gerechnet wurde. */
    async describeAt(point) {
      if (!enabled || !result || !Number.isFinite(point?.east)) return [];
      const { grid } = result;
      const value = valueAt(point);
      if (value === undefined) return [];
      return [
        {
          rank: 0,
          title: 'DSM-DIFF',
          subtitle: `${result.a.flightId} − ${result.b.flightId}`,
          rows: [
            { label: 'Δh (DSM-1 − DSM-2)', value: value === value ? signed(value) : t('No data') },
            { label: 'DSM-1', value: `${result.a.date} · ${result.a.groupLabel}` },
            { label: 'DSM-2', value: `${result.b.date} · ${result.b.groupLabel}` },
            { label: t('Cell size'), value: metres(grid.res, grid.res < 1 ? 1 : 0) },
            { label: t('Reference system'), value: 'CH1903+ / LV95 (EPSG:2056) · LN02 (EPSG:5728)' },
          ],
        },
      ];
    },
    diagnostics: () => ({ enabled, hasResult: Boolean(result), owned: Boolean(owned) }),
    destroy() {
      enabled = false;
      detach();
      unsubscribeMap?.();
      unsubscribeMap = null;
      result = null;
      viewer = null;
    },
  };
}
