import { formatNumber, msg, t } from '../i18n/index.js';
import { crsSync } from '../data/crsRegistry.js';
import { terrainDerivative } from './terrain.js';
import { createTerrainFunction } from './rasterFunction.js';
import { clipField, takeClip } from './clipAreas.js';
import { gridBboxWgs84, loadSourceGrid, refreshToolSources, sourceAbout } from './rasterSources.js';
import { createRunner, crsText, runJob } from './rasterTools.js';
import { advanced, defaultEnvironment, environmentArea, environmentFields, environmentText, numberOrNull, setEnvironment, transparencyField, validRange } from './environment.js';

/**
 * @file Ribbon ▸ Gelände ▸ Hillshade und Neigung & Exposition: aus einem
 * Höhenraster (Import, z.B. swissALTI3D über die STAC-Suche, DSM-DIFF,
 * Ergebnis oder DSM der Spezialbefliegungen) im Kartenausschnitt bzw. einer
 * gezeichneten Fläche ein neues Raster unter Temporäre Layer ›
 * Analyse-Ergebnisse (Export über das Pop-up "Export-Eigenschaften").
 * Gerechnet wird im System des Gebiets (LV95, sonst UTM). gisTools/terrain.js.
 * @module gisTools/terrainTools
 */

/** Ergebnis von Neigung & Exposition, mit verständlicher Beschreibung. */
const MODES = Object.freeze([
  { value: 'slope', label: msg('Slope in degrees (0° flat – 90° vertical)') },
  { value: 'slope-percent', label: msg('Slope in percent (100 % = 45°)') },
  { value: 'aspect', label: msg('Aspect: direction the slope faces (0° north, 90° east …)') },
]);

/** Darstellung je Ergebnis: Verlauf und fester Bereich. */
const STYLES = Object.freeze({
  hillshade: { ramp: 'gray', range: [0, 255], unit: '', measure: 'hillshade' },
  slope: { ramp: 'rdylgn', invert: true, range: [0, 60], unit: '°', measure: 'slope' },
  'slope-percent': { ramp: 'rdylgn', invert: true, range: [0, 150], unit: '%', measure: 'slope' },
  aspect: { ramp: 'aspect', range: [0, 360], unit: '°', measure: 'aspect' },
});

/**
 * @param {object} ctx Werkzeug-Kontext (gisTools/index.js)
 * @param {'hillshade'|'slope-aspect'} id
 */
