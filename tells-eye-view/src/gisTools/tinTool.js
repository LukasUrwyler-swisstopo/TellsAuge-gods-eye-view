import { crsSync, transformBox } from '../data/crsRegistry.js';
import { formatNumber, msg, t } from '../i18n/index.js';
import { alignGrid } from '../export/exportDialog.js';
import { newResultGroup } from './analysisLayer.js';
import { connectTinWorker } from './tinSession.js';
import { additionsAbout, createTinAdditions } from './tinInputs.js';
import { TIN_DEFAULTS, cellLayer, defaultVip, metres, methodField, pointFields, publishTin, rareFields, resultFields, setTinField, tinFailure, tinMethodText, tinReport, tinSettings, transparencyField } from './tinFields.js';
import { readCopcBox, readCopcHeader } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { ringBbox } from './zonal.js';
import { advanced, numberOrNull } from './environment.js';
import { defaultPointFilter, pointFilterFields, pointLimit, pointTest, setPointFilter } from './pointFilter.js';
import { clipField, takeClip } from './clipAreas.js';
import { MAX_TOOL_CELLS, drawnAreas } from './rasterSources.js';
import { CLASS_FILTERS, cloudSources, frameText, takeClouds } from './pointCloudTools.js';
import { EDGE_FACTOR, MAX_NODES, createThinner } from './tin.js';

/**
 * @file Ribbon ▸ DEM-PointCloud Tools ▸ TIN: aus den Punkten einer
 * Punktwolke (GLAMOS, Rapid Mapping, Import) ein Dreiecksnetz (Delaunay) oder
 * Thiessen-Polygone, im Kartenausschnitt, in einem Perimeter oder für die ganze
 * Punktwolke. Ergebnis: das TIN als bearbeitbarer Layer (analysisLayer.js) bzw. die
 * Zellen, dazu ein Höhenraster. Triangulation, Auswahl der Punkte (alle, VIP, Z-Toleranz)
 * und Schwellenwerte teilt es mit dem TIN aus einem Raster (tinFields.js, rasterTinTool.js).
 *
 * Gelesen wird etwas über den Perimeter hinaus, damit das Netz am Rand
 * stimmt; zugeschnitten wird streng am Perimeter. In ein TIN lassen sich gleich
 * Linien, Polygone und Punkte einbauen, z.B. ein Seespiegel (tinInputs.js). Rechnung: tin.js im Worker.
 * @module gisTools/tinTool
 */

const ID = 'pc-tin';
const SPACINGS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50];
/** Knoten, die der automatische Punktabstand höchstens erwarten lässt: mit Thiessen-Zellen als Layer bzw. für ein TIN oder nur das Raster. */
const AUTO_NODES = Object.freeze({ faces: 90_000, raster: 600_000 });
const MAX_POINTS = 25_000_000;

const RULES = Object.freeze({
  centre: msg('Point nearest to the cell centre'),
  min: msg('Lowest point (terrain)'),
  max: msg('Highest point (surface)'),
});
const number = (value, digits = 2) => formatNumber(value, { maximumFractionDigits: digits });
const text = (state, id) => numberOrNull(state[id]);

/** Automatischer Punktabstand: der feinste mit höchstens `AUTO_NODES` Zellen. */
export const autoSpacing = ([x0, y0, x1, y1], faces = true) => SPACINGS.find((s) => s >= 0.25 && ((x1 - x0) * (y1 - y0)) / (s * s) <= AUTO_NODES[faces ? 'faces' : 'raster']) ?? SPACINGS.at(-1);

/** Eintrag der Auswahllisten, solange eine eigene Angabe gilt. */
const OWN = 'own';
const ownOption = (value, unit = '') => (value.trim() ? [{ value: OWN, label: t('Own value: {value}', { value: [value.trim(), unit].filter(Boolean).join(' ') }) }] : []);
const DEFAULTS = Object.freeze({ ...TIN_DEFAULTS, select: 'all', classes: 'no-noise', spacing: 'auto', areaId: 'view', rule: 'centre', ownSpacing: '' });

