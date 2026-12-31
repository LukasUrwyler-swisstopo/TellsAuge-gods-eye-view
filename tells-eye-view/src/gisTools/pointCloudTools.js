import { LV95_FRAME } from '../data/cloudFrame.js';
import { crsSync, transformBox } from '../data/crsRegistry.js';
import { formatNumber, msg, t } from '../i18n/index.js';
import { assetYearLabel, assetsCovering } from '../geoprocessing/assets.js';
import { alignedGrid } from '../geoprocessing/dsmDiff.js';
import { readCopcBox, readCopcHeader } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { pointInRing, ringArea, ringBbox } from './zonal.js';
import { advanced, numberOrNull, stepMessage, transparencyField } from './environment.js';
import { defaultPointFilter, fillGaps, pointFilterFields, pointLimit, pointTest, setPointFilter } from './pointFilter.js';
import { boxVisible, rankByFocus } from '../geoprocessing/viewFocus.js';
import { clipField, takeClip, zoneOptions } from './clipAreas.js';
import { MAX_TOOL_CELLS, areaText, drawnAreas, maskGrid, sourceAbout } from './rasterSources.js';
import { rowMask } from './ringMask.js';
import { createRunner, runJob } from './rasterTools.js';

/**
 * @file Ribbon ▸ Punktwolken-Funktionen (nach RustGIS: lidar.grid und
 * LiDAR-Statistik, crates/analysis/src/tools/lidar.rs; Apache-2.0, hier neu
 * geschrieben), für die COPC-Punktwolken der Spezialbefliegungen:
 * - DSM aus Punktwolke: die Punkte im Ausschnitt bzw. einer gezeichneten
 *   Fläche in ein LV95-Raster (höchster, tiefster, mittlerer Punkt je Zelle
 *   oder Punktdichte), wahlweise nur eine Klasse; Ergebnis-Layer, Export COG.
 * - Punktwolken-Statistik in einer gezeichneten Fläche: Punktzahl, Dichte,
 *   mittlerer Abstand, Höhen und Klassen.
 * Gelesen werden nur die Oktree-Knoten im Gebiet (HTTP-Range, wie die Ebene).
 * @module gisTools/pointCloudTools
 */

const RESOLUTIONS = [0.25, 0.5, 1, 2, 5, 10];
/** Höchstens so viele Zellen für die "Fläche mit Punkten". */
const MAX_COVER_CELLS = 4_000_000;
const MAX_POINTS = 25_000_000;
const metres = (value, digits = 2) => `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} m`;

/** Klassen nach ASPRS LAS 1.4 (Auswahl). */
export const LAS_CLASSES = Object.freeze({
  0: msg('Never classified'),
  1: msg('Unclassified'),
  2: msg('Ground'),
  3: msg('Low vegetation'),
  4: msg('Medium vegetation'),
  5: msg('High vegetation'),
  6: msg('Building'),
  7: msg('Low noise'),
  9: msg('Water'),
  17: msg('Bridge deck'),
  18: msg('High noise'),
});

/** Klassenfilter: welche Punkte zählen. */
export const CLASS_FILTERS = Object.freeze({
  all: { label: msg('All points'), test: () => true },
  'no-noise': { label: msg('Without noise (7, 18)'), test: (c) => c !== 7 && c !== 18 },
  ground: { label: msg('Ground (2)'), test: (c) => c === 2 },
  vegetation: { label: msg('Vegetation (3–5)'), test: (c) => c >= 3 && c <= 5 },
  building: { label: msg('Buildings (6)'), test: (c) => c === 6 },
});

/**
 * Punkte in ein Raster (Zellmitten-Raster `grid`): `statistic` 'max', 'min',
 * 'mean' oder 'density' (Punkte je m²). Gibt Funktionen zum Sammeln und
 * Abschliessen zurück (rein, testbar).
 */