export function createTerrainTool(ctx, id) {
  const hillshade = id === 'hillshade';
  let state = null;
  const runner = createRunner(() => present());

  function present() {
    if (!state) {
      ctx.annotations?.release?.(id);
      ctx.publish(id, { open: false, icon: hillshade ? 'landscape' : 'elevation', startLabel: hillshade ? t('New hillshade') : t('New slope or aspect') });
      return;
    }
    const source = state.sources.find((entry) => entry.id === state.sourceId);
    const fields = [
      {
        id: 'source',
        type: 'select',
        pick: true,
        label: t('Height raster'),
        value: state.sourceId,
        options: state.sources.map((entry) => ({ value: entry.id, label: entry.label })),
        hint: state.loading ? t('Looking for rasters in the map view …') : !state.sources.length ? t('No height raster here: import one (Add Data, STAC search) or move the map to a special flight.') : '',
      },
      clipField(ctx.annotations, { owner: id, value: state.areaId, onGone: (value) => (state.areaId = value), base: [{ value: 'view', label: t('Map view') }, { value: 'full', label: t('Whole input raster') }] }),
    ];
    if (hillshade)
      fields.push(
        { id: 'multi', type: 'check', label: t('Multidirectional (225°, 270°, 315°, 360°)'), value: state.multi },
        ...(state.multi ? [] : [{ id: 'azimuth', type: 'number', label: t('Sun azimuth (°)'), value: state.azimuth, min: 0, max: 360, step: 5 }]),
        { id: 'altitude', type: 'number', label: t('Sun altitude (°)'), value: state.altitude, min: 1, max: 90, step: 1 },
      );
    else
      fields.push({ id: 'mode', type: 'select', label: t('Result type'), value: state.mode, options: MODES.map((entry) => ({ value: entry.value, label: t(entry.label) })) });
    fields.push(
      { id: 'zFactor', type: 'number', label: t('Z factor (exaggeration)'), value: state.zFactor, min: 0.1, max: 10, step: 0.1, hint: source && source.kind !== 'grid' ? t('Calculated on the fly in the full resolution of the input raster, for any extent; the export writes every cell.') : '' },
      { id: 'name', type: 'text', label: t('Output name (temporary layer)'), value: state.name, placeholder: hillshade ? t('Hillshade') : t('Slope & aspect') },
    );
    // Erweitert (Abschnitt "Erweiterte Einstellungen").
    fields.push(
      advanced({ id: 'algorithm', type: 'select', label: t('Gradient method'), value: state.algorithm, options: [{ value: 'horn', label: t('Horn (1981): 8 neighbours, for rough terrain') }, { value: 'zevenbergen-thorne', label: t('Zevenbergen & Thorne (1987): 4 neighbours, for smooth terrain') }] }, 'horn'),
      advanced({ id: 'edges', type: 'check', label: t('Also calculate edge cells (next to NoData)'), value: state.edges }, true),
      advanced({ id: 'rangeMin', type: 'text', lazy: true, label: t('Display from'), value: state.rangeMin, placeholder: t('default values') }, ''),
      advanced({ id: 'rangeMax', type: 'text', lazy: true, label: t('Display to'), value: state.rangeMax, placeholder: t('default values') }, ''),
      transparencyField(state),
      ...environmentFields(state.env, { use: ['extent', 'validMin', 'validMax'], sources: state.sources }),
    );
    ctx.publish(id, {
      open: true,
      note: hillshade
        ? t('Shaded relief (hillshade) of a height raster: imported (e.g. swissALTI3D from the STAC search), a result or a special-flight DSM. Light from the sun azimuth and altitude, or from four directions.')
        : t('Slope (degrees or percent) or aspect (degrees from north, clockwise) of a height raster, after Horn (1981).'),
      fields,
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
    await refreshToolSources(ctx, () => state, present);
  }

  /** Rechenweg für die Metadaten beim Export. */
  const methodOf = (kind, source) =>
    [
      `${kind} · ${state.algorithm === 'horn' ? 'Horn (1981)' : 'Zevenbergen & Thorne (1987)'} · ${source.label}`,
      hillshade && `${t('Light')}: ${state.multi ? t('four directions') : `${formatNumber(Number(state.azimuth))}° / ${formatNumber(Number(state.altitude))}°`}`,
      `z = ${formatNumber(Number(state.zFactor) || 1)}`,
      !state.edges && t('without edge cells'),
      environmentText(state.env),
    ].filter(Boolean).join(' · ');

  /** Rechenangaben für terrain.js. */
  const paramsOf = (mode) => ({ mode, azimuth: Number(state.azimuth), altitude: Number(state.altitude), zFactor: Number(state.zFactor) || 1, multidirectional: hillshade && state.multi, algorithm: state.algorithm, edges: state.edges });
  /** Darstellung mit den eigenen Grenzen und der Transparenz. */
  const styleOf = (mode) => {
    const style = STYLES[mode];
    const range = [numberOrNull(state.rangeMin) ?? style.range[0], numberOrNull(state.rangeMax) ?? style.range[1]];
    return { ...style, range: range[1] > range[0] ? range : style.range, opacity: 1 - state.transparency / 100 };
  };
  /** Gebiet im System von `system` bzw. der Umgebungseinstellungen. */
  const areaOf = (full = null) => environmentArea(ctx, state.areaId, state.env, { sources: state.sources, full });

  /** Neigung & Exposition bzw. Hillshade als dynamische Raster-Funktion (COG-Eingang). */
  async function computeFunction(source, signal) {
    const job = state;
    const mode = hillshade ? 'hillshade' : job.mode;
    const input =
      source.kind === 'asset'
        ? { cog: await ctx.getCog(source.asset.href), crs: crsSync(2056), fetchImpl: ctx.fetchImpl }
        : { cog: source.source.cog, crs: source.source.crs, fetchImpl: source.source.fetchImpl };
    const area = job.areaId === 'full' && !job.env.extent.trim() ? null : await areaOf();
    const clip = area?.wgs84 ?? null;
    const ring = area?.maskRing?.map(([x, y]) => area.work.inverse(x, y)) ?? null;
    const valid = validRange(job.env)?.map((v) => (Number.isFinite(v) ? v : null)) ?? null;
    const params = { ...paramsOf(mode), valid, heights: source.kind === 'asset' || Boolean(source.heights) };
    const fn = createTerrainFunction(input, params, { clip, ring });
    const online = /^https?:/.test(source.source?.url ?? '') ? source.source.url : null;
    const recipe = { importId: source.source?.id ?? null, layerId: source.source?.layerId ?? null, href: source.kind === 'asset' ? source.asset.href : online, params, clip, ring };
    if (!fn.bbox || fn.bbox[0] >= fn.bbox[2] || fn.bbox[1] >= fn.bbox[3]) throw new Error(t('The raster has no data in this area.'));
    // Inzwischen abgebrochen oder geschlossen: kein Ergebnis mehr.
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const kind = { hillshade: t('Hillshade'), slope: t('Slope (°)'), 'slope-percent': t('Slope (%)'), aspect: t('Aspect (°)') }[mode];
    const name = job.name.trim() || `${kind} · ${(source.name || source.label.replace(/^[^·]+·\s*/, '')).slice(0, 60)}`;
    const resText = `${formatNumber(input.crs.geographic ? input.cog.pixelSize * 111_320 : input.cog.pixelSize, { maximumFractionDigits: 3 })} m`;
    ctx.addAnalysisResult({ kind: 'function', name, fn, recipe, ...styleOf(mode), info: `${kind} · ${resText} · ${t('dynamic')}`, source: source.label, dataDate: source.dataDate, method: methodOf(kind, source), origin: sourceAbout(source) });
    job.rows = [
      { label: t('Height raster'), value: source.label },
      { label: t('Cell size'), value: `${resText} (${t('input, full resolution')})` },
      { label: t('Extent'), value: job.areaId === 'full' ? t('Whole input raster') : area?.maskRing ? `${t('Clipped to')} ${area.name}` : t('Map view') },
      ...(hillshade ? [{ label: t('Light'), value: job.multi ? t('four directions') : `${formatNumber(Number(job.azimuth))}° / ${formatNumber(Number(job.altitude))}°` }] : []),
      { label: t('Reference system'), value: crsText(input.crs.epsg) },
    ];
    job.message = { kind: 'ok', text: t('"Analysis-{name}" is listed under Temporary layers; the export symbol next to it saves it (COG, GeoTIFF, PNG …).', { name }) };
    job.name = '';
  }

  async function compute() {
    const job = state;
    const source = job.sources.find((entry) => entry.id === job.sourceId);
    if (!source) return;
    await runJob(runner, present, job, (signal) => (source.kind === 'grid' ? computeGrid(source, signal) : computeFunction(source, signal)));
  }

  /** Raster im Speicher (DSM-DIFF, Ergebnis): ganz oder im Gebiet gerechnet. */
  async function computeGrid(source, signal) {
    const job = state;
    const g = source.grid;
    const area = await areaOf({ work: crsSync(g.epsg || 2056), bbox: [g.originX, g.originY - g.height * g.res, g.originX + g.width * g.res, g.originY], ring: null, wgs84: gridBboxWgs84(g) });
    if (!area?.bbox) throw new Error(t('The map view could not be determined.'));
    const mode = hillshade ? 'hillshade' : job.mode;
    const params = paramsOf(mode);
    const method = (kind) => methodOf(kind, source);
    const grid = await loadSourceGrid(ctx, source, area, {
      signal,
      onProgress: (value) => {
        job.progress = 0.9 * value;
        present();
      },
    });
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const values = terrainDerivative(grid, params);
    const kind = { hillshade: t('Hillshade'), slope: t('Slope (°)'), 'slope-percent': t('Slope (%)'), aspect: t('Aspect (°)') }[mode];
    const name = job.name.trim() || `${kind} · ${(source.name || source.label.replace(/^[^·]+·\s*/, '')).slice(0, 60)}`;
    ctx.addAnalysisResult({
      kind: 'grid',
      name,
      grid: { ...grid, values },
      ...styleOf(mode),
      info: `${kind} · ${formatNumber(grid.res)} m`,
      source: source.label,
      dataDate: source.dataDate,
      method: method(kind),
      origin: sourceAbout(source),
    });
    job.rows = [
      { label: t('Height raster'), value: source.label },
      { label: t('Cell size'), value: `${formatNumber(grid.res)} m · ${formatNumber(grid.width)} × ${formatNumber(grid.height)}` },
      ...(hillshade ? [{ label: t('Light'), value: job.multi ? t('four directions') : `${formatNumber(Number(job.azimuth))}° / ${formatNumber(Number(job.altitude))}°` }] : []),
      { label: t('Reference system'), value: crsText(grid.epsg) },
    ];
    job.message = { kind: 'ok', text: t('"Analysis-{name}" is listed under Temporary layers; the export symbol next to it saves it (COG, GeoTIFF, PNG …).', { name }) };
    job.name = '';
  }

  return {
    id,
    open() {
      state ||= { sources: [], sourceId: null, areaId: 'full', azimuth: 315, altitude: 45, multi: false, mode: 'slope', zFactor: 1, name: '', algorithm: 'horn', edges: true, rangeMin: '', rangeMax: '', transparency: 0, env: defaultEnvironment(), picked: {}, progress: null, message: null, rows: null, loading: false };
      present();
      void refresh();
    },
    close() {
      runner.cancel();
      state = null;
      present();
    },
    refresh: () => (state ? refresh() : undefined),
    get isOpen() {
      return Boolean(state);
    },
    field(field, value) {
      if (!state) return;
      if (setEnvironment(state.env, field, value)) state.message = null;
      else if (field === 'source') {
        state.sourceId = value;
        state.picked.source = value;
      } else if (field === 'algorithm') state.algorithm = value;
      else if (field === 'edges') state.edges = Boolean(value);
      else if (field === 'rangeMin' || field === 'rangeMax') state[field] = String(value).slice(0, 20);
      else if (field === 'transparency') state.transparency = Math.max(0, Math.min(95, Number(value) || 0));
      else if (field === 'area') takeClip(ctx.annotations, id, value, (next) => state && (state.areaId = next), present);
      else if (field === 'azimuth') state.azimuth = Math.max(0, Math.min(360, Number(value) || 0));
      else if (field === 'altitude') state.altitude = Math.max(1, Math.min(90, Number(value) || 45));
      else if (field === 'multi') state.multi = Boolean(value);
      else if (field === 'mode') state.mode = value;
      else if (field === 'zFactor') state.zFactor = Math.max(0.1, Math.min(10, Number(value) || 1));
      else if (field === 'name') state.name = String(value).slice(0, 120);
      present();
    },
    action(action) {
      if (action === 'compute') void compute();
      else if (action === 'cancel') runner.cancel(state);
      else if (action === 'close') this.close();
    },
    present,
  };
}