export function createTinTool(ctx, { createWorker = () => new Worker(new URL('./tin.worker.js', import.meta.url), { type: 'module' }), read = readCopcBox, readHeader = readCopcHeader } = {}) {
  let state = null;
  /** {controller, link} der laufenden Rechnung. */
  let job = null;
  const additions = createTinAdditions(ctx, ID, () => present());

  /** Ausdehnung ganzer Punktwolken aus dem Kopf der Datei: Adresse → [x0, y0, x1, y1]. */
  const extents = new Map();
  const cloudOf = () => state.clouds.find((entry) => entry.id === state.cloudId) ?? null;
  /** Perimeter im Bezugssystem der Datei: {ring, bbox}, oder null. */
  function areaOf(cloud) {
    const { frame } = cloud;
    const drawn = drawnAreas(ctx.annotations?.list?.() || [], undefined, frame.crs.forward).find((entry) => entry.id === state.areaId);
    if (drawn) return { ring: drawn.ring, bbox: ringBbox(drawn.ring) };
    const view = ctx.area();
    const bbox = state.areaId === 'full' ? extents.get(cloud.href) : frame.epsg === 2056 ? view?.lv95 : view && transformBox(view.wgs84, crsSync(4326), frame.crs);
    if (!bbox) return null;
    const [x0, y0, x1, y1] = bbox;
    return { ring: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], bbox };
  }
  /** Die Ausdehnung der gewählten Punktwolke holen, wenn sie ganz gerechnet werden soll. */
  async function wholeExtent() {
    const cloud = state && cloudOf();
    if (!cloud || state.areaId !== 'full' || extents.has(cloud.href)) return;
    const { min, max } = await readHeader(cloud.href, ctx.fetchImpl);
    extents.set(cloud.href, [min[0], min[1], max[0], max[1]]);
    present();
  }
  const loadExtent = () => void wholeExtent().catch((error) => console.warn('[TIN] extent failed:', error));
  /** Alle Zellen als Layer verlangen einen gröberen Punktabstand; ein TIN oder eine Auswahl nicht. */
  const coarse = () => cellLayer(state) && state.select === 'all';
  const spacingOf = (bbox) => {
    const own = text(state, 'ownSpacing');
    if (own > 0) return Math.max(0.05, own);
    return state.spacing === 'auto' ? bbox && autoSpacing(bbox, coarse()) : Number(state.spacing);
  };

  function present() {
    if (!state) {
      ctx.annotations?.release?.(ID);
      ctx.publish(ID, { open: false, icon: 'change_history', startLabel: t('New TIN') });
      return;
    }
    const cloud = cloudOf();
    const bbox = cloud && areaOf(cloud)?.bbox;
    const thiessen = state.method === 'thiessen';
    ctx.publish(ID, {
      open: true,
      note: t('Connects the points of a point cloud (GLAMOS, Rapid Mapping, import) to a surface without gaps between them. Result: an editable TIN (or the cells) as a layer, and a height raster.'),
      fields: [
        {
          id: 'cloud',
          type: 'select',
          pick: true,
          label: t('Point cloud'),
          value: state.cloudId,
          options: state.clouds.map((entry) => ({ value: entry.id, label: entry.label })),
          hint: state.loading ? t('Looking for point clouds in the map view …') : !state.clouds.length ? t('No point cloud in this view. Move the map to a special flight (Switzerland › swisstopo).') : '',
        },
        clipField(ctx.annotations, { owner: ID, value: state.areaId, label: t('Perimeter (map view or polygon)'), base: [{ value: 'view', label: t('Map view') }, { value: 'full', label: t('Whole point cloud') }] }),
        methodField(state),
        {
          id: 'classes',
          type: 'select',
          label: t('Classes'),
          title: t('Which points of the point cloud count. Terrain only: without trees and houses. All: the surface as seen from the air.'),
          value: state.points.classList.trim() ? OWN : state.classes,
          options: [...ownOption(state.points.classList), ...Object.entries(CLASS_FILTERS).map(([value, entry]) => ({ value, label: t(entry.label) }))],
        },
        {
          id: 'spacing',
          type: 'select',
          label: t('Point spacing (thinning)'),
          title: t('Keeps one measured point per square of this size. Advantage: even density and a faster calculation, the heights stay measured heights. The selection below then chooses among these points.'),
          value: state.ownSpacing.trim() ? OWN : state.spacing,
          options: [...ownOption(state.ownSpacing, 'm'), { value: 'auto', label: bbox ? t('Automatic ({res} m)', { res: number(autoSpacing(bbox, coarse())) }) : t('Automatic') }, ...SPACINGS.map((value) => ({ value: String(value), label: `${number(value)} m` }))],
          hint: t('One measured point per cell of this size; smaller = more detail, more triangles.'),
        },
        ...pointFields(state, true),
        ...(thiessen ? [] : additions.fields()),
        ...resultFields(state),
        // Erweitert (nur im Pop-up des Werkzeugs).
        advanced({ id: 'rule', type: 'select', label: t('Point kept per cell'), title: t('Which point of a square stays when thinning: the one next to the centre (even spacing), the highest (roofs, tree tops) or the lowest (closest to the ground).'), value: state.rule, options: Object.entries(RULES).map(([value, label]) => ({ value, label: t(label) })) }, 'centre'),
        advanced({ id: 'ownSpacing', type: 'text', lazy: true, label: t('Own point spacing (m; empty = as chosen above)'), value: state.ownSpacing, placeholder: '0.75' }, ''),
        ...rareFields(state, true),
        ...pointFilterFields(state.points, MAX_POINTS),
        transparencyField(state),
      ],
      busy: Boolean(job),
      progress: state.progress,
      message: state.message,
      rows: state.rows,
      actions: [
        { id: 'close', label: t('Close') },
        ...(job ? [{ id: 'cancel', label: t('Cancel') }] : []),
        { id: 'compute', label: t('Calculate'), primary: true, disabled: Boolean(job) || !cloud },
      ],
    });
  }

  async function refresh() {
    state.loading = true;
    present();
    const own = state;
    const clouds = await cloudSources(ctx);
    if (state !== own) return;
    takeClouds(state, clouds);
    state.loading = false;
    present();
    loadExtent();
  }

  function cancel() {
    job?.controller.abort();
    job?.link?.close();
    job = null;
  }

  function failureText(error, limit) {
    const { code } = error ?? {};
    const shared = tinFailure(error);
    if (shared) return shared;
    if (code === 'no-points') return t('Too few points of these classes in this area for a triangulation.');
    if (code === 'too-many-nodes') return t('More than {max} million points for the triangulation: choose a larger point spacing or a smaller area.', { max: number(MAX_NODES / 1e6) });
    if (code === 'too-many-points')
      return t('{points} million points in this area are too many (at most {max} million): zoom in, draw a smaller area or choose a larger cell size.', { points: number((error.points || 0) / 1e6, 1), max: number(limit / 1e6) });
    return error?.message || String(error);
  }

  async function compute() {
    const cloud = cloudOf();
    state.rows = null;
    // Fehlt die Ausdehnung, meldet es die Prüfung gleich danach.
    await wholeExtent().catch((error) => console.warn('[TIN] extent failed:', error));
    if (!state) return;
    const area = cloud && areaOf(cloud);
    if (!area) {
      state.message = { kind: 'warn', text: state.areaId === 'full' ? t('The extent of the point cloud could not be read.') : t('The map view could not be determined.') };
      present();
      return;
    }
    cancel();
    const own = { controller: new AbortController(), link: null };
    job = own;
    const { signal } = own.controller;
    const thiessen = state.method === 'thiessen';
    const most = pointLimit(state.points, MAX_POINTS);
    state.message = { kind: 'info', text: t('Reading the point cloud …') };
    state.progress = 0;
    present();
    try {
      const set = tinSettings(state);
      if (state.ownSpacing.trim() && !(numberOrNull(state.ownSpacing) > 0)) throw new Error(t('Thresholds: numbers greater than zero, or leave the field empty.'));
      const { bbox, ring } = area;
      const edits = thiessen ? [] : additions.edits(cloud.frame.crs.forward);
      const spacing = spacingOf(bbox);
      if (((bbox[2] - bbox[0]) * (bbox[3] - bbox[1])) / spacing ** 2 > MAX_TOOL_CELLS) throw Object.assign(new Error(), { code: 'too-many-nodes' });
      const res = set.rasterRes ?? spacing;
      // Nach aussen auf ganze Zellen; danach zählt die Zellmitte im Perimeter.
      const target = state.raster ? alignGrid(bbox, res) : null;
      if (target && (!target.width || !target.height || target.width * target.height > MAX_TOOL_CELLS)) throw new Error(t('The area is too large for this cell size: zoom in or choose a larger cell size.'));
      const grid = target && { ...target, res: target.res ?? res };
      // Über den Perimeter hinaus: das Netz am Rand braucht die Punkte dahinter.
      const pad = Math.min(200, set.maxEdge ?? spacing * EDGE_FACTOR);
      const wide = [bbox[0] - pad, bbox[1] - pad, bbox[2] + pad, bbox[3] + pad];
      const thinner = createThinner(wide, spacing, state.rule);
      const test = pointTest((CLASS_FILTERS[state.classes] ?? CLASS_FILTERS.all).test, state.points);
      const got = await read(cloud.href, wide, {
        spacing: spacing / 2,
        maxPoints: most,
        thin: true,
        signal,
        fetchImpl: ctx.fetchImpl,
        onPoints: (xs, ys, zs, classes, count) => thinner.add(xs, ys, zs, classes, count, test),
        onProgress: (done, total) => {
          state.progress = (0.5 * done) / Math.max(1, total);
          present();
        },
      });
      const { x, y, z, seen } = thinner.finish();
      state.message = { kind: 'info', text: thiessen ? t('Calculating the Thiessen cells …') : t('Calculating the triangles …') };
      present();
      const options = {
        ring,
        grid,
        bounds: wide,
        edits: edits.map(({ op }) => op),
        method: set.method,
        maxEdge: set.maxEdge,
        maxSlope: set.maxSlope,
        spike: set.spike,
        tolerance: set.autoTolerance ? 'auto' : set.tolerance,
        maxPoints: set.maxPoints,
        zFactor: set.zFactor,
        maxFaces: set.maxFaces,
        vip: set.vip && { ...set.vip, bbox: wide, spacing },
      };
      own.link = connectTinWorker(createWorker, {
        signal,
        onProgress: (value) => {
          state.progress = 0.5 + 0.5 * value;
          present();
        },
      });
      const { values, tin, faces, stats, fit, reports } = await own.link.run('build', { points: { x, y, z }, options }, { move: true });
      if (signal.aborted) return;
      if (!stats.faces) throw Object.assign(new Error(), { code: 'no-faces' });
      publishResult({ cloud, spacing, set, grid: grid && { ...grid, values, epsg: cloud.frame.epsg }, tin, faces, stats, fit, seen, got, built: additionsAbout(edits, reports) });
    } catch (error) {
      if (error?.name !== 'AbortError' && state) state.message = { kind: 'error', text: failureText(error, most) };
    } finally {
      own.link?.close();
      if (job === own) {
        job = null;
        if (state) {
          state.progress = null;
          present();
        }
      }
    }
  }

  function publishResult({ cloud, spacing, set, grid, tin, faces, stats, fit, seen, got, built }) {
    const title = state.name.trim() || `${set.method === 'thiessen' ? t('Thiessen') : 'TIN'} · ${cloud.name ?? cloud.label.split(' · ').slice(0, 2).reverse().join(' ')}`;
    const about = {
      group: newResultGroup(title),
      epsg: cloud.frame.epsg,
      source: `${t('Point cloud')} ${cloud.label}`,
      origin: cloud.about,
      opacity: 1 - state.transparency / 100,
      method: tinMethodText({ set, stats, fit, built, input: [t('one point per {res} m', { res: number(spacing) })] }),
    };
    state.message = publishTin(ctx, about, { state, set, title, tin, faces, grid, stats, built });
    state.rows = tinReport({
      set,
      stats,
      fit,
      built,
      first: [
        { label: t('Point cloud'), value: cloud.label },
        { label: t('Points read'), value: `${number(seen)} (${t('octree depth {d}', { d: got.depth })})` },
        { label: t('Points after thinning'), value: number(stats.points) },
        { label: t('Median point distance'), value: metres(stats.spacing) },
      ],
      last: [...(grid ? [{ label: t('Raster'), value: `${number(grid.width)} × ${number(grid.height)} · ${number(grid.res)} m` }] : []), { label: t('Reference system'), value: frameText(cloud.frame) }],
    });
    state.name = '';
  }

  return {
    id: ID,
    refresh: () => (state ? refresh() : undefined),
    open() {
      state ||= { ...DEFAULTS, clouds: [], cloudId: null, pickedCloud: null, points: defaultPointFilter(), vipSet: defaultVip(), progress: null, message: null, rows: null, loading: false };
      additions.open();
      present();
      void refresh();
    },
    close() {
      cancel();
      additions.close();
      state = null;
      present();
    },
    get isOpen() {
      return Boolean(state);
    },
    field(id, value) {
      if (!state) return;
      if (additions.set(id, value)) state.message = null;
      else if (setPointFilter(state.points, id, value)) state.message = null;
      else if (setTinField(state, id, value)) state.message = null;
      else if (id === 'cloud') {
        state.cloudId = value;
        state.pickedCloud = value;
        loadExtent();
      } else if (id === 'area') {
        takeClip(ctx.annotations, ID, value, (next) => state && (state.areaId = next), present);
        loadExtent();
      } else if (id === 'ownSpacing') state.ownSpacing = String(value).slice(0, 20);
      else if (['classes', 'spacing', 'rule'].includes(id) && value !== OWN) {
        // Auswahl und eigene Angabe schliessen sich aus: Wer aus der Liste wählt, verwirft die eigene.
        if (id === 'spacing') state.ownSpacing = '';
        if (id === 'classes') state.points.classList = '';
        state[id] = value;
      }
      present();
    },
    action(id) {
      if (id === 'compute') return compute();
      if (id === 'cancel') {
        cancel();
        state.progress = null;
        state.message = null;
        present();
      } else if (id === 'close') this.close();
      return undefined;
    },
    present,
  };
}
