import * as Cesium from 'cesium';
import { formatNumber, t } from '../i18n/index.js';
import { wgs84ToLv95 } from '../data/lv95.js';
import { assetYearLabel, assetsCovering } from '../geoprocessing/assets.js';
import { createRasterSampler } from '../geoprocessing/dsmDiff.js';
import { chooseCogLevel } from '../layers/swissSpecialFlights/model.js';
import { pickSurface } from '../geoprocessing/sketch.js';
import { claimPointer, releasePointer } from '../data/inputOwnership.js';
import { contourLines, valueRange } from './contours.js';
import { createZonalAccumulator, mannKendall, senSlope } from './zonal.js';
import { alignGrid } from '../export/exportDialog.js';
import { dateFromName } from '../data/dataDate.js';
import { seriesChartSvg, decimalYear } from './seriesChart.js';
import { areaText, drawnAreas, forEachBlock, layerRasters, loadSourceGrid, nativeResOf, pickResolution, refreshToolSources, resolutionChoices, sourceAbout, toolArea } from './rasterSources.js';

/** Höchstens so viele Stützpunkte aller Höhenlinien (Speicher, Darstellung). */
const MAX_CONTOUR_VERTICES = 4_000_000;
import { clipField, takeClip, zoneOptions } from './clipAreas.js';
import { crsSync, inSwissArea } from '../data/crsRegistry.js';
import { sampleHeights } from './sourceSampler.js';
import { advanced, defaultEnvironment, environmentArea, environmentFields, environmentText, numberOrNull, setEnvironment } from './environment.js';
import { simplifyLine } from './simplify.js';
import { buildZonalReport, sampleDistribution, zonalHistogramSvg, zonalReportPdf } from './zonalReport.js';
import { ZONAL_DIFF_OPACITY, createDiffCollector, diffImage, gridExtent } from './diffRaster.js';
import { adaptedScheme } from '../geoprocessing/diffClasses.js';
import { MAX_DIFF_PIXELS } from '../geoprocessing/dsmDiff.js';

/** DSM-DIFF in der Karte des Berichts: höchstens so viele Bildpunkte je Seite. */
const MAX_MAP_SIDE = 1600;

/** Bezugssystem eines Ergebnisses für die Kennzahlen. */
export const crsText = (epsg) => (epsg === 2056 || !epsg ? 'LV95 (EPSG:2056) · LN02' : `EPSG:${epsg} · ${crsSync(epsg)?.name ?? ''}`);

/**
 * @file Ribbon ▸ Raster-Funktionen (nach RustGIS: Contour, Zonal Statistics,
 * Point time series; Apache-2.0, hier neu geschrieben):
 * - Höhenlinien aus einem Höhenraster im Ausschnitt bzw. einer gezeichneten
 *   Fläche → Ergebnis-Layer (Linien, Zähllinien beschriftet), Export GeoJSON.
 * - Zonenstatistik eines Rasters in einer gezeichneten Fläche: Kennzahlen,
 *   Fläche, Volumen über einer Bezugshöhe bzw. Auftrag/Abtrag (DSM-DIFF).
 * - Punkt-Zeitreihe: die Höhe an einem Klickpunkt in allen DSM-Rastern der
 *   Spezialbefliegungen, mit Diagramm, Sen-Steigung und Mann-Kendall.
 * @module gisTools/rasterTools
 */

const INTERVALS = [0.5, 1, 2, 5, 10, 20, 25, 50, 100];
const metres = (value, digits = 2) => `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} m`;
const signed = (value, digits = 2) => `${value > 0 ? '+' : ''}${metres(value, digits)}`;
const volumeText = (m3) =>
  Math.abs(m3) >= 1e6 ? `${formatNumber(m3 / 1e6, { maximumFractionDigits: 3 })} Mio. m³` : `${formatNumber(Math.round(m3))} m³`;

/** Eine "schöne" Äquidistanz für etwa 25 Linien über den Höhenbereich. */
export function autoInterval(range) {
  const span = Math.max(0, range[1] - range[0]);
  return INTERVALS.find((step) => span / step <= 30) ?? INTERVALS.at(-1);
}

/** Gemeinsamer Ablauf: Quelle laden (mit Fortschritt), abbrechbar. */
export function createRunner(present) {
  let controller = null;
  return {
    get busy() {
      return Boolean(controller);
    },
    async run(task) {
      controller?.abort();
      controller = new AbortController();
      const own = controller;
      try {
        return await task(own.signal);
      } finally {
        if (controller === own) controller = null;
        present();
      }
    },
    cancel() {
      controller?.abort();
      controller = null;
    },
  };
}

