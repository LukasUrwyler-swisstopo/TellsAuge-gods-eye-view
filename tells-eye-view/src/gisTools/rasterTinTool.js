import { crsSync, transformBox, workCrsFor } from '../data/crsRegistry.js';
import { formatNumber, t } from '../i18n/index.js';
import { alignGrid } from '../export/exportDialog.js';
import { cogExtent } from '../geoprocessing/dsmDiff.js';
import { newResultGroup } from './analysisLayer.js';
import { clipField, takeClip } from './clipAreas.js';
import { advanced, defaultEnvironment, environmentArea, environmentFields, environmentText, numberOrNull, setEnvironment } from './environment.js';
import { BLOCK_CELLS, MAX_TOOL_CELLS, loadSourceGrid, nativeResOf, refreshToolSources, resolutionChoices, sourceAbout, sourceAnchor } from './rasterSources.js';
import { createRunner, crsText } from './rasterTools.js';
import { MAX_NODES } from './tin.js';
import { FULL_CELLS } from './tinRaster.js';
import { connectTinWorker } from './tinSession.js';
import { additionsAbout, createTinAdditions } from './tinInputs.js';
import { addTinResult, defaultVip, metres, setVipField, tinRows, vipFields, vipOptions, vipText } from './tinFields.js';

/**
 * @file Ribbon ▸ DEM-Raster Tools ▸ TIN: ein TIN aus einem Höhenraster (DSM/DTM), wie
 * "Raster To TIN" in ArcGIS Pro. Die Knoten wählt das VIP-Verfahren (lokale
 * Regression mit Schwellenwert, vip.js) oder die Z-Toleranz (tinRaster.js). Gelesen
 * wird blockweise in voller Auflösung, gerechnet im Worker.
 * Linien, Polygone und Punkte lassen sich gleich einbauen (tinInputs.js).
 * @module gisTools/rasterTinTool
 */