export function createPointGridder(grid, statistic = 'max', classTest = () => true) {
  const { originX, originY, width, height, res } = grid;
  const cells = width * height;
  const values = new Float32Array(cells).fill(Number.NaN);
  const counts = new Uint32Array(cells);
  const sums = statistic === 'mean' ? new Float64Array(cells) : null;
  let used = 0;
  return {
    add(xs, ys, zs, cls, count) {
      for (let i = 0; i < count; i += 1) {
        if (!classTest(cls[i], zs[i])) continue;
        const col = Math.floor((xs[i] - originX) / res);
        const row = Math.floor((originY - ys[i]) / res);
        if (col < 0 || row < 0 || col >= width || row >= height) continue;
        const cell = row * width + col;
        const z = zs[i];
        counts[cell] += 1;
        used += 1;
        if (statistic === 'max') {
          if (!(values[cell] >= z)) values[cell] = z;
        } else if (statistic === 'min') {
          if (!(values[cell] <= z)) values[cell] = z;
        } else if (statistic === 'mean') sums[cell] += z;
      }
    },
    finish() {
      if (statistic === 'mean') for (let c = 0; c < cells; c += 1) values[c] = counts[c] ? sums[c] / counts[c] : Number.NaN;
      if (statistic === 'density') {
        const area = res * res;
        for (let c = 0; c < cells; c += 1) values[c] = counts[c] / area;
      }
      return { grid: { ...grid, values }, counts, used, empty: counts.reduce((n, c) => n + (c === 0 ? 1 : 0), 0) };
    },
  };
}

/** Punkte, leere und gefüllte Zellen im Zuschnitt `ring` (null: ganzes Raster), nach Zellmitten wie `maskGrid`. */
export function countInside({ values, width, height, originX, originY, res }, counts, ring = null) {
  const sum = { used: 0, cells: 0, empty: 0, filled: 0 };
  for (let row = 0; row < height; row += 1) {
    const inside = ring ? rowMask(ring, originY - (row + 0.5) * res) : () => true;
    for (let col = 0; col < width; col += 1) {
      if (!inside(originX + (col + 0.5) * res)) continue;
      const cell = row * width + col;
      sum.cells += 1;
      sum.used += counts[cell];
      if (counts[cell]) continue;
      sum.empty += 1;
      if (values[cell] === values[cell]) sum.filled += 1;
    }
  }
  return sum;
}

/** Bezugssystem einer Punktwolke für Listen: Lage · Höhe. */
export const frameText = (frame) => [frame.label, frame.heights].filter(Boolean).join(' · ');

/**
 * Wählbare Punktwolken (COPC) im Kartenausschnitt: importierte, dann die
 * Spezialbefliegungen; je das Nächste zur Bildmitte und dort das Neuste zuerst.
 * `onImports` bekommt die importierten sofort, ohne auf das Verzeichnis der
 * Befliegungen (STAC) zu warten.
 */
export async function cloudSources(ctx, { onImports = () => {} } = {}) {
  const front = [];
  const area = ctx.area();
  for (const item of ctx.imports?.list?.() ?? []) {
    if (item.kind !== 'copc') continue;
    const source = ctx.imports.sourceOf?.(item.id);
    if (!source) continue;
    const frame = source.frame ?? LV95_FRAME;
    // Web-Mercator, Fuss: Flächen und Abstände wären keine Meter.
    if (!frame.metric) continue;
    if (!boxVisible(source.bbox, area)) continue;
    front.push({
      id: `import:${item.id}`,
      label: item.name,
      name: item.name,
      bbox: source.bbox,
      dataDate: source.dataDate ?? null,
      href: source.url,
      about: source.about,
      frame,
    });
  }
  const own = rankByFocus(front, area, (cloud) => ({ box: cloud.bbox, time: Date.parse(cloud.dataDate?.start ?? '') }));
  onImports(own);
  let flights = [];
  try {
    await ctx.index.ensure?.();
    const assets = await assetsCovering(ctx.index.entries(), ctx.area(), ['pointcloud'], { fetchImpl: ctx.fetchImpl });
    flights = assets.map((asset) => ({ asset, id: asset.id, label: assetYearLabel(asset), href: asset.href, dataDate: sourceAbout({ kind: 'asset', asset }).dataDate, about: sourceAbout({ kind: 'asset', asset }), frame: LV95_FRAME }));
  } catch (error) {
    console.warn('[GIS] point cloud list failed:', error);
  }
  return [...own, ...flights];
}

