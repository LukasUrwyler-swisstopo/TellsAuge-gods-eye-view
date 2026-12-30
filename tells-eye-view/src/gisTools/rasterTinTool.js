import { crsSync, transformBox, workCrsFor } from '../data/crsRegistry.js';
import { formatNumber, t } from '../i18n/index.js';
import { alignGrid } from '../export/exportDialog.js';
import { cogExtent } from '../geoprocessing/dsmDiff.js';
import { newResultGroup } from './analysisLayer.js';
import { clipField, takeClip } from './clipAreas.js';
import { defaultEnvironment, environmentArea, environmentFields, environmentText, setEnvironment } from './environment.js';
import { BLOCK_CELLS, MAX_TOOL_CELLS, loadSourceGrid, nativeResOf, refreshToolSources, resolutionChoices, sourceAbout, sourceAnchor } from './rasterSources.js';
import { createRunner, crsText } from './rasterTools.js';
import { MAX_NODES } from './tin.js';
import { FULL_CELLS } from './tinRaster.js';
import { connectTinWorker } from './tinSession.js';
import { additionsAbout, createTinAdditions } from './tinInputs.js';
import { TIN_DEFAULTS, defaultVip, methodField, pointFields, publishTin, rareFields, resultFields, setTinField, tinFailure, tinMethodText, tinReport, tinSettings, transparencyField } from './tinFields.js';

/**
 * @file Ribbon ▸ DEM-Raster Tools ▸ TIN: ein TIN aus einem Höhenraster (DSM/DTM), wie
 * "Raster To TIN" in ArcGIS Pro, oder Thiessen-Polygone. Knoten sind alle Zellen oder eine
 * Auswahl: VIP-Verfahren (lokale Regression mit Schwellenwert, vip.js) oder Z-Toleranz
 * (tinRaster.js). Diese Einstellungen teilt es mit dem TIN aus einer Punktwolke
 * (tinFields.js, tinTool.js). Gelesen wird blockweise in voller Auflösung, gerechnet im Worker.
 * Linien, Polygone und Punkte lassen sich gleich einbauen (tinInputs.js).
 * @module gisTools/rasterTinTool
 */

const ID = 'raster-tin';
const DEFAULTS = Object.freeze({ ...TIN_DEFAULTS, areaId: 'view', resolution: 'auto' });
const number = (value, digits = 2) => formatNumber(value, { maximumFractionDigits: digits });
const whole = (value) => formatNumber(value, { maximumFractionDigits: 0 });

/** Das ganze Eingangsraster als Gebiet, in seinem System, wenn es eines in Metern ist. */
async function fullArea(ctx, source) {
  if (source.kind === 'grid') {
    const { originX, originY, width, height, res, epsg = 2056 } = source.grid;
    return { work: crsSync(epsg), bbox: [originX, originY - height * res, originX + width * res, originY], ring: null };
  }
  if (source.kind === 'asset') return { work: crsSync(2056), bbox: cogExtent(await ctx.getCog(source.asset.href)), ring: null };
  const { cog, crs, bbox } = source.source;
  if (!crs.geographic && crs.epsg !== 3857) return { work: crs, bbox: cogExtent(cog), ring: null };
  const work = workCrsFor(bbox);
  return { work, bbox: transformBox(bbox, crsSync(4326), work), ring: null };
}