const ID = 'raster-tin';
const DEFAULTS = Object.freeze({ areaId: 'view', select: 'vip', tolerance: '', maxPoints: '1500000', zFactor: '1', resolution: 'auto', raster: true, name: '', maxEdge: '', maxSlope: '', transparency: 0 });
const TEXTS = ['tolerance', 'maxPoints', 'zFactor', 'maxEdge', 'maxSlope'];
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
    const vip = state.select === 'vip';
    const plain = (id, label, hint = '', placeholder = '–') => ({ id, type: 'text', lazy: true, label, value: state[id], placeholder, hint });
    const tolerance = plain('tolerance', vip ? t('Z tolerance (m; empty = none)') : t('Z tolerance (m; empty = automatic)'), vip ? t('Also adds points until the TIN is nowhere further than this from the raster.') : t('Adds points until the TIN is nowhere further than this from the raster. Automatic: 1 % of the height range.'), vip ? '–' : t('automatic'));
    ctx.publish(ID, {
      open: true,
      note: t('Selects important points of a DSM or DTM raster and connects them to a TIN (Delaunay): dense at edges and ridges, large triangles in even terrain. Result: an editable TIN and a height raster.'),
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
        {
          id: 'select',
          type: 'segmented',
          label: t('Selection of the points'),
          value: state.select,
          options: [
            { value: 'vip', label: 'VIP', title: t('Very Important Points: local regression and threshold') },
            { value: 'tolerance', label: t('Z tolerance'), title: t('As "Raster To TIN" in ArcGIS Pro') },
          ],
          hint: vip ? t('Very Important Points: a cell becomes a point of the TIN when its height differs enough from the height estimated by local regression from its neighbours.') : '',
        },
        ...(vip ? vipFields(state.vipSet) : []),
        tolerance,
        plain('maxPoints', t('Maximum number of points'), t('If there are more, the ones with the largest deviation stay (at most {max} million).', { max: number(MAX_NODES / 1e6) }), '1500000'),
        plain('zFactor', t('Z factor'), t('Heights of the raster times this factor, e.g. 0.3048 for feet.'), '1'),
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
        ...additions.fields(),
        { id: 'raster', type: 'check', heading: t('Result'), label: t('Also as a height raster'), value: state.raster },
        { id: 'name', type: 'text', label: t('Output name (temporary layer)'), value: state.name, placeholder: 'TIN' },
        // Erweitert (nur im Pop-up des Werkzeugs).
        advanced(plain('maxEdge', t('Longest triangle edge (m; empty = any)')), ''),
        advanced(plain('maxSlope', t('Steepest triangle (°; empty = none)'), t('Steeper triangles are left out, e.g. house walls.')), ''),
        advanced({ id: 'transparency', type: 'number', label: t('Transparency of the result (%)'), value: state.transparency, min: 0, max: 95, step: 5 }, 0),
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

  /** Eingaben prüfen; wirft mit Text. */
  function settings() {
    const values = Object.fromEntries(TEXTS.map((id) => [id, numberOrNull(state[id])]));
    for (const id of TEXTS) if (state[id].trim() && !(values[id] > 0)) throw new Error(t('Thresholds: numbers greater than zero, or leave the field empty.'));
    if (values.maxSlope >= 90) throw new Error(t('The steepest triangle must be below 90°.'));
    const maxPoints = Math.round(values.maxPoints ?? 1_500_000);
    if (maxPoints < 3 || maxPoints > MAX_NODES) throw new Error(t('Maximum number of points: between 3 and {max}.', { max: whole(MAX_NODES) }));
    return { ...values, maxPoints, zFactor: values.zFactor ?? 1, vip: state.select === 'vip' ? vipOptions(state.vipSet) : null };
  }

  function failureText(error) {
    if (error?.code === 'tolerance-too-large') return t('The Z tolerance needs the whole raster in memory (at most {max} million cells): use VIP without a Z tolerance, a larger cell size or a smaller area.', { max: number(FULL_CELLS / 1e6) });
    if (error?.code === 'no-data') return t('The raster has no data in this area.');
    if (error?.code === 'no-points') return t('Too few important points for a triangulation: choose a smaller threshold.');
    if (error?.code === 'too-large') return t('The area is too large for a TIN: choose a smaller area.');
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
        const set = settings();
        const area = await environmentArea(ctx, state.areaId, state.env, { sources: state.sources, full: state.areaId === 'full' ? await fullArea(ctx, source) : null });
        if (!area?.bbox) throw new Error(t('The map view could not be determined.'));
        const native = await nativeResOf(ctx, source);
        const res = state.resolution === 'auto' ? native : Math.max(native, Number(state.resolution));
        const anchor = area.anchor ?? (await sourceAnchor(ctx, source, area.work, res));
        const ring = area.maskRing;
        const edits = additions.edits((lon, lat) => area.work.forward(lon, lat));
        // Mit Perimeter etwas darüber hinaus lesen: das TIN endet dann genau an ihm.
        const radius = set.vip ? (set.vip.window - 1) / 2 : 0;
        const pad = ring ? (radius + 2) * res : 0;
        const [x0, y0, x1, y1] = area.bbox;
        const grid = alignGrid([x0 - pad, y0 - pad, x1 + pad, y1 + pad], res, anchor);
        if (!grid.width || !grid.height) throw Object.assign(new Error(), { code: 'no-data' });
        const frame = { originX: grid.originX, originY: grid.originY, width: grid.width, height: grid.height, res };
        const target = state.raster ? alignGrid(area.bbox, res, anchor) : null;
        const tooBig = Boolean(target) && target.width * target.height > MAX_TOOL_CELLS;
        link = connectTinWorker(createWorker, { signal, onProgress: (value) => progress(0.5 + 0.5 * value) });
        await link.run('raster:start', { whole: frame, select: state.select, maxPoints: set.maxPoints, tolerance: set.tolerance, ...set.vip });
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
        state.message = { kind: 'info', text: t('Calculating the triangles …') };
        present();
        const raster = target && !tooBig ? { originX: target.originX, originY: target.originY, width: target.width, height: target.height, res } : null;
        const { values, tin, stats, facts, fit, reports } = await link.run('raster:finish', { ring, grid: raster, zFactor: set.zFactor, maxEdge: set.maxEdge, maxSlope: set.maxSlope, edits: edits.map(({ op }) => op), res, bounds: [grid.originX + res / 2, grid.originY - (grid.height - 0.5) * res, grid.originX + (grid.width - 0.5) * res, grid.originY - res / 2] });
        if (signal.aborted || state !== own) return;
        if (!stats.faces) throw new Error(t('No triangles left with these thresholds: allow longer edges.'));
        publishResult({ source, area, set, res, grid: raster && { ...raster, values, epsg: area.work.epsg }, tin, stats, facts, fit, tooBig, built: additionsAbout(edits, reports) });
      } catch (error) {
        if (state === own) state.message = error?.name === 'AbortError' ? null : { kind: 'error', text: failureText(error) };
      } finally {
        link?.close();
        if (state === own) state.progress = null;
      }
    });
  }

  function publishResult({ source, area, set, res, grid, tin, stats, facts, fit, tooBig, built }) {
    const title = state.name.trim() || `TIN · ${source.name ?? source.label}`;
    const environment = environmentText(state.env);
    const about = {
      group: newResultGroup(title),
      epsg: area.work.epsg,
      source: source.label,
      dataDate: source.dataDate,
      origin: sourceAbout(source),
      opacity: 1 - state.transparency / 100,
      method: [
        set.vip ? vipText(set.vip, facts.threshold) : t('Points added until the Z tolerance is reached (Garland & Heckbert 1995)'),
        facts.tolerance ? t('Z tolerance {res} m', { res: number(facts.tolerance, 3) }) : '',
        t('Delaunay triangulation, linear in the triangle'),
        `${t('Cell size')} ${number(res, 3)} m`,
        set.zFactor !== 1 ? `${t('Z factor')} ${number(set.zFactor, 4)}` : '',
        fit ? t('RMSE {rmse} m, largest deviation {max} m from the raster', { rmse: number(fit.rmse, 3), max: number(fit.max, 3) }) : '',
        built.method,
        environment,
      ].filter(Boolean).join(' · '),
    };
    addTinResult(ctx, about, { title, tin, grid, stats });
    state.rows = [
      { label: t('Height raster'), value: source.label },
      { label: t('Cells read'), value: `${whole(facts.cells)} · ${number(res, 3)} m` },
      ...(set.vip ? [{ label: t('VIP threshold'), value: `${metres(facts.threshold, 3)}${facts.capped ? ` (${t('raised by the maximum number of points')})` : set.vip.threshold ? '' : ` (${t('automatic')})`}` }, { label: t('Important points'), value: whole(facts.important) }] : []),
      ...(facts.tolerance ? [{ label: t('Z tolerance'), value: `${metres(facts.tolerance, 3)}${set.tolerance ? '' : ` (${t('automatic')})`}` }] : []),
      ...tinRows(stats),
      ...(fit
        ? [
            { label: t('Deviation from the raster (RMSE)'), value: metres(fit.rmse, 3) },
            { label: t('Largest deviation'), value: metres(fit.max, 3) },
          ]
        : [{ label: t('Deviation from the raster (RMSE)'), value: t('not calculated: raster over {max} million cells', { max: number(FULL_CELLS / 1e6) }) }]),
      ...built.rows,
      ...(environment ? [{ label: t('Environment'), value: environment }] : []),
      { label: t('Reference system'), value: crsText(area.work.epsg) },
    ];
    // Eine verfehlte Z-Toleranz und eine grosse Abweichung sollen nicht untergehen.
    const missed = facts.tolerance && facts.error > facts.tolerance;
    const listed = t('"Analysis-{name}" is listed under Temporary layers; the export symbol next to it saves it.', { name: title });
    state.message = missed
      ? { kind: 'warn', text: `${listed} ${t('The Z tolerance was not reached with {n} points (still {res} m off): allow more points.', { n: whole(set.maxPoints), res: number(facts.error, 2) })}` }
      : tooBig
        ? { kind: 'warn', text: `${listed} ${t('No height raster: more than {max} million cells.', { max: number(MAX_TOOL_CELLS / 1e6) })}` }
        : built.warnings.length
          ? { kind: 'warn', text: `${listed} ${built.warnings.join(' ')}` }
          : { kind: 'ok', text: listed };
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
      if (additions.set(id, value) || setVipField(state.vipSet, id, value) || setEnvironment(state.env, id, value)) state.message = null;
      else if (id === 'source') {
        state.sourceId = value;
        state.picked.source = value;
        state.resolution = 'auto';
        void updateNative();
      } else if (id === 'area') takeClip(ctx.annotations, ID, value, (next) => state && (state.areaId = next), present);
      else if (TEXTS.includes(id)) state[id] = String(value).slice(0, 20);
      else if (id === 'raster') state.raster = Boolean(value);
      else if (id === 'transparency') state.transparency = Math.max(0, Math.min(95, Number(value) || 0));
      else if (id === 'name') state.name = String(value).slice(0, 120);
      else if (id === 'select' || id === 'resolution') state[id] = value;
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