// ── Höhenlinien ─────────────────────────────────────────────────────────────
export function createContoursTool(ctx) {
  let state = null;
  const runner = createRunner(() => present());

  function present() {
    if (!state) {
      ctx.annotations?.release?.('contours');
      ctx.publish('contours', { open: false, icon: 'waves', startLabel: t('New contour lines') });
      return;
    }
    const source = state.sources.find((entry) => entry.id === state.sourceId);
    ctx.publish('contours', {
      open: true,
      note: t('Contour lines from a height raster (DSM of the special flights, DSM-DIFF or a result) in the map view or clipped to a polygon. Index contours are drawn thicker and labelled.'),
      fields: [
        {
          id: 'source',
          type: 'select',
          pick: true,
          label: t('Height raster'),
          value: state.sourceId,
          options: state.sources.map((entry) => ({ value: entry.id, label: entry.label })),
          hint: state.loading ? t('Looking for rasters in the map view …') : !state.sources.length ? t('No height raster in this view. Move the map to a special flight (Switzerland › swisstopo).') : '',
        },
        clipField(ctx.annotations, { owner: 'contours', value: state.areaId, base: [{ value: 'view', label: t('Map view') }] }),
        {
          id: 'interval',
          type: 'select',
          label: t('Contour interval'),
          value: state.interval,
          options: [{ value: 'auto', label: t('Automatic') }, ...INTERVALS.map((step) => ({ value: String(step), label: `${formatNumber(step)} m` }))],
        },
        ...(source && state.nativeRes
          ? [
              {
                id: 'resolution',
                type: 'select',
                label: t('Cell size'),
                value: state.resolution,
                options: [
                  { value: 'auto', label: t('Input ({res})', { res: `${formatNumber(state.nativeRes, { maximumFractionDigits: 3 })} m` }) },
                  ...resolutionChoices(state.nativeRes).slice(1).map((res) => ({ value: String(res), label: `${formatNumber(res, { maximumFractionDigits: 3 })} m` })),
                ],
                hint: t('Any size from the input cell size up, for any extent (calculated block by block).'),
              },
            ]
          : []),
        { id: 'name', type: 'text', label: t('Output name (temporary layer)'), value: state.name, placeholder: t('Contour lines') },
        // Erweitert (nur im Pop-up des Werkzeugs).
        ...[
          ['customInterval', t('Own contour interval (m; empty = as chosen above)'), '7.5'],
          ['base', t('Base contour (m)'), '0'],
          ['indexEvery', t('Every n-th line is an index contour (0 = none)'), '5'],
          ['levelMin', t('Lowest contour (m; empty = all)'), '–'],
          ['levelMax', t('Highest contour (m; empty = all)'), '–'],
          ['minLength', t('Leave out lines shorter than (m)'), '0'],
          ['tolerance', t('Simplify lines, tolerance (m; Douglas-Peucker)'), '0'],
        ].map(([id, label, placeholder]) => advanced({ id: `more:${id}`, type: 'text', lazy: true, label, value: state.more[id], placeholder }, '')),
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

  async function refreshSources() {
    if (await refreshToolSources(ctx, () => state, present)) void updateNative();
  }

  /** Zellgrösse des gewählten Eingangs (für die Wahl der Zellgrösse). */
  async function updateNative() {
    const source = state?.sources.find((entry) => entry.id === state.sourceId);
    state.nativeRes = null;
    if (!source) return;
    try {
      state.nativeRes = source.kind === 'grid' ? source.grid.res : await nativeResOf(ctx, source);
    } catch {
      state.nativeRes = null;
    }
    present();
  }

  async function compute() {
    const source = state.sources.find((entry) => entry.id === state.sourceId);
    if (!source) return;
    const { more } = state;
    const base = numberOrNull(more.base) ?? 0;
    const indexEvery = Math.max(0, Math.round(numberOrNull(more.indexEvery) ?? 5));
    const [levelMin, levelMax] = [numberOrNull(more.levelMin) ?? -Infinity, numberOrNull(more.levelMax) ?? Infinity];
    const [minLength, tolerance] = [numberOrNull(more.minLength) ?? 0, numberOrNull(more.tolerance) ?? 0];
    let area;
    try {
      area = await environmentArea(ctx, state.areaId, state.env, { sources: state.sources });
    } catch (error) {
      state.message = { kind: 'error', text: error.message };
      present();
      return;
    }
    if (!area?.bbox) {
      state.message = { kind: 'warn', text: t('The map view could not be determined.') };
      present();
      return;
    }
    state.message = null;
    state.rows = null;
    state.progress = 0;
    await runner.run(async (signal) => {
      try {
        // Importe, temporäre Layer und Spezialbefliegungen im Rechensystem (LV95 bzw. UTM).
        // Zellgrösse: der Eingang (Vorgabe) oder gröber; nie feiner als der Eingang.
        const native = source.kind === 'grid' ? source.grid.res : await nativeResOf(ctx, source);
        const res = state.resolution === 'auto' ? native : Math.max(native, Number(state.resolution));
        const wanted = numberOrNull(more.customInterval);
        let interval = wanted > 0 ? wanted : Number(state.interval);
        if (!(wanted > 0) && state.interval === 'auto') {
          // Höhenbereich aus einem groben Vorlauf, dann die "schöne" Äquidistanz.
          const preview = await loadSourceGrid(ctx, source, area, { res: pickResolution(area.bbox, native, 1_000_000), signal });
          const coarse = valueRange(preview.values);
          if (!coarse) throw new Error(t('The raster has no data in this area.'));
          interval = autoInterval(coarse);
        }
        // Blockweise in voller Auflösung, Nachbarblöcke teilen ihre Kante.
        const lines = [];
        let vertices = 0;
        let range = null;
        await forEachBlock(
          ctx,
          source,
          area,
          res,
          (block) => {
            const part = valueRange(block.values);
            if (!part) return;
            range = range ? [Math.min(range[0], part[0]), Math.max(range[1], part[1])] : part;
            const box = gridExtent(block);
            const open = ([x, y]) => Math.min(x - box[0], box[2] - x, y - box[1], box[3] - y) <= res;
            for (const line of contourLines(block, interval, { base, indexEvery })) {
              if (line.level < levelMin || line.level > levelMax) continue;
              // Stücke, die am Blockrand weitergehen, bleiben.
              if (minLength > 0 && lineLength(line.coords) < minLength && !open(line.coords[0]) && !open(line.coords.at(-1))) continue;
              if (tolerance > 0) line.coords = simplifyLine(line.coords, tolerance);
              lines.push(line);
              vertices += line.coords.length;
            }
            if (vertices > MAX_CONTOUR_VERTICES) throw new Error(t('Too many contour vertices: choose a larger interval or a smaller area.'));
          },
          {
            shareEdge: true,
            signal,
            onProgress: (value) => {
              state.progress = value;
              present();
            },
          },
        );
        if (!range) throw new Error(t('The raster has no data in this area.'));
        if (!lines.length) throw new Error(t('No contour lines: the area is too flat for this interval.'));
        const whole = alignGrid(area.bbox, res);
        const grid = { res, epsg: area.work.epsg, width: whole.width, height: whole.height };
        const name = state.name.trim() || `${t('Contour lines')} ${formatNumber(interval)} m`;
        ctx.addAnalysisResult({
          kind: 'lines',
          name,
          lines,
          epsg: grid.epsg,
          info: `${formatNumber(lines.length)} ${t('lines')} · ${formatNumber(interval)} m · ${metres(range[0], 0)} – ${metres(range[1], 0)}`,
          source: source.label,
          dataDate: source.dataDate,
          origin: sourceAbout(source),
        });
        state.rows = [
          { label: t('Lines'), value: formatNumber(lines.length) },
          { label: t('Contour interval'), value: `${formatNumber(interval)} m (${t('index every {n}', { n: indexEvery })})` },
          ...(environmentText(state.env) ? [{ label: t('Environments'), value: environmentText(state.env) }] : []),
          { label: t('Height range'), value: `${metres(range[0], 1)} – ${metres(range[1], 1)}` },
          { label: t('Cell size'), value: `${formatNumber(grid.res)} m · ${formatNumber(grid.width)} × ${formatNumber(grid.height)}` },
          { label: t('Reference system'), value: crsText(grid.epsg) },
        ];
        state.message = { kind: 'ok', text: t('"Analysis-{name}" is listed under Temporary layers; the export symbol next to it saves it (GeoJSON, Shapefile, DXF …).', { name }) };
        state.name = '';
      } catch (error) {
        if (error?.name !== 'AbortError') state.message = { kind: 'error', text: error?.message || String(error) };
      }
      state.progress = null;
    });
  }

  return {
    id: 'contours',
    refresh: () => (state ? refreshSources() : undefined),
    open() {
      state ||= { sources: [], sourceId: null, areaId: 'view', interval: 'auto', resolution: 'auto', name: '', more: { customInterval: '', base: '', indexEvery: '', levelMin: '', levelMax: '', minLength: '', tolerance: '' }, env: defaultEnvironment(), picked: {}, progress: null, message: null, rows: null, loading: false };
      present();
      void refreshSources();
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
      if (id.startsWith('more:')) state.more[id.slice(5)] = String(value).slice(0, 20);
      else if (setEnvironment(state.env, id, value)) state.message = null;
      else if (id === 'source') {
        state.sourceId = value;
        state.picked.source = value;
        state.resolution = 'auto';
        void updateNative();
      } else if (id === 'area') takeClip(ctx.annotations, 'contours', value, (next) => state && (state.areaId = next), present);
      else if (id === 'interval') state.interval = value;
      else if (id === 'resolution') state.resolution = value;
      else if (id === 'name') state.name = String(value).slice(0, 120);
      present();
    },
    action(id) {
      if (id === 'compute') void compute();
      else if (id === 'cancel') runner.cancel();
      else if (id === 'close') this.close();
    },
    present,
  };
}

const lineLength = (coords) => coords.reduce((sum, p, i) => (i ? sum + Math.hypot(p[0] - coords[i - 1][0], p[1] - coords[i - 1][1]) : 0), 0);

/** Herkunft eines Rasters für den Layer "DSM-DIFF" (Data-Info, GeoTIFF-Metadaten). */
function diffRecord(source) {
  if (source.asset) return { ...source.asset, srs: '' };
  // GeoTIFF-Metadaten sind ASCII; signierte Adressen der Importe bleiben draussen.
  const ascii = source.label.normalize('NFKD').replace(/[^\x20-\x7e]+/g, '').replace(/ {2,}/g, ' ').trim();
  return { flightId: ascii, date: ascii, groupLabel: source.label, href: '', area: '', srs: '' };
}

// ── Zonenstatistik ──────────────────────────────────────────────────────────
export function createZonalTool(ctx) {
  let state = null;
  const runner = createRunner(() => present());

  function present() {
    if (!state) {
      ctx.annotations?.release?.('zonal-stats');
      ctx.publish('zonal-stats', { open: false, icon: 'query_stats', startLabel: t('New zonal statistics') });
      return;
    }
    const areas = drawnAreas(ctx.annotations?.list?.() || []);
    // Eine neue Fläche (auch eben hier gezeichnet) wird gleich gewählt.
    if (areas.length > state.areaCount && state.areaCount >= 0) state.areaId = areas.at(-1).id;
    state.areaCount = areas.length;
    if (!areas.some((area) => area.id === state.areaId)) state.areaId = areas.at(-1)?.id ?? null;
    const view = ctx.area()?.wgs84 ?? null;
    const inView = areas.filter((area) => {
      const box = area.ring.reduce((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity]);
      const lv95 = ctx.area()?.lv95;
      return !lv95 || (box[0] < lv95[2] && box[2] > lv95[0] && box[1] < lv95[3] && box[3] > lv95[1]);
    });
    const source = state.sources.find((entry) => entry.id === state.sourceId);
    // DSM-DIFF für Karte und Layer: nur in LV95 (Landeskarte, Layer DSM-DIFF).
    const comparing = Boolean(source && !source.difference && state.referenceMode === 'layer');
    const swiss = state.areaId ? toolArea(ctx, state.areaId)?.work?.epsg === 2056 : true;
    const references = state.sources.filter((entry) => entry.id !== state.sourceId && !entry.difference);
    if (state.referenceMode === 'layer' && !references.some((entry) => entry.id === state.referenceId)) state.referenceId = references[0]?.id ?? null;
    ctx.publish('zonal-stats', {
      open: true,
      note: t('Statistics of a raster inside a drawn area: heights, area and volume above a reference height or the height change and volume against a reference layer (input − reference); for a DSM-DIFF the volume gained, lost and the balance.'),
      fields: [
        clipField(ctx.annotations, {
          owner: 'zonal-stats',
          value: state.areaId,
          label: t('Zone (clipping polygon)'),
          ...zoneOptions(areas.length > 0),
          hint: !areas.length ? t('Draw a polygon in the map or show a polygon layer.') : view && !inView.length ? t('No polygon in the map view: draw one or move the map.') : '',
        }),
        {
          id: 'source',
          type: 'select',
          pick: true,
          label: t('Input layer'),
          value: state.sourceId,
          options: state.sources.map((entry) => ({ value: entry.id, label: entry.label })),
          hint: state.loading ? t('Looking for rasters in the map view …') : !state.sources.length ? t('No raster in the map view (its extent must be visible, at least in part).') : '',
        },
        ...(source && !source.difference
          ? [
              {
                id: 'referenceMode',
                type: 'segmented',
                label: t('Reference'),
                value: state.referenceMode,
                options: [
                  // Bezugslayer zuerst und vorgewählt (Vorgabe von Lukas, 2026-12-27).
                  { value: 'layer', label: t('Reference layer'), title: t('Height change and volume: input layer minus reference layer') },
                  { value: 'height', label: t('Reference height'), title: t('Volume above a height (empty = lowest point)') },
                ],
              },
              state.referenceMode === 'layer'
                ? { id: 'referenceId', type: 'select', pick: true, label: t('Reference layer'), value: state.referenceId, options: references.map((entry) => ({ value: entry.id, label: entry.label })), hint: references.length ? t('Result: input − reference (positive = higher than the reference).') : t('No second raster in the map view.') }
                : { id: 'reference', type: 'text', label: t('Reference height for the volume (m LN02; empty = lowest value)'), value: state.reference, placeholder: t('lowest value') },
            ]
          : []),
        ...(swiss && (comparing || source?.difference) ? [{ id: 'diffMap', type: 'check', label: t('Show the DSM-DIFF in the map of the report'), value: state.diffMap }] : []),
        // Ein DSM-DIFF als Input ist schon ein Layer.
        ...(swiss && comparing && state.diffMap
          ? [{ id: 'diffLayer', type: 'check', label: t('Also add the DSM-DIFF as a layer'), value: state.diffLayer, hint: state.diffLayer ? t('It is listed in the Contents Pane under Temporary layers › DSM-DIFF, clipped to the area.') : '' }]
          : []),
        ...(comparing || source?.difference
          ? [advanced({ id: 'lod', type: 'text', lazy: true, label: t('Level of detection (m): smaller height changes count as 0'), value: state.lod, placeholder: '0', hint: t('E.g. 0.2 m: noise of the two DSMs does not enter the volumes; mean and standard deviation are then calculated with 0, too.') }, '')]
          : []),
        advanced({ id: 'cellSize', type: 'text', lazy: true, label: t('Cell size (m; empty = input)'), value: state.cellSize, placeholder: t('input') }, '', 'environment'),
        ...environmentFields(state.env, { use: ['epsg', 'resampling', 'snap', 'validMin', 'validMax'], sources: state.sources }),
      ],
      busy: runner.busy,
      progress: state.progress,
      message: state.message,
      rows: state.rows,
      report: state.report && state.reportOpen ? { ...state.report, svg: zonalHistogramSvg(state.report, state.report.map ? { width: 430, height: 250 } : {}) } : null,
      actions: [
        { id: 'close', label: t('Close') },
        ...(state.rows ? [{ id: 'copy', label: t('Copy as CSV'), icon: 'content_copy' }] : []),
        ...(state.report ? [{ id: 'report', label: t('Show report'), icon: 'query_stats' }] : []),
        { id: 'compute', label: t('Calculate'), primary: true, disabled: runner.busy || !source || !state.areaId || (state.referenceMode === 'layer' && !source?.difference && !state.referenceId) },
      ],
    });
  }

  async function refreshSources() {
    // Nur Layer, deren Ausdehnung im Kartenausschnitt sichtbar oder angeschnitten ist.
    await refreshToolSources(ctx, () => state, present);
  }

  async function compute() {
    const source = state.sources.find((entry) => entry.id === state.sourceId);
    let area = null;
    try {
      area = state.areaId ? await environmentArea(ctx, state.areaId, state.env, { sources: state.sources }) : null;
    } catch (error) {
      state.message = { kind: 'error', text: error.message };
      present();
      return;
    }
    if (!area?.ring || !source) return;
    state.message = null;
    state.rows = null;
    state.progress = 0;
    await runner.run(async (signal) => {
      try {
        // Blockweise in der vollen Auflösung des Eingangs, in jeder Grösse.
        const native = source.kind === 'grid' ? source.grid.res : await nativeResOf(ctx, source);
        const res = Math.max(native, numberOrNull(state.cellSize) ?? 0);
        const lod = Math.max(0, numberOrNull(state.lod) ?? 0);
        const detect = (values) => {
          if (lod > 0) for (let i = 0; i < values.length; i += 1) if (Math.abs(values[i]) < lod) values[i] = 0;
        };
        const grid = { res, epsg: area.work.epsg };
        const reference = state.reference.trim() === '' ? null : Number(state.reference.replace(',', '.'));
        // Bezugslayer: je Block Input − Bezug auf demselben Gitter (wie DSM-DIFF).
        const referenceLayer = !source.difference && state.referenceMode === 'layer' ? state.sources.find((entry) => entry.id === state.referenceId) : null;
        const difference = source.difference || Boolean(referenceLayer);
        const accumulator = createZonalAccumulator({ reference: Number.isFinite(reference) && !referenceLayer ? reference : null, difference });
        // Das DSM-DIFF aus denselben Blöcken: klein für die Karte, voll für den Layer.
        const mapped = difference && state.diffMap && area.work.epsg === 2056;
        const mapDiff = mapped ? createDiffCollector({ ring: area.ring, res, maxCells: MAX_MAP_SIDE ** 2, maxSide: MAX_MAP_SIDE }) : null;
        const layerDiff = mapped && referenceLayer && state.diffLayer ? createDiffCollector({ ring: area.ring, res, maxCells: MAX_DIFF_PIXELS }) : null;
        await forEachBlock(ctx, source, area, res, async (block) => {
          if (!referenceLayer) {
            if (difference) detect(block.values);
            accumulator.add(block, area.ring);
            mapDiff?.add(block);
            return;
          }
          let base = null;
          try {
            base = await loadSourceGrid(ctx, referenceLayer, area, { grid: { originX: block.originX, originY: block.originY, width: block.width, height: block.height, res: block.res }, signal });
          } catch (error) {
            if (error?.code !== 'no-data') throw error;
            return;
          }
          const values = new Float32Array(block.values.length);
          for (let i = 0; i < values.length; i += 1) values[i] = block.values[i] - base.values[i];
          detect(values);
          const diff = { ...block, values };
          accumulator.add(diff, area.ring);
          mapDiff?.add(diff);
          layerDiff?.add(diff);
        }, {
          signal,
          onProgress: (value) => {
            state.progress = value;
            present();
          },
        });
        const stats = accumulator.result(area.ring);
        if (!stats.count) throw new Error(t('The raster has no data in this area.'));
        const rows = [
          { label: t('Drawn area'), value: `${area.name} · ${areaText(stats.polygonArea)}` },
          { label: t('Raster'), value: source.label },
          { label: t('Cells with data'), value: `${formatNumber(stats.count)} · ${areaText(stats.area)}${stats.empty ? ` · ${t('{n} without data', { n: formatNumber(stats.empty) })}` : ''}` },
          { label: 'Min / Max', value: difference ? `${signed(stats.min)} / ${signed(stats.max)}` : `${metres(stats.min)} / ${metres(stats.max)}` },
          { label: t('Mean'), value: difference ? signed(stats.mean) : metres(stats.mean) },
          { label: t('Median'), value: difference ? signed(stats.median) : metres(stats.median) },
          { label: t('Standard deviation'), value: metres(stats.std) },
          { label: 'NMAD', value: metres(stats.nmad) },
          { label: t('5th to 95th percentile'), value: [stats.percentiles.p5, stats.percentiles.p95].map(difference ? signed : metres).join(' / ') },
        ];
        if (difference)
          rows.push(
            { label: t('Volume higher'), value: volumeText(stats.gain) },
            { label: t('Volume lower'), value: volumeText(stats.loss) },
            { label: t('Net volume'), value: volumeText(stats.net) },
          );
        else
          rows.push(
            { label: t('Reference height'), value: `${metres(stats.reference)}${Number.isFinite(reference) ? '' : ` (${t('lowest value')})`}` },
            { label: t('Volume above the reference'), value: volumeText(stats.volume) },
          );
        rows.push({ label: t('Cell size'), value: `${formatNumber(grid.res)} m · ${crsText(grid.epsg)}` });
        if (difference && lod > 0) rows.push({ label: t('Level of detection'), value: `${formatNumber(lod)} m` });
        if (environmentText(state.env)) rows.push({ label: t('Environments'), value: environmentText(state.env) });
        state.rows = rows;
        const mapGrid = mapDiff?.result() ?? null;
        // Farbstufen der Karte nach der Verteilung der Werte (nur im Bericht, nicht im Layer).
        const scheme = difference ? adaptedScheme(mapGrid ? mapGrid.values : sampleDistribution(stats.distribution)) : null;
        const mapImage = mapGrid ? diffImage(mapGrid, scheme) : null;
        const layerGrid = layerDiff?.result() ?? null;
        if (layerGrid) {
          const name = `DSM-DIFF ${area.name}`;
          const added = ctx.addDsmDiff?.(
            {
              grid: layerGrid,
              stats: { count: stats.count, area: stats.area, mean: stats.mean, std: stats.std, min: stats.min, max: stats.max, volumeGain: stats.gain, volumeLoss: stats.loss, volumeNet: stats.net },
              a: diffRecord(source),
              b: diffRecord(referenceLayer),
              origin: [sourceAbout(source), sourceAbout(referenceLayer)],
            },
            { name, opacity: ZONAL_DIFF_OPACITY },
          );
          state.message = !added
            ? { kind: 'error', text: t('The DSM-DIFF could not be added as a layer.') }
            : layerDiff.factor > 1
              ? { kind: 'warn', text: t('"{name}" is listed under Temporary layers › DSM-DIFF, averaged to {res} m cells because the area is large. The statistics use the full resolution.', { name, res: formatNumber(layerGrid.res) }) }
              : { kind: 'ok', text: t('"{name}" is listed under Temporary layers › DSM-DIFF.', { name }) };
        }
        const dateOf = (entry) => [sourceAbout(entry)].flat()[0]?.dataDate ?? dateFromName(entry.label);
        // Bericht als Pop-up: Zusammenfassung, Tabellen, Histogramm und Karte.
        state.report = buildZonalReport(stats, {
          areaName: area.name,
          inputLabel: source.label,
          referenceLabel: referenceLayer?.label ?? '',
          dates: referenceLayer ? { input: dateOf(source), reference: dateOf(referenceLayer) } : null,
          difference,
          lod: difference ? lod : 0,
          environment: environmentText(state.env),
          scheme,
          crsText: crsText(grid.epsg),
          res: grid.res,
          referenceGiven: Number.isFinite(reference),
          // Karte im Bericht: die Fläche in LV95 (ausserhalb der Schweiz keine Landeskarte).
          polygon: area.work?.epsg === 2056 ? area.ring : null,
          diff: mapImage ? { src: mapImage, bbox: gridExtent(mapGrid), scheme } : null,
        });
        state.reportOpen = true;
      } catch (error) {
        if (error?.name !== 'AbortError') state.message = { kind: 'error', text: error?.message || String(error) };
      }
      state.progress = null;
    });
  }

  return {
    id: 'zonal-stats',
    refresh: () => (state ? refreshSources() : undefined),
    open() {
      state ||= { sources: [], sourceId: null, areaId: null, areaCount: -1, reference: '', referenceMode: 'layer', referenceId: null, cellSize: '', lod: '', env: defaultEnvironment(), picked: {}, diffMap: true, diffLayer: false, progress: null, message: null, rows: null, report: null, reportOpen: false, loading: false };
      present();
      void refreshSources();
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
      if (setEnvironment(state.env, id, value)) state.message = null;
      else if (id === 'area') {
        takeClip(ctx.annotations, 'zonal-stats', value, (next) => state && (state.areaId = next), present);
        if (ctx.annotations?.drawing?.('zonal-stats')) return present();
      }
      else if (id === 'source') {
        state.sourceId = value;
        state.picked.source = value;
      } else if (id === 'cellSize' || id === 'lod') state[id] = String(value).slice(0, 20);
      else if (id === 'reference') state.reference = String(value).slice(0, 20);
      else if (id === 'referenceMode') state.referenceMode = value === 'layer' ? 'layer' : 'height';
      else if (id === 'referenceId') state.referenceId = value;
      else if (id === 'diffMap') state.diffMap = Boolean(value);
      else if (id === 'diffLayer') state.diffLayer = Boolean(value);
      state.rows = null;
      state.report = null;
      present();
    },
    action(id) {
      if (id === 'compute') void compute();
      else if (id === 'close') this.close();
      else if (id === 'report' && state?.report) {
        state.reportOpen = true;
        present();
      } else if (id === 'reportClose' && state) {
        state.reportOpen = false;
        present();
      } else if (id === 'reportPdf' && state?.report) {
        const report = state.report;
        // Wie jeder Export über das Pop-up "Export-Eigenschaften".
        ctx.requestExport({
          kind: 'files',
          title: report.title,
          baseName: report.title.replace(/[^\w.-]+/g, '_'),
          bbox: null,
          files: async () => [{ name: 'zonenstatistik.pdf', bytes: await zonalReportPdf(report), type: 'application/pdf' }],
        });
      } else if (id === 'copy' && state?.rows) {
        const csv = state.rows.map((row) => `"${row.label}";"${row.value}"`).join('\n');
        void globalThis.navigator?.clipboard?.writeText?.(csv).then(
          () => ctx.toast(t('Copied')),
          () => ctx.toast(t('Could not copy')),
        );
      }
    },
    present,
  };
}

// ── Punkt-Zeitreihe ─────────────────────────────────────────────────────────
export function createPointSeriesTool(ctx) {
  let state = null;
  let handler = null;
  let lease = null;
  let marker = null;
  const runner = createRunner(() => present());
  /** Importierte und berechnete Höhenraster an einem Punkt (Grad) bzw. alle. */
  function own(point = null) {
    const view = point && [point.lon, point.lat, point.lon, point.lat].map((v, i) => v + (i < 2 ? -1e-6 : 1e-6));
    const { front } = layerRasters({ view, dataManager: ctx.dataManager, imports: ctx.imports });
    return front.filter((source) => !source.difference && (!source.national || source.enabled));
  }

  function present() {
    if (!state) {
      ctx.publish('point-series', { open: false, icon: 'trending_down', startLabel: t('New point time series') });
      return;
    }
    ctx.publish('point-series', {
      open: true,
      picking: true,
      note: t('Click a point on the map: its height in every DSM-Raster of the special flights (all years) and in your imported elevation rasters, with the trend (Sen slope) and its significance (Mann-Kendall).'),
      fields: [
        ...(own().length ? [{ id: 'imports', type: 'check', label: t('Also use imported and calculated elevation rasters'), value: state.imports, hint: state.imports ? t('Other cell sizes and height references (e.g. EGM96 instead of LN02) shift the heights and the trend.') : '' }] : []),
        advanced({ id: 'group', type: 'segmented', label: t('Special flights'), value: state.group, options: [{ value: 'all', label: t('All') }, { value: 'kry', label: 'GLAMOS' }, { value: 'rm', label: 'Rapid Mapping' }] }, 'all'),
        advanced({ id: 'from', type: 'text', lazy: true, label: t('From year (empty = all)'), value: state.from, placeholder: '2015' }, ''),
        advanced({ id: 'to', type: 'text', lazy: true, label: t('To year (empty = all)'), value: state.to, placeholder: '2026' }, ''),
        advanced({ id: 'alpha', type: 'select', label: t('Significance level (Mann-Kendall)'), value: state.alpha, options: ['0.1', '0.05', '0.01'].map((value) => ({ value, label: `p < ${formatNumber(Number(value))}` })) }, '0.05'),
      ],
      busy: runner.busy,
      progress: state.progress,
      message: state.message,
      rows: state.rows,
      svg: state.svg,
      actions: [
        { id: 'close', label: t('Close') },
        ...(state.series?.length ? [{ id: 'copy', label: t('Copy as CSV'), icon: 'content_copy' }] : []),
      ],
      list: state.series
        ? {
            title: t('Flights'),
            empty: t('No DSM-Raster at this point.'),
            items: state.series.map((entry, i) => ({ id: String(i), title: `${entry.date} · ${metres(entry.height)}`, subtitle: entry.label })),
          }
        : null,
    });
  }

  /**
   * Der Marker am Klickpunkt: auf dem Globus der getroffene Oberflächenpunkt
   * (Gelände bzw. 3D-Kacheln); aus der 2D-Karte ohne Höhe an die Oberfläche
   * geheftet. Höhe 0 läge auf dem Ellipsoid, rund 50 m unter dem Gelände.
   */
  function showMarker(lon, lat, surface = null) {
    clearMarker();
    marker = ctx.viewer?.entities?.add?.({
      position: surface || Cesium.Cartesian3.fromDegrees(lon, lat),
      point: {
        pixelSize: 9,
        color: Cesium.Color.fromCssColorString('#2f96e0'),
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2,
        heightReference: surface ? Cesium.HeightReference.NONE : Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
    ctx.viewer?.scene?.requestRender?.();
  }
  function clearMarker() {
    if (marker) ctx.viewer?.entities?.remove?.(marker);
    marker = null;
  }

  /** Die Höhe an einem Punkt (Grad) in allen DSM-Rastern. */
  async function pickAt({ lon, lat, surface = null }) {
    if (!state) return;
    const [east, north] = wgs84ToLv95(lon, lat);
    showMarker(lon, lat, surface);
    state.message = { kind: 'info', text: t('Reading the DSM-Rasters at E {e} / N {n} …', { e: formatNumber(east, { maximumFractionDigits: 0 }), n: formatNumber(north, { maximumFractionDigits: 0 }) }) };
    state.rows = null;
    state.svg = null;
    state.series = null;
    state.progress = 0;
    await runner.run(async (signal) => {
      try {
        const d = 1e-5;
        const area = { wgs84: [lon - d, lat - d, lon + d, lat + d], lv95: [east - 1, north - 1, east + 1, north + 1] };
        await ctx.index.ensure?.();
        const [from, to] = [numberOrNull(state.from) ?? -Infinity, numberOrNull(state.to) ?? Infinity];
        const inYears = (year) => year >= from && year <= to;
        const assets = (await assetsCovering(ctx.index.entries(), area, ['dsmRaster'], { fetchImpl: ctx.fetchImpl })).filter((asset) => inYears(asset.year) && (state.group === 'all' || (asset.group === 'kry') === (state.group === 'kry')));
        const series = [];
        const undated = [];
        const mine = state.imports ? own({ lon, lat }) : [];
        const total = assets.length + mine.length;
        await Promise.all(
          mine.map(async (source) => {
            const [height] = await sampleHeights(ctx, source, [{ lon, lat }], { signal });
            if (!Number.isFinite(height)) return;
            const start = source.dataDate?.start;
            if (start && !inYears(Number(start.slice(0, 4)))) return;
            (start ? series : undated).push({ date: start ? start.slice(0, 10) : t('undated'), height, label: source.label });
          }),
        );
        if (!state) return;
        let done = mine.length;
        await Promise.all(
          assets.map(async (asset) => {
            try {
              const cog = await ctx.getCog(asset.href);
              const level = chooseCogLevel(cog.levels.map((entry) => ({ pixelSize: entry.pixelSize })), cog.pixelSize);
              const sampler = createRasterSampler(cog, level, { fetchImpl: ctx.fetchImpl, signal, edge: 'nan' });
              await sampler.prefetchAt([{ east, north }]);
              const height = sampler.sample(east, north);
              if (Number.isFinite(height)) series.push({ date: asset.date, height, label: assetYearLabel(asset) });
            } catch (error) {
              if (error?.name === 'AbortError') throw error;
            } finally {
              done += 1;
              state.progress = done / Math.max(1, total);
              present();
            }
          }),
        );
        series.sort((a, b) => a.date.localeCompare(b.date));
        // Raster ohne Datum stehen in der Liste, aber nicht im Trend.
        state.series = [...series, ...undated];
        if (!series.length) {
          state.message = undated.length ? { kind: 'info', text: t('The rasters at this point name no date: no trend.') } : { kind: 'warn', text: t('No DSM-Raster has data at this point.') };
          return;
        }
        const swiss = inSwissArea([lon, lat, lon, lat]);
        const pairs = series.map((entry) => [decimalYear(entry.date), entry.height]);
        const slope = series.length >= 2 ? senSlope(pairs) : null;
        const test = mannKendall(series.map((entry) => entry.height));
        state.svg = seriesChartSvg(series, { slope });
        const first = series[0];
        const last = series.at(-1);
        state.rows = [
          { label: t('Point'), value: swiss ? `E ${formatNumber(east, { maximumFractionDigits: 1 })} · N ${formatNumber(north, { maximumFractionDigits: 1 })}` : `${lat.toFixed(5)}° / ${lon.toFixed(5)}°` },
          { label: t('Flights'), value: `${formatNumber(series.length)} · ${first.date} – ${last.date}` },
          { label: t('Height range'), value: `${metres(Math.min(...pairs.map((p) => p[1])))} – ${metres(Math.max(...pairs.map((p) => p[1])))}` },
          { label: t('Change first → last'), value: signed(last.height - first.height) },
          ...(slope !== null ? [{ label: t('Trend (Sen slope)'), value: `${signed(slope)}/${t('year')}` }] : []),
          ...(test
            ? [
                {
                  label: t('Significance (Mann-Kendall)'),
                  value: `p = ${formatNumber(test.p, { maximumFractionDigits: 3 })} · ${test.p < Number(state.alpha) ? t('significant') : t('not significant')}`,
                },
              ]
            : []),
          { label: t('Heights'), value: mine.length ? t('as in the input rasters') : 'LN02 (EPSG:5728)' },
        ];
        state.message = null;
      } catch (error) {
        if (error?.name !== 'AbortError') state.message = { kind: 'error', text: error?.message || String(error) };
      }
      state.progress = null;
    });
  }

  function bindGlobe() {
    if (handler || !ctx.viewer) return;
    lease = claimPointer('point-series');
    handler = new Cesium.ScreenSpaceEventHandler(ctx.viewer.scene.canvas);
    handler.setInputAction((event) => {
      if (ctx.map2d?.active) return;
      const hit = pickSurface(ctx.viewer, event.position);
      if (!hit) return;
      const carto = Cesium.Cartographic.fromCartesian(hit);
      void pickAt({ lon: Cesium.Math.toDegrees(carto.longitude), lat: Cesium.Math.toDegrees(carto.latitude), surface: hit });
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
  }
  function unbindGlobe() {
    handler?.destroy();
    handler = null;
    releasePointer(lease);
    lease = null;
  }

  return {
    id: 'point-series',
    open() {
      state ||= { imports: true, group: 'all', from: '', to: '', alpha: '0.05', progress: null, message: null, rows: null, svg: null, series: null };
      bindGlobe();
      present();
    },
    close() {
      runner.cancel();
      unbindGlobe();
      clearMarker();
      state = null;
      present();
    },
    get isOpen() {
      return Boolean(state);
    },
    field(id, value) {
      if (!state) return;
      if (id === 'imports') state.imports = Boolean(value);
      else if (['group', 'from', 'to', 'alpha'].includes(id)) state[id] = String(value).slice(0, 10);
      else return;
      present();
    },
    refresh: () => present(),
    action(id) {
      if (id === 'close') this.close();
      else if (id === 'copy' && state?.series?.length) {
        const csv = ['datum;hoehe_m;quelle', ...state.series.map((entry) => `${entry.date};${entry.height.toFixed(3)};"${entry.label}"`)].join('\n');
        void globalThis.navigator?.clipboard?.writeText?.(csv).then(
          () => ctx.toast(t('Copied')),
          () => ctx.toast(t('Could not copy')),
        );
      }
    },
    pickAt,
    present,
    destroy() {
      unbindGlobe();
      clearMarker();
    },
  };
}