export function createRasterTinTool(ctx, { createWorker = () => new Worker(new URL('./tin.worker.js', import.meta.url), { type: 'module' }), blockCells = BLOCK_CELLS } = {}) {
  let state = null;
  const runner = createRunner(() => present());
  const additions = createTinAdditions(ctx, ID, () => present());
  const sourceOf = () => state.sources.find((entry) => entry.id === state.sourceId) ?? null;

  function present() {
    if (!state) {
      ctx.annotations?.release?.(ID);
      ctx.publish(ID, { open: false, icon: 'change_history', startLabel: t('New TIN') });
      return;
    }
    const source = sourceOf();
    ctx.publish(ID, {
      open: true,
      note: t('Connects the cells of a DSM or DTM raster, or only the important ones, to a surface: dense at edges and ridges, large triangles in even terrain. Result: an editable TIN (or the cells) as a layer, and a height raster.'),
      fields: [
        {
          id: 'source',
          type: 'select',
          pick: true,
          label: t('Height raster'),
          value: state.sourceId,
          options: state.sources.map((entry) => ({ value: entry.id, label: entry.label })),
          hint: state.loading ? t('Looking for rasters in the map view …') : !state.sources.length ? t('No height raster here: import one (Add Data, STAC search) or move the map to a special flight.') : '',
        },
        clipField(ctx.annotations, { owner: ID, value: state.areaId, base: [{ value: 'view', label: t('Map view') }, { value: 'full', label: t('Whole input raster') }] }),
        methodField(state),
        ...(source && state.nativeRes
          ? [
              {
                id: 'resolution',
                type: 'select',
                label: t('Cell size'),
                value: state.resolution,
                options: [{ value: 'auto', label: t('Input ({res})', { res: `${number(state.nativeRes, 3)} m` }) }, ...resolutionChoices(state.nativeRes).slice(1).map((res) => ({ value: String(res), label: `${number(res, 3)} m` }))],
              },
            ]
          : []),
        ...pointFields(state, false),
        ...(state.method === 'thiessen' ? [] : additions.fields()),
        ...resultFields(state),
        // Erweitert (nur im Pop-up des Werkzeugs).
        ...rareFields(state, false),
        transparencyField(state),
        ...environmentFields(state.env, { use: ['extent', 'epsg', 'resampling', 'snap', 'validMin', 'validMax'], sources: state.sources }),
      ],
      busy: runner.busy,
      progress: state.progress,
      message: state.message,
      rows: state.rows,
      actions: [
        { id: 'close', label: t('Close') },
        ...(runner.busy ? [{ id: 'cancel', label: t('Cancel') }] : []),
        { id: 'compute', label: t('Calculate'), primary: true, disabled: runner.busy || !source },
      ],
    });
  }

  async function refresh() {
    if (await refreshToolSources(ctx, () => state, present)) void updateNative();
  }
  async function updateNative() {
    const own = state;
    const source = sourceOf();
    let res = null;
    try {
      res = source && (await nativeResOf(ctx, source));
    } catch {
      res = null;
    }
    if (state !== own) return;
    state.nativeRes = res;
    present();
  }

  function failureText(error) {
    const shared = tinFailure(error);
    if (shared) return shared;
    if (error?.code === 'too-many-cells') return t('More than {max} million cells: choose VIP or a Z tolerance, a larger cell size or a smaller area.', { max: number(MAX_NODES / 1e6) });
    if (error?.code === 'tolerance-too-large') return t('The Z tolerance needs the whole raster in memory (at most {max} million cells): use VIP without a Z tolerance, a larger cell size or a smaller area.', { max: number(FULL_CELLS / 1e6) });
    if (error?.code === 'no-data') return t('The raster has no data in this area.');
    if (error?.code === 'no-points') return t('Too few important points for a triangulation: choose a smaller threshold.');
    return error?.message || String(error);
  }

  async function compute() {
    const source = sourceOf();
    if (!source) return;
    state.message = { kind: 'info', text: t('Reading the height raster …') };
    state.rows = null;
    state.progress = 0;
    const own = state;
    const progress = (value) => {
      if (state !== own) return;
      state.progress = value;
      present();
    };
    let link = null;
    await runner.run(async (signal) => {
      try {
        const set = tinSettings(state);
        const area = await environmentArea(ctx, state.areaId, state.env, { sources: state.sources, full: state.areaId === 'full' ? await fullArea(ctx, source) : null });
        if (!area?.bbox) throw new Error(t('The map view could not be determined.'));
        const native = await nativeResOf(ctx, source);
        const res = state.resolution === 'auto' ? native : Math.max(native, Number(state.resolution));
        const anchor = area.anchor ?? (await sourceAnchor(ctx, source, area.work, res));
        const ring = area.maskRing;
        const thiessen = set.method === 'thiessen';
        const edits = thiessen ? [] : additions.edits((lon, lat) => area.work.forward(lon, lat));
        // Mit Perimeter etwas darüber hinaus lesen: das TIN endet dann genau an ihm.
        const radius = (set.vip ? (set.vip.window - 1) / 2 : 0) + (set.spike ? 1 : 0);
        const pad = ring ? (radius + 2) * res : 0;
        const [x0, y0, x1, y1] = area.bbox;
        const grid = alignGrid([x0 - pad, y0 - pad, x1 + pad, y1 + pad], res, anchor);
        if (!grid.width || !grid.height) throw Object.assign(new Error(), { code: 'no-data' });
        const frame = { originX: grid.originX, originY: grid.originY, width: grid.width, height: grid.height, res };
        const outRes = set.rasterRes ?? res;
        const target = state.raster ? alignGrid(area.bbox, outRes, outRes === res ? anchor : (area.anchor ?? (await sourceAnchor(ctx, source, area.work, outRes)))) : null;
        const tooBig = Boolean(target) && target.width * target.height > MAX_TOOL_CELLS;
        if (tooBig && !state.layer) throw new Error(t('The area is too large for this cell size: zoom in or choose a larger cell size.'));
        link = connectTinWorker(createWorker, { signal, onProgress: (value) => progress(0.5 + 0.5 * value) });
        await link.run('raster:start', { whole: frame, select: set.select, maxPoints: set.maxPoints, tolerance: set.tolerance, spike: set.spike, ...set.vip });
        const [cols, rows] = [Math.ceil(grid.width / blockCells), Math.ceil(grid.height / blockCells)];
        // Zuschnitt erst am TIN; der gültige Wertebereich gilt schon beim Lesen.
        const open = { ...area, maskRing: null };
        for (let i = 0; i < cols * rows; i += 1) {
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const [bx, by] = [(i % cols) * blockCells, Math.floor(i / cols) * blockCells];
          const [c0, r0] = [Math.max(0, bx - radius), Math.max(0, by - radius)];
          const [bw, bh] = [Math.min(blockCells, grid.width - bx), Math.min(blockCells, grid.height - by)];
          const [c1, r1] = [Math.min(grid.width, bx + bw + radius), Math.min(grid.height, by + bh + radius)];
          const block = { originX: grid.originX + c0 * res, originY: grid.originY - r0 * res, width: c1 - c0, height: r1 - r0, res };
          try {
            const { values } = await loadSourceGrid(ctx, source, open, { grid: block, signal });
            // Eine Kopie: das Raster eines Ergebnisses darf nicht in den Worker wandern.
            await link.run('raster:block', { grid: { ...block, values: Float32Array.from(values) }, core: [bx - c0, by - r0, bx - c0 + bw, by - r0 + bh] }, { move: true });
          } catch (error) {
            if (error?.code !== 'no-data') throw error;
          }
          progress((0.5 * (i + 1)) / (cols * rows));
        }
        state.message = { kind: 'info', text: thiessen ? t('Calculating the Thiessen cells …') : t('Calculating the triangles …') };
        present();
        const raster = target && !tooBig ? { originX: target.originX, originY: target.originY, width: target.width, height: target.height, res: outRes } : null;
        const { values, tin, faces, stats, facts, fit, reports } = await link.run('raster:finish', { method: set.method, ring, grid: raster, zFactor: set.zFactor, maxEdge: set.maxEdge, maxSlope: set.maxSlope, maxFaces: set.maxFaces, edits: edits.map(({ op }) => op), res, bounds: [grid.originX + res / 2, grid.originY - (grid.height - 0.5) * res, grid.originX + (grid.width - 0.5) * res, grid.originY - res / 2] });
        if (signal.aborted || state !== own) return;
        if (!stats.faces) throw Object.assign(new Error(), { code: 'no-faces' });
        publishResult({ source, area, set, res, grid: raster && { ...raster, values, epsg: area.work.epsg }, tin, faces, stats: { ...stats, ...facts }, fit, tooBig, built: additionsAbout(edits, reports) });
      } catch (error) {
        if (state === own) state.message = error?.name === 'AbortError' ? null : { kind: 'error', text: failureText(error) };
      } finally {
        link?.close();
        if (state === own) state.progress = null;
      }
    });
  }

  function publishResult({ source, area, set, res, grid, tin, faces, stats, fit, tooBig, built }) {
    const title = state.name.trim() || `${set.method === 'thiessen' ? t('Thiessen') : 'TIN'} · ${source.name ?? source.label}`;
    const environment = environmentText(state.env);
    const about = {
      group: newResultGroup(title),
      epsg: area.work.epsg,
      source: source.label,
      dataDate: source.dataDate,
      origin: sourceAbout(source),
      opacity: 1 - state.transparency / 100,
      method: tinMethodText({ set, stats, fit, built, input: [`${t('Cell size')} ${number(res, 3)} m`, environment] }),
    };
    const warnings = tooBig ? [t('No height raster: more than {max} million cells.', { max: number(MAX_TOOL_CELLS / 1e6) })] : [];
    state.message = publishTin(ctx, about, { state, set, title, tin, faces, grid, stats, built, warnings });
    state.rows = tinReport({
      set,
      stats,
      fit,
      built,
      first: [
        { label: t('Height raster'), value: source.label },
        { label: t('Cells read'), value: `${whole(stats.cells)} · ${number(res, 3)} m` },
      ],
      last: [
        ...(fit ? [] : [{ label: t('Deviation from the input (RMSE)'), value: t('not calculated: raster over {max} million cells', { max: number(FULL_CELLS / 1e6) }) }]),
        ...(grid ? [{ label: t('Raster'), value: `${whole(grid.width)} × ${whole(grid.height)} · ${number(grid.res, 3)} m` }] : []),
        ...(environment ? [{ label: t('Environment'), value: environment }] : []),
        { label: t('Reference system'), value: crsText(area.work.epsg) },
      ],
    });
    state.name = '';
  }

  return {
    id: ID,
    refresh: () => (state ? refresh() : undefined),
    open() {
      state ||= { ...DEFAULTS, sources: [], sourceId: null, picked: {}, nativeRes: null, vipSet: defaultVip(), env: defaultEnvironment(), progress: null, message: null, rows: null, loading: false };
      additions.open();
      present();
      void refresh();
    },
    close() {
      runner.cancel();
      additions.close();
      state = null;
      present();
    },
    get isOpen() {
      return Boolean(state);
    },
    field(id, value) {
      if (!state) return;
      if (additions.set(id, value) || setTinField(state, id, value) || setEnvironment(state.env, id, value)) state.message = null;
      else if (id === 'source') {
        state.sourceId = value;
        state.picked.source = value;
        state.resolution = 'auto';
        void updateNative();
      } else if (id === 'area') takeClip(ctx.annotations, ID, value, (next) => state && (state.areaId = next), present);
      else if (id === 'resolution') state.resolution = value;
      present();
    },
    action(id) {
      if (id === 'compute') return compute();
      if (id === 'cancel') {
        runner.cancel();
        state.progress = null;
        state.message = null;
        present();
      } else if (id === 'close') this.close();
      return undefined;
    },
    present,
  };
}
