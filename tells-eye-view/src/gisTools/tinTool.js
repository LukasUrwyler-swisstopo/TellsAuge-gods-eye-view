import { crsSync, transformBox } from '../data/crsRegistry.js';
import { formatNumber, msg, t } from '../i18n/index.js';
import { alignGrid } from '../export/exportDialog.js';
import { newResultGroup } from './analysisLayer.js';
import { connectTinWorker } from './tinSession.js';
import { additionsAbout, createTinAdditions } from './tinInputs.js';
import { addTinResult, defaultVip, setVipField, tinRows, vipFields, vipOptions, vipText } from './tinFields.js';
import { readCopcBox } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { ringBbox } from './zonal.js';
import { advanced, numberOrNull } from './environment.js';
import { defaultPointFilter, pointFilterFields, pointLimit, pointTest, setPointFilter } from './pointFilter.js';
import { clipField, takeClip } from './clipAreas.js';
import { MAX_TOOL_CELLS, areaText, drawnAreas, maskGrid } from './rasterSources.js';
import { CLASS_FILTERS, cloudSources, frameText, takeClouds } from './pointCloudTools.js';
import { EDGE_FACTOR, MAX_NODES, createThinner, facesToLines } from './tin.js';

/**
 * @file Ribbon ▸ DEM-PointCloud Tools ▸ TIN: aus den Punkten einer
 * Punktwolke (GLAMOS, Rapid Mapping, Import) ein Dreiecksnetz (Delaunay) oder
 * Thiessen-Polygone, im Kartenausschnitt oder in einem Perimeter. Ergebnis:
 * das TIN als bearbeitbarer Layer (analysisLayer.js) bzw. die Zellen, dazu ein
 * Höhenraster. Auf Wunsch nur mit den wichtigen Punkten (VIP, vip.js).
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
/** Thiessen-Zellen höchstens als Layer. */
const MAX_FACES = 200_000;

const RULES = Object.freeze({
  centre: msg('Point nearest to the cell centre'),
  min: msg('Lowest point (terrain)'),
  max: msg('Highest point (surface)'),
});
const number = (value, digits = 2) => formatNumber(value, { maximumFractionDigits: digits });
const text = (state, id) => numberOrNull(state[id]);

/** Automatischer Punktabstand: der feinste mit höchstens `AUTO_NODES` Zellen. */
export const autoSpacing = ([x0, y0, x1, y1], faces = true) => SPACINGS.find((s) => s >= 0.25 && ((x1 - x0) * (y1 - y0)) / (s * s) <= AUTO_NODES[faces ? 'faces' : 'raster']) ?? SPACINGS.at(-1);

const DEFAULTS = Object.freeze({
  method: 'delaunay',
  classes: 'no-noise',
  spacing: 'auto',
  maxEdge: '',
  areaId: 'view',
  faces: true,
  vip: false,
  name: '',
  rule: 'centre',
  ownSpacing: '',
  resolution: '',
  tolerance: '',
  maxSlope: '',
  spike: '',
  transparency: 0,
});
/** Freie Zahlenfelder (leer = Vorgabe). */
const NUMBERS = ['maxEdge', 'ownSpacing', 'resolution', 'tolerance', 'maxSlope', 'spike'];

