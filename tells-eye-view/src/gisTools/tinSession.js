import { applyEdit, rasterizeTin, tinBox, tinStats } from './tinEdit.js';
import { createRasterSource } from './tinRaster.js';
import { buildTin } from './tin.js';
import { buildBrep } from './brepModel.js';
import { edgesOfTin } from './wireModel.js';

/**
 * @file Die Aufträge der TIN-Werkzeuge, im Worker (tin.worker.js) ausgeführt:
 * - `build`: TIN bzw. Thiessen-Zellen aus Punkten;
 * - `raster:start`, `raster:block`, `raster:finish`: TIN aus einem Höhenraster;
 *   Beide verbessern das TIN auf Wunsch mit Punkten, Linien und Polygonen (`edits`);
 * - `edit`: ein TIN mit einer oder mehreren Eingaben (`edits`) bearbeiten, auf Wunsch mit neu gerechnetem Höhenraster;
 * - `raster`: das Höhenraster eines TIN;
 * - `wire`, `brep`: 3D-Kantenmodell bzw. 3D-BRep (ebene Flächen) aus Punkten.
 * @module gisTools/tinSession
 */

/** Antworten ohne Kopie übergeben: alle Puffer eines Ergebnisses. */
export function buffersOf(value, found = new Set()) {
  if (ArrayBuffer.isView(value)) found.add(value.buffer);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) buffersOf(item, found);
  return [...found];
}

/**
 * Das Gitter `grid`, wenn nötig um ganze Zellen erweitert, bis es das TIN fasst, mit
 * seinen Höhen; null ohne Dreiecke oder über `MAX_CELLS` Zellen.
 */
const MAX_CELLS = 64_000_000;
function rasterFor(tin, { originX, originY, width, height, res }) {
  const box = tinBox(tin);
  if (!box) return null;
  const cells = (metres) => Math.max(0, Math.ceil(metres / res - 1e-6));
  const [west, north] = [cells(originX - box[0]), cells(box[3] - originY)];
  const next = { originX: originX - west * res, originY: originY + north * res, width: west + width + cells(box[2] - originX - width * res), height: north + height + cells(originY - height * res - box[1]), res };
  return next.width * next.height > MAX_CELLS ? null : { ...next, values: rasterizeTin(tin, next) };
}

/**
 * Ein neues TIN mit Punkten, Linien und Polygonen verbessern, bevor es am Perimeter
 * zugeschnitten wird. Wasserflächen füllen auch Lücken (Laser wird von Wasser oft nicht
 * zurückgeworfen), höchstens bis `bounds`; Uferlücken schliessen Dreiecke bis `heal` (m).
 */
function build(points, { edits = [], bounds, ...options }, { gap = null, before = () => {} } = {}) {
  const reports = [];
  const refine = (tin, { limit }) => {
    before(tin);
    return edits.reduce((data, op) => {
      const next = applyEdit(data, op.kind === 'replace' ? { ...op, extend: true, bounds, heal: gap ?? limit } : op);
      reports.push(next.report);
      return next.data;
    }, tin);
  };
  return { ...buildTin(points, { ...options, refine: edits.length ? refine : null }), reports };
}

export function createTinSession() {
  let source = null;
  const tasks = {
    build: ({ points, options }, onProgress) => build(points, { ...options, onProgress }),
    'raster:start'(options) {
      source = createRasterSource(options);
      return {};
    },
    'raster:block'({ grid, core }) {
      source.add(grid, core);
      return {};
    },
    'raster:finish'({ method = 'delaunay', ring, grid = null, zFactor = 1, maxEdge = null, maxSlope = null, maxFaces = 0, edits = [], bounds = null, res = 1 }, onProgress) {
      const { points, cover, facts } = source.finish((value) => onProgress(0.5 * value));
      let fit = null;
      // Die Abweichung vom Raster gilt dem TIN ohne die gewollten Änderungen.
      const before = (tin) => (fit = source.compare({ tin }, zFactor));
      const thiessen = method === 'thiessen';
      const { checked, ...result } = build(points, { method, ring, grid, cover, maxEdge, maxSlope, maxFaces, zFactor, check: thiessen ? source.check : null, edits, bounds, onProgress: (value) => onProgress(0.5 + 0.45 * value) }, { gap: 4 * res, before });
      if (thiessen) fit = source.compare({ values: checked }, zFactor);
      else if (!edits.length) before(result.tin);
      source = null;
      return { ...result, facts, fit };
    },
    edit({ tin, edits, grid = null }) {
      const reports = [];
      const data = edits.reduce((from, op) => {
        const next = applyEdit(from, op);
        reports.push(next.report);
        return next.data;
      }, tin);
      return { tin: data, reports, stats: tinStats(data), grid: grid && rasterFor(data, grid) };
    },
    raster: ({ tin, grid }) => rasterFor(tin, grid),
    wire({ points, options }, onProgress) {
      const { tin, stats } = build(points, { ...options, onProgress });
      return { model: edgesOfTin(tin), stats };
    },
    brep({ points, options, brep }, onProgress) {
      const { tin } = build(points, { ...options, onProgress: (value) => onProgress(0.3 * value) });
      return buildBrep(tin, { ...brep, strict: Boolean(options.ring), onProgress: (value) => onProgress(0.3 + 0.7 * value) });
    },
  };
  return { run: (task, payload, onProgress = () => {}) => tasks[task](payload, onProgress) };
}

/**
 * Ein Worker mit Antworten als Promise; abbrechen heisst beenden.
 * @param {() => Worker} createWorker
 */
export function connectTinWorker(createWorker, { signal, onProgress = () => {} } = {}) {
  const worker = createWorker();
  let waiting = null;
  const settle = (key, value) => {
    const own = waiting;
    waiting = null;
    own?.[key](value);
  };
  worker.onerror = (event) => settle('reject', new Error(event.message || 'worker'));
  worker.onmessage = ({ data }) => {
    if (data.type === 'progress') onProgress(data.value);
    else if (data.type === 'done') settle('resolve', data.result);
    else settle('reject', Object.assign(new Error(data.message), { code: data.code }));
  };
  signal?.addEventListener('abort', () => settle('reject', new DOMException('Aborted', 'AbortError')), { once: true });
  return {
    /** Ein Auftrag nach dem andern; `move`: Puffer abgeben statt kopieren. */
    run: (task, payload, { move = false } = {}) =>
      new Promise((resolve, reject) => {
        waiting = { resolve, reject };
        if (signal?.aborted) settle('reject', new DOMException('Aborted', 'AbortError'));
        else worker.postMessage({ task, payload }, move ? buffersOf(payload) : []);
      }),
    close: () => worker.terminate(),
  };
}