/**
 * Die Fläche, auf der Punkte liegen (für eine ehrliche Dichte, wenn eine
 * gezeichnete Fläche über den Rand der Befliegung reicht): Punktzahlen in
 * einem feinen Raster; zu dünn besetzte Zellen (im Mittel < 3 Punkte) werden
 * zu 2×2 zusammengefasst, damit Lücken zwischen den Punkten nicht als leer
 * zählen. Zellen am Rand zählen ganz.
 * @param {Uint32Array} counts Punkte je Zelle, zeilenweise.
 * @param {number} width
 * @param {number} height
 * @param {number} cell Zellgrösse (m).
 * @returns {{area: number, cell: number}}
 */
export function coveredArea(counts, width, height, cell) {
  let grid = counts;
  let w = width;
  let h = height;
  let size = cell;
  for (;;) {
    let occupied = 0;
    let points = 0;
    for (let i = 0; i < grid.length; i += 1)
      if (grid[i]) {
        occupied += 1;
        points += grid[i];
      }
    if (!occupied || points / occupied >= 3 || size >= 16 || (w < 2 && h < 2)) return { area: occupied * size * size, cell: size };
    const nw = Math.ceil(w / 2);
    const nh = Math.ceil(h / 2);
    const next = new Uint32Array(nw * nh);
    for (let r = 0; r < h; r += 1)
      for (let c = 0; c < w; c += 1) next[(r >> 1) * nw + (c >> 1)] += grid[r * w + c];
    grid = next;
    w = nw;
    h = nh;
    size *= 2;
  }
}

/** Die Liste der Punktwolken neu lesen; eine überholte Antwort (Karte weitergezogen) zählt nicht mehr. */
export async function refreshClouds(ctx, getState, present, { onImports = false } = {}) {
  const state = getState();
  if (!state) return false;
  const token = (state.cloudsToken = {});
  const valid = () => getState() === state && state.cloudsToken === token;
  state.loading = true;
  present();
  const clouds = await cloudSources(ctx, onImports ? { onImports: (own) => valid() && own.length && (takeClouds(state, own), present()) } : {});
  if (!valid()) return false;
  takeClouds(state, clouds);
  state.loading = false;
  present();
  return true;
}

/**
 * Neue Liste `clouds` übernehmen: eine von Hand gewählte Punktwolke bleibt,
 * auch wenn die Karte weiterzieht; sonst gilt die erste.
 */
export function takeClouds(state, clouds) {
  const picked = state.pickedCloud && state.clouds.find((cloud) => cloud.id === state.pickedCloud);
  const kept = picked && !clouds.some((cloud) => cloud.id === picked.id) && !picked.id.startsWith('import:') ? [picked.outside ? picked : { ...picked, outside: true, label: `${picked.label} · ${t('outside the map view')}` }] : [];
  state.clouds = [...clouds, ...kept];
  state.cloudId = (state.clouds.find((cloud) => cloud.id === state.pickedCloud) ?? state.clouds[0])?.id ?? null;
}

function tooManyText(error, limit = MAX_POINTS) {
  return t('{points} million points in this area are too many (at most {max} million): zoom in, draw a smaller area or choose a larger cell size.', {
    points: formatNumber((error.points || 0) / 1e6, { maximumFractionDigits: 1 }),
    max: formatNumber(limit / 1e6),
  });
}