export function createTinTool(ctx, { createWorker = () => new Worker(new URL('./tin.worker.js', import.meta.url), { type: 'module' }), read = readCopcBox } = {}) {
  let state = null;
  /** {controller, link} der laufenden Rechnung. */
  let job = null;
  const additions = createTinAdditions(ctx, ID, () => present());

  const cloudOf = () => state.clouds.find((entry) => entry.id === state.cloudId) ?? null;
  /** Perimeter im Bezugssystem der Datei: {ring, bbox}, oder null. */
  function areaOf(cloud) {
    const { frame } = cloud;
    const drawn = drawnAreas(ctx.annotations?.list?.() || [], undefined, frame.crs.forward).find((entry) => entry.id === state.areaId);
    if (drawn) return { ring: drawn.ring, bbox: ringBbox(drawn.ring) };
    const view = ctx.area();
    const bbox = frame.epsg === 2056 ? view?.lv95 : view && transformBox(view.wgs84, crsSync(4326), frame.crs);
    if (!bbox) return null;
    const [x0, y0, x1, y1] = bbox;
    return { ring: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], bbox };
  }
  /** Zellen als Layer verlangen einen gröberen Punktabstand; ein TIN nicht. */
  const cellLayer = () => state.faces && state.method === 'thiessen';
  const spacingOf = (bbox) => {
    const own = text(state, 'ownSpacing');
    if (own > 0) return Math.max(0.05, own);
    return state.spacing === 'auto' ? bbox && autoSpacing(bbox, cellLayer()) : Number(state.spacing);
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
    const plain = (id, label, hint, placeholder = '–') => advanced({ id, type: 'text', lazy: true, label, value: state[id], placeholder, hint }, '');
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
        clipField(ctx.annotations, { owner: ID, value: state.areaId, label: t('Perimeter (map view or polygon)'), base: [{ value: 'view', label: t('Map view') }] }),
        {
          id: 'method',
          type: 'segmented',
          label: t('Triangulation'),
          value: state.method,
          options: [
            { value: 'delaunay', label: t('Delaunay (TIN)'), title: t('Triangles; heights linear between the three points') },
            { value: 'thiessen', label: t('Thiessen'), title: t('Voronoi cells; every place has the height of its nearest point') },
          ],
          hint: thiessen ? t('Every place has the height of its nearest point: steps, no interpolation.') : t('Heights linear between three points: the usual terrain surface.'),
        },
        { id: 'classes', type: 'select', label: t('Classes'), value: state.classes, options: Object.entries(CLASS_FILTERS).map(([value, entry]) => ({ value, label: t(entry.label) })) },
        {
          id: 'spacing',
          type: 'select',
          label: t('Point spacing (thinning)'),
          value: state.spacing,
          options: [{ value: 'auto', label: bbox ? t('Automatic ({res} m)', { res: number(autoSpacing(bbox, cellLayer())) }) : t('Automatic') }, ...SPACINGS.map((value) => ({ value: String(value), label: `${number(value)} m` }))],
          hint: t('One measured point per cell of this size; smaller = more detail, more triangles.'),
        },
        ...(thiessen ? [] : [{ id: 'vip', type: 'check', label: t('Only important points (VIP)'), value: state.vip }]),
        ...(!thiessen && state.vip ? vipFields(state.vipSet) : []),
        {
          id: 'maxEdge',
          type: 'text',
          lazy: true,
          label: thiessen ? t('Largest distance to the point (m; empty = automatic)') : t('Longest triangle edge (m; empty = automatic)'),
          value: state.maxEdge,
          placeholder: t('automatic'),
          hint: t('Larger gaps in the point cloud stay empty. Automatic: {n} times the median point distance.', { n: number(thiessen ? EDGE_FACTOR / 2 : EDGE_FACTOR) }),
        },
        ...(thiessen ? [] : additions.fields()),
        { id: 'faces', type: 'check', heading: thiessen ? '' : t('Result'), label: thiessen ? t('Cells as a layer') : t('TIN as a layer (editable, with symbology)'), value: state.faces },
        { id: 'name', type: 'text', label: t('Output name (temporary layer)'), value: state.name, placeholder: 'TIN' },
        // Erweitert (nur im Pop-up des Werkzeugs).
        advanced({ id: 'rule', type: 'select', label: t('Point kept per cell'), value: state.rule, options: Object.entries(RULES).map(([value, label]) => ({ value, label: t(label) })) }, 'centre'),
        plain('ownSpacing', t('Own point spacing (m; empty = as chosen above)'), '', '0.75'),
        plain('resolution', t('Cell size of the raster (m; empty = point spacing)')),
        plain('spike', t('Remove outliers: difference to the neighbours over (m; empty = none)'), t('Compared with the median height of the neighbouring points.')),
        ...(thiessen
          ? []
          : [
              plain('maxSlope', t('Steepest triangle (°; empty = none)'), t('Steeper triangles are left out, e.g. house walls.')),
              plain('tolerance', t('Height tolerance (m; empty = keep all points)'), t('Leaves out points as long as the surface stays within this height: large triangles in flat terrain, small ones at edges.')),
            ]),
        ...pointFilterFields(state.points, MAX_POINTS),
        advanced({ id: 'transparency', type: 'number', label: t('Transparency of the result (%)'), value: state.transparency, min: 0, max: 95, step: 5 }, 0),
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
  }

  function cancel() {
    job?.controller.abort();
    job?.link?.close();
    job = null;
  }

  /** Eingaben prüfen; wirft mit Text. */
  function limits() {
    const out = {};
    for (const id of NUMBERS) {
      const value = text(state, id);
      if (state[id].trim() && !(value > 0)) throw new Error(t('Thresholds: numbers greater than zero, or leave the field empty.'));
      out[id] = value > 0 ? value : null;
    }
    if (out.maxSlope >= 90) throw new Error(t('The steepest triangle must be below 90°.'));
    return out;
  }

  function failureText(error, limit) {
    const { code } = error ?? {};
    if (code === 'no-points') return t('Too few points of these classes in this area for a triangulation.');
    if (code === 'too-many-nodes') return t('More than {max} million points for the triangulation: choose a larger point spacing or a smaller area.', { max: number(MAX_NODES / 1e6) });
    if (code === 'too-large') return t('The area is too large (at most 33 km wide): choose a smaller area.');
    if (code === 'too-many-points')
      return t('{points} million points in this area are too many (at most {max} million): zoom in, draw a smaller area or choose a larger cell size.', { points: number((error.points || 0) / 1e6, 1), max: number(limit / 1e6) });
    return error?.message || String(error);
  }

  async function compute() {
    const cloud = cloudOf();
    const area = cloud && areaOf(cloud);
    state.rows = null;
    if (!area) {
      state.message = { kind: 'warn', text: t('The map view could not be determined.') };
      present();
      return;
    }
    cancel();
    const own = { controller: new AbortController(), link: null };
    job = own;
    const { signal } = own.controller;
    const { method } = state;
    const thiessen = method === 'thiessen';
    const most = pointLimit(state.points, MAX_POINTS);
    state.message = { kind: 'info', text: t('Reading the point cloud …') };
    state.progress = 0;
    present();
    try {
      const set = limits();
      const vip = !thiessen && state.vip ? vipOptions(state.vipSet) : null;
      const { bbox, ring } = area;
      const edits = thiessen ? [] : additions.edits(cloud.frame.crs.forward);
      const spacing = spacingOf(bbox);
      if (((bbox[2] - bbox[0]) * (bbox[3] - bbox[1])) / spacing ** 2 > MAX_TOOL_CELLS) throw Object.assign(new Error(), { code: 'too-many-nodes' });
      let res = set.resolution ?? spacing;
      // Nach aussen auf ganze Zellen; danach zählt die Zellmitte im Perimeter.
      const grid = alignGrid(bbox, res);
      if (!grid.width || !grid.height || grid.width * grid.height > MAX_TOOL_CELLS) throw new Error(t('The area is too large for this cell size: zoom in or choose a larger cell size.'));
      res = grid.res ?? res;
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
      const options = { method, ring, grid, maxEdge: set.maxEdge, spike: set.spike, maxSlope: thiessen ? null : set.maxSlope, tolerance: thiessen ? null : set.tolerance, maxFaces: state.faces ? MAX_FACES : 0, vip: vip && { ...vip, bbox: wide, spacing }, edits: edits.map(({ op }) => op), bounds: wide };
      own.link = connectTinWorker(createWorker, {
        signal,
        onProgress: (value) => {
          state.progress = 0.5 + 0.5 * value;
          present();
        },
      });
      const { values, tin, faces, stats, reports } = await own.link.run('build', { points: { x, y, z }, options }, { move: true });
      if (signal.aborted) return;
      if (!stats.faces) throw new Error(t('No triangles left with these thresholds: allow longer edges.'));
      const raster = { ...grid, values, epsg: cloud.frame.epsg };
      // Zuschnitt: nur Zellen im Perimeter.
      maskGrid(raster, { maskRing: ring });
      publishResult({ cloud, method, spacing, set, vip, res, grid: raster, tin, faces, stats, seen, got, built: additionsAbout(edits, reports) });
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

  function publishResult({ cloud, method, spacing, set, vip, res, grid, tin, faces, stats, seen, got, built }) {
    const thiessen = method === 'thiessen';
    const kind = thiessen ? t('Thiessen') : 'TIN';
    const title = state.name.trim() || `${kind} · ${cloud.name ?? cloud.label.split(' · ').slice(0, 2).reverse().join(' ')}`;
    const faceWord = t('cells');
    const metres = (value, digits = 2) => `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} m`;
    const about = {
      group: newResultGroup(title),
      epsg: cloud.frame.epsg,
      source: `${t('Point cloud')} ${cloud.label}`,
      origin: cloud.about,
      opacity: 1 - state.transparency / 100,
      method: [
        thiessen ? t('Thiessen polygons (Voronoi): height of the nearest point') : t('Delaunay triangulation, linear in the triangle'),
        t('one point per {res} m', { res: number(spacing) }),
        thiessen ? t('largest distance to the point {res} m', { res: number(stats.limit) }) : t('longest edge {res} m', { res: number(stats.limit) }),
        set.spike ? t('outliers over {res} m removed', { res: number(set.spike) }) : '',
        vip ? vipText(vip, stats.threshold) : '',
        !thiessen && set.maxSlope ? t('triangles steeper than {deg}° left out', { deg: number(set.maxSlope) }) : '',
        !thiessen && set.tolerance ? t('height tolerance {res} m', { res: number(set.tolerance) }) : '',
        built.method,
      ].filter(Boolean).join(' · '),
    };
    if (!thiessen) addTinResult(ctx, about, { title, tin: state.faces ? tin : null, grid, stats });
    else ctx.addAnalysisResult({ ...about, kind: 'grid', name: title, grid, ramp: 'terrain', unit: 'm', info: `${kind} · ${number(res)} m · ${metres(stats.min, 1)} – ${metres(stats.max, 1)}` });
    if (faces)
      ctx.addAnalysisResult({ ...about, kind: 'lines', mesh: true, name: `${title} · ${faceWord}`, lines: facesToLines(faces), color: '#ffd166', info: `${number(stats.faces)} ${faceWord}` });
    const tooMany = thiessen && state.faces && !faces;
    state.rows = [
      { label: t('Point cloud'), value: cloud.label },
      { label: t('Points used'), value: `${number(stats.nodes)} ${t('of')} ${number(seen)} (${t('octree depth {d}', { d: got.depth })})` },
      { label: t('Median point distance'), value: metres(stats.spacing) },
      ...(vip ? [{ label: t('VIP threshold'), value: `${metres(stats.threshold, 3)}${vip.threshold ? '' : ` (${t('automatic')})`}` }] : []),
      ...(thiessen ? [{ label: t('Cells'), value: number(stats.faces) }] : tinRows(stats).slice(1, 2)),
      { label: thiessen ? t('Largest distance to the point') : t('Longest edge'), value: `${metres(stats.limit)}${set.maxEdge ? '' : ` (${t('automatic')})`}` },
      ...(thiessen ? [] : [{ label: t('Left out'), value: [`${number(stats.long)} ${t('too long')}`, ...(set.maxSlope ? [`${number(stats.steep)} ${t('too steep')}`] : [])].join(' · ') }]),
      ...(set.spike ? [{ label: t('Outliers removed'), value: number(stats.removed) }] : []),
      ...built.rows,
      { label: t('Area (plan view)'), value: areaText(stats.area) },
      ...(thiessen ? [] : [{ label: t('Surface (3D)'), value: areaText(stats.surface) }]),
      { label: t('Height range'), value: `${metres(stats.min)} – ${metres(stats.max)}` },
      { label: t('Raster'), value: `${number(grid.width)} × ${number(grid.height)} · ${number(res)} m` },
      { label: t('Reference system'), value: frameText(cloud.frame) },
    ];
    state.message = tooMany
      ? { kind: 'warn', text: t('"Analysis-{name}" is listed under Temporary layers. {n} {faces} are too many for a layer (at most {max}): choose a larger point spacing, a height tolerance or a smaller perimeter.', { name: title, n: number(stats.faces), faces: faceWord, max: number(MAX_FACES) }) }
      : { kind: built.warnings.length ? 'warn' : 'ok', text: t('"Analysis-{name}" is listed under Temporary layers; the export symbol next to it saves it.', { name: title }) + (built.warnings.length ? ` ${built.warnings.join(' ')}` : '') };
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
      else if (setVipField(state.vipSet, id, value)) state.message = null;
      else if (id === 'cloud') {
        state.cloudId = value;
        state.pickedCloud = value;
      } else if (id === 'area') takeClip(ctx.annotations, ID, value, (next) => state && (state.areaId = next), present);
      else if (NUMBERS.includes(id)) state[id] = String(value).slice(0, 20);
      else if (id === 'faces' || id === 'vip') state[id] = Boolean(value);
      else if (id === 'transparency') state.transparency = Math.max(0, Math.min(95, Number(value) || 0));
      else if (id === 'name') state.name = String(value).slice(0, 120);
      else if (['method', 'classes', 'spacing', 'rule'].includes(id)) state[id] = value;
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