// ── DSM aus Punktwolke ──────────────────────────────────────────────────────
export function createPointCloudDsmTool(ctx) {
  let state = null;
  const runner = createRunner(() => present());

  function present() {
    if (!state) {
      ctx.annotations?.release?.('pc-dsm');
      ctx.publish('pc-dsm', { open: false, icon: 'blur_on', startLabel: t('New raster from point cloud') });
      return;
    }
    ctx.publish('pc-dsm', {
      open: true,
      note: t('Rasterises the points of a special-flight point cloud (COPC) in the map view or clipped to a polygon: highest point (DSM), lowest, mean or point density per cell. Only the octree nodes of the area are read.'),
      fields: [
        {
          id: 'cloud',
          type: 'select',
          pick: true,
          label: t('Point cloud'),
          value: state.cloudId,
          options: state.clouds.map((cloud) => ({ value: cloud.id, label: cloud.label })),
          hint: state.loading ? t('Looking for point clouds in the map view …') : !state.clouds.length ? t('No point cloud in this view. Move the map to a special flight (Switzerland › swisstopo).') : '',
        },
        {
          id: 'statistic',
          type: 'segmented',
          label: t('Value per cell'),
          value: state.statistic,
          options: [
            { value: 'max', label: t('Max (DSM)'), title: t('Highest point per cell: surface model') },
            { value: 'min', label: t('Min'), title: t('Lowest point per cell') },
            { value: 'mean', label: t('Mean') },
            { value: 'density', label: t('Density'), title: t('Points per m²') },
          ],
        },
        {
          id: 'classes',
          type: 'select',
          label: t('Classes'),
          value: state.classes,
          options: Object.entries(CLASS_FILTERS).map(([value, entry]) => ({ value, label: t(entry.label) })),
        },
        {
          id: 'resolution',
          type: 'select',
          label: t('Cell size'),
          value: String(state.resolution),
          options: RESOLUTIONS.map((res) => ({ value: String(res), label: `${formatNumber(res)} m` })),
        },
        clipField(ctx.annotations, { owner: 'pc-dsm', value: state.areaId, onGone: (value) => (state.areaId = value), base: [{ value: 'view', label: t('Map view') }, { value: 'full', label: t('Whole point cloud') }] }),
        { id: 'name', type: 'text', label: t('Output name (temporary layer)'), value: state.name, placeholder: t('Raster from point cloud') },
        // Erweitert (Abschnitt "Erweiterte Einstellungen").
        advanced({ id: 'ownResolution', type: 'text', lazy: true, label: t('Own cell size (m)'), value: state.ownResolution, placeholder: t('as chosen above') }, ''),
        ...(state.statistic === 'density' ? [] : [advanced({ id: 'fill', type: 'select', label: t('Fill cells without points'), value: state.fill, options: [{ value: '0', label: t('No (NoData)') }, ...['1', '2', '5', '10'].map((n) => ({ value: n, label: t('from neighbours up to {n} cells', { n }) }))] }, '0')]),
        ...(state.statistic === 'density' ? [] : [advanced({ id: 'reading', type: 'segmented', label: t('Points used'), value: state.reading, options: [{ value: 'all', label: t('All (exact)') }, { value: 'thin', label: t('Thinned (faster)') }] }, 'all')]),
        ...pointFilterFields(state.points, MAX_POINTS),
        transparencyField(state),
      ],
      busy: runner.busy,
      progress: state.progress,
      message: state.message,
      rows: state.rows,
      actions: [
        { id: 'close', label: t('Close') },
        ...(runner.busy ? [{ id: 'cancel', label: t('Cancel') }] : []),
        { id: 'compute', label: t('Calculate'), primary: true, disabled: runner.busy || !state.cloudId },
      ],
    });
  }

  async function refresh() {
    await refreshClouds(ctx, () => state, present);
  }

  async function compute() {
    const job = state;
    const cloud = job.clouds.find((entry) => entry.id === job.cloudId);
    if (!cloud) return;
    // Gerechnet wird im Bezugssystem der Datei.
    const { frame } = cloud;
    const { statistic, areaId, points } = job;
    const density = statistic === 'density';
    const limit = pointLimit(points, MAX_POINTS);
    const drawn = drawnAreas(ctx.annotations?.list?.() || [], undefined, frame.crs.forward).find((entry) => entry.id === areaId);
    const view = ctx.area();
    await runJob(runner, present, job, async (signal) => {
      const whole = areaId === 'full' ? await readCopcHeader(cloud.href, ctx.fetchImpl).catch(() => null) : null;
      if (areaId === 'full' && !whole) throw new Error(t('The extent of the point cloud could not be read.'));
      const bbox = whole ? [whole.min[0], whole.min[1], whole.max[0], whole.max[1]] : drawn ? ringBbox(drawn.ring) : frame.epsg === 2056 ? view?.lv95 : view && transformBox(view.wgs84, crsSync(4326), frame.crs);
      if (!bbox) throw new Error(t('The map view could not be determined.'));
      const ownRes = numberOrNull(job.ownResolution);
      const res = ownRes > 0 ? ownRes : Number(job.resolution);
      const grid = alignedGrid(bbox, res);
      if (!grid.width || !grid.height || grid.width * grid.height > MAX_TOOL_CELLS) throw new Error(t('The area is too large for this cell size: zoom in or choose a larger cell size.'));
      const filter = CLASS_FILTERS[job.classes] ?? CLASS_FILTERS.all;
      const gridder = createPointGridder(grid, statistic, pointTest(filter.test, points));
      const read = await readCopcBox(cloud.href, bbox, {
        // Vorgabe: alle Punkte, sonst wäre z.B. das Maximum nicht der höchste Punkt der Zelle.
        // "Ausgedünnt": Oktree-Stufen bis zum halben Zellabstand.
        spacing: !density && job.reading === 'thin' ? res / 2 : 0,
        maxPoints: limit,
        // Zu viele Punkte: für Höhen gröbere Oktree-Stufen lesen statt abbrechen.
        thin: !density,
        signal,
        fetchImpl: ctx.fetchImpl,
        onPoints: (xs, ys, zs, cls, count) => gridder.add(xs, ys, zs, cls, count),
        onProgress: (done, total) => {
          job.progress = done / Math.max(1, total);
          present();
        },
      }).catch((error) => {
        throw error?.code === 'too-many-points' ? new Error(tooManyText(error, limit)) : error;
      });
      const { grid: result, counts } = gridder.finish();
      if (!density && Number(job.fill)) fillGaps(result, Number(job.fill));
      const { used, empty, filled, cells } = countInside(result, counts, drawn?.ring);
      if (!used) throw new Error(t('No points of these classes in this area.'));
      // Zuschnitt: nur Zellen im Polygon.
      if (drawn) maskGrid(result, { maskRing: drawn.ring });
      const kind = { max: t('Max (DSM)'), min: t('Min'), mean: t('Mean'), density: t('Density') }[statistic];
      const name = job.name.trim() || `${kind} · ${(cloud.name ?? cloud.label.split(' · ')[0])} · ${formatNumber(res)} m`;
      ctx.addAnalysisResult({
        kind: 'grid',
        name,
        grid: { ...result, epsg: frame.epsg },
        opacity: 1 - job.transparency / 100,
        ramp: density ? 'viridis' : 'terrain',
        unit: density ? t('pts/m²') : 'm',
        info: `${kind} · ${formatNumber(res)} m · ${formatNumber(used)} ${t('points')}`,
        source: `${t('Point cloud')} ${cloud.label}`,
        dataDate: cloud.dataDate ?? null,
        origin: cloud.about,
      });
      job.rows = [
        { label: t('Point cloud'), value: cloud.label },
        { label: t('Points used'), value: `${formatNumber(used)}${read.thinned || job.reading === 'thin' ? ' · ' + t('thinned, point spacing ≈ {spacing}', { spacing: metres(read.spacing) }) : ''}` },
        { label: t('Cell size'), value: `${formatNumber(res)} m · ${formatNumber(grid.width)} × ${formatNumber(grid.height)}` },
        { label: t('Cells without points'), value: `${formatNumber(empty)} (${formatNumber((100 * empty) / Math.max(1, cells), { maximumFractionDigits: 1 })} %)${filled ? ` · ${t('{n} filled from neighbours', { n: formatNumber(filled) })}` : ''}` },
        { label: t('Reference system'), value: frameText(frame) },
      ];
      job.message = read.thinned
        ? { kind: 'warn', text: t('"Analysis-{name}" was calculated from thinned points, because the area holds more than {max} million: single highest and lowest points can be missing. Exact: choose a smaller area or raise "Points read at most" in the advanced settings.', { name, max: formatNumber(limit / 1e6) }) }
        : { kind: 'ok', text: t('"Analysis-{name}" is listed under Temporary layers; the export symbol next to it saves it (COG, GeoTIFF, PNG …).', { name }) };
      job.name = '';
    }, t('Reading the point cloud …'));
  }

  return {
    id: 'pc-dsm',
    refresh: () => (state ? refresh() : undefined),
    open() {
      state ||= { clouds: [], cloudId: null, statistic: 'max', classes: 'no-noise', resolution: 1, areaId: 'view', name: '', ownResolution: '', fill: '0', reading: 'all', transparency: 0, points: defaultPointFilter(), pickedCloud: null, progress: null, message: null, rows: null, loading: false };
      present();
      void refresh();
    },
    close() {
      runner.cancel();
      state = null;
      present();
    },
    get isOpen() {
      return Boolean(state);
    },
    field(id, value) {
      if (!state) return;
      if (setPointFilter(state.points, id, value)) state.message = null;
      else if (id === 'cloud') {
        state.cloudId = value;
        state.pickedCloud = value;
      } else if (id === 'ownResolution') state.ownResolution = String(value).slice(0, 20);
      else if (id === 'fill') state.fill = value;
      else if (id === 'reading') state.reading = value === 'thin' ? 'thin' : 'all';
      else if (id === 'transparency') state.transparency = Math.max(0, Math.min(95, Number(value) || 0));
      else if (id === 'statistic') state.statistic = value;
      else if (id === 'classes') state.classes = value;
      else if (id === 'resolution') state.resolution = Number(value);
      else if (id === 'area') takeClip(ctx.annotations, 'pc-dsm', value, (next) => state && (state.areaId = next), present);
      else if (id === 'name') state.name = String(value).slice(0, 120);
      present();
    },
    action(id) {
      if (id === 'compute') void compute();
      else if (id === 'cancel') runner.cancel(state);
      else if (id === 'close') this.close();
    },
    present,
  };
}

// ── Punktwolken-Statistik ───────────────────────────────────────────────────
export function createPointCloudStatsTool(ctx) {
  let state = null;
  const runner = createRunner(() => present());

  function present() {
    if (!state) {
      ctx.annotations?.release?.('pc-stats');
      ctx.publish('pc-stats', { open: false, icon: 'scatter_plot', startLabel: t('New point cloud statistics') });
      return;
    }
    const areas = drawnAreas(ctx.annotations?.list?.() || []);
    if (!areas.some((area) => area.id === state.areaId)) state.areaId = areas[0]?.id ?? null;
    ctx.publish('pc-stats', {
      open: true,
      note: t('All points of a special-flight point cloud inside a drawn area: number, density, mean spacing, heights and classes.'),
      fields: [
        {
          id: 'cloud',
          type: 'select',
          pick: true,
          label: t('Point cloud'),
          value: state.cloudId,
          options: state.clouds.map((cloud) => ({ value: cloud.id, label: cloud.label })),
          hint: state.loading ? t('Looking for point clouds in the map view …') : !state.clouds.length ? t('No point cloud in this view. Move the map to a special flight (Switzerland › swisstopo).') : '',
        },
        clipField(ctx.annotations, {
          owner: 'pc-stats',
          value: state.areaId,
          label: t('Zone (clipping polygon)'),
          ...zoneOptions(areas.length > 0),
          hint: areas.length ? '' : t('Draw a polygon in the map or show a polygon layer.'),
        }),
        {
          id: 'classes',
          type: 'select',
          label: t('Classes'),
          value: state.classes,
          options: Object.entries(CLASS_FILTERS).map(([value, entry]) => ({ value, label: t(entry.label) })),
        },
        ...pointFilterFields(state.points, MAX_POINTS),
      ],
      busy: runner.busy,
      progress: state.progress,
      message: stepMessage(state, !runner.busy && state.cloudId && !state.areaId, t('Next: choose or draw the polygon.')),
      rows: state.rows,
      actions: [
        { id: 'close', label: t('Close') },
        ...(runner.busy ? [{ id: 'cancel', label: t('Cancel') }] : []),
        { id: 'compute', label: t('Calculate'), primary: true, disabled: runner.busy || !state.cloudId || !state.areaId },
      ],
    });
  }

  async function compute() {
    const job = state;
    const cloud = job.clouds.find((entry) => entry.id === job.cloudId);
    const area = cloud && drawnAreas(ctx.annotations?.list?.() || [], undefined, cloud.frame.crs.forward).find((entry) => entry.id === job.areaId);
    if (!cloud || !area) return;
    const limit = pointLimit(job.points, MAX_POINTS);
    await runJob(runner, present, job, async (signal) => {
      const test = pointTest((CLASS_FILTERS[job.classes] ?? CLASS_FILTERS.all).test, job.points);
      let count = 0;
      let sum = 0;
      let sumSq = 0;
      let min = Infinity;
      let max = -Infinity;
      const classes = new Map();
      // Punkte je Zelle für die Fläche mit Punkten (1 m, bei grossen Flächen gröber).
      const box = ringBbox(area.ring);
      const cell = Math.max(1, Math.sqrt(((box[2] - box[0]) * (box[3] - box[1])) / MAX_COVER_CELLS));
      const coverW = Math.max(1, Math.ceil((box[2] - box[0]) / cell));
      const coverH = Math.max(1, Math.ceil((box[3] - box[1]) / cell));
      const cover = new Uint32Array(coverW * coverH);
      await readCopcBox(cloud.href, box, {
        maxPoints: limit,
        signal,
        fetchImpl: ctx.fetchImpl,
        onPoints: (xs, ys, zs, cls, n) => {
          for (let i = 0; i < n; i += 1) {
            if (!test(cls[i], zs[i]) || !pointInRing(xs[i], ys[i], area.ring)) continue;
            const z = zs[i];
            count += 1;
            sum += z;
            sumSq += z * z;
            if (z < min) min = z;
            if (z > max) max = z;
            classes.set(cls[i], (classes.get(cls[i]) || 0) + 1);
            const col = Math.min(coverW - 1, Math.floor((xs[i] - box[0]) / cell));
            const row = Math.min(coverH - 1, Math.floor((box[3] - ys[i]) / cell));
            cover[row * coverW + col] += 1;
          }
        },
        onProgress: (done, total) => {
          job.progress = done / Math.max(1, total);
          present();
        },
      }).catch((error) => {
        throw error?.code === 'too-many-points' ? new Error(tooManyText(error, limit)) : error;
      });
      if (!count) throw new Error(t('No points of these classes in this area.'));
      const polygon = ringArea(area.ring);
      // Dichte nur über der Fläche mit Punkten: reicht die gezeichnete Fläche
      // über den Rand der Befliegung, wäre sie sonst viel zu klein.
      const covered = Math.min(polygon, coveredArea(cover, coverW, coverH, cell).area);
      const density = count / covered;
      const mean = sum / count;
      const rows = [
        { label: t('Drawn area'), value: `${area.name} · ${areaText(polygon)}` },
        { label: t('Point cloud'), value: cloud.label },
        { label: t('Points'), value: formatNumber(count) },
        { label: t('Area with points'), value: `${areaText(covered)} (${formatNumber((100 * covered) / polygon, { maximumFractionDigits: 0 })} %)` },
        { label: t('Density'), value: `${formatNumber(density, { maximumFractionDigits: 1 })} ${t('pts/m²')}` },
        { label: t('Mean point spacing'), value: metres(Math.sqrt(1 / density)) },
        { label: 'Min / Max', value: `${metres(min)} / ${metres(max)}` },
        { label: t('Mean'), value: metres(mean) },
        { label: t('Standard deviation'), value: metres(Math.sqrt(Math.max(0, sumSq / count - mean * mean))) },
      ];
      for (const [code, n] of [...classes].sort((a, b) => b[1] - a[1]))
        rows.push({
          label: `${t('Class')} ${code}`,
          value: `${LAS_CLASSES[code] ? t(LAS_CLASSES[code]) : t('other')} · ${formatNumber(n)} (${formatNumber((100 * n) / count, { maximumFractionDigits: 1 })} %)`,
        });
      rows.push({ label: t('Heights'), value: cloud.frame.epsg === 2056 ? 'LN02 (EPSG:5728)' : cloud.frame.heights || t('as in the file') });
      job.rows = rows;
    }, t('Reading the point cloud …'));
  }

  async function refresh() {
    await refreshClouds(ctx, () => state, present);
  }

  return {
    id: 'pc-stats',
    refresh: () => (state ? refresh() : undefined),
    open() {
      state ||= { clouds: [], cloudId: null, areaId: null, classes: 'all', points: defaultPointFilter(), pickedCloud: null, progress: null, message: null, rows: null, loading: false };
      present();
      void refresh();
    },
    close() {
      runner.cancel();
      state = null;
      present();
    },
    get isOpen() {
      return Boolean(state);
    },
    field(id, value) {
      if (!state) return;
      if (setPointFilter(state.points, id, value)) state.message = null;
      else if (id === 'cloud') {
        state.cloudId = value;
        state.pickedCloud = value;
      } else if (id === 'area') {
        takeClip(ctx.annotations, 'pc-stats', value, (next) => state && (state.areaId = next), present);
        if (ctx.annotations?.drawing?.('pc-stats')) return present();
      } else if (id === 'classes') state.classes = value;
      state.rows = null;
      present();
    },
    action(id) {
      if (id === 'compute') void compute();
      else if (id === 'cancel') runner.cancel(state);
      else if (id === 'close') this.close();
    },
    present,
  };
}
