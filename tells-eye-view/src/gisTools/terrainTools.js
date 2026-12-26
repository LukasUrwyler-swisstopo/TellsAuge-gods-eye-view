import { formatNumber, msg, t } from '../i18n/index.js';
import { crsSync } from '../data/crsRegistry.js';
import { terrainDerivative } from './terrain.js';
import { createTerrainFunction } from './rasterFunction.js';
import { drawnAreas, gridBboxWgs84, loadSourceGrid, refreshToolSources, sourceAbout, toolArea } from './rasterSources.js';
import { crsText } from './rasterTools.js';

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
  let controller = null;

  function present() {
    if (!state) {
      ctx.publish(id, { open: false, icon: hillshade ? 'landscape' : 'filter_hdr', startLabel: hillshade ? t('New hillshade') : t('New slope or aspect') });
      return;
    }
    const areas = drawnAreas(ctx.annotations?.list?.() || []);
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
      {
        id: 'area',
        type: 'select',
        label: t('Polygon / map view'),
        value: state.areaId,
        options: [{ value: 'full', label: t('Whole input raster') }, { value: 'view', label: t('Map view') }, ...areas.map((area) => ({ value: area.id, label: `${t('Drawn area')}: ${area.name}` }))],
      },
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
    ctx.publish(id, {
      open: true,
      note: hillshade
        ? t('Shaded relief (hillshade) of a height raster: imported (e.g. swissALTI3D from the STAC search), a result or a special-flight DSM. Light from the sun azimuth and altitude, or from four directions.')
        : t('Slope (degrees or percent) or aspect (degrees from north, clockwise) of a height raster, after Horn (1981).'),
      fields,
      busy: Boolean(controller),
      progress: state.progress,
      message: state.message,
      rows: state.rows,
      actions: [
        { id: 'close', label: t('Close') },
        ...(controller ? [{ id: 'cancel', label: t('Cancel') }] : []),
        { id: 'compute', label: t('Calculate'), primary: true, disabled: Boolean(controller) || !source },
      ],
    });
  }

  async function refresh() {
    await refreshToolSources(ctx, () => state, present);
  }

  /** Rechenweg für die Metadaten beim Export. */
  const methodOf = (kind, source) =>
    [
      `${kind} · Horn (1981) · ${source.label}`,
      hillshade && `${t('Light')}: ${state.multi ? t('four directions') : `${formatNumber(Number(state.azimuth))}° / ${formatNumber(Number(state.altitude))}°`}`,
      `z = ${formatNumber(Number(state.zFactor) || 1)}`,
    ].filter(Boolean).join(' · ');

  /** Neigung & Exposition bzw. Hillshade als dynamische Raster-Funktion (COG-Eingang). */
  async function computeFunction(source) {
    const mode = hillshade ? 'hillshade' : state.mode;
    const input =
      source.kind === 'asset'
        ? { cog: await ctx.getCog(source.asset.href), crs: crsSync(2056), fetchImpl: ctx.fetchImpl }
        : { cog: source.source.cog, crs: source.source.crs, fetchImpl: source.source.fetchImpl };
    const clip = state.areaId === 'full' ? null : toolArea(ctx, state.areaId)?.wgs84 ?? null;
    const fn = createTerrainFunction(input, { mode, azimuth: Number(state.azimuth), altitude: Number(state.altitude), zFactor: Number(state.zFactor) || 1, multidirectional: hillshade && state.multi }, { clip });
    if (!fn.bbox || fn.bbox[0] >= fn.bbox[2] || fn.bbox[1] >= fn.bbox[3]) throw new Error(t('The raster has no data in this area.'));
    const kind = { hillshade: t('Hillshade'), slope: t('Slope (°)'), 'slope-percent': t('Slope (%)'), aspect: t('Aspect (°)') }[mode];
    const name = state.name.trim() || `${kind} · ${source.label.replace(/^[^·]+·\s*/, '').slice(0, 60)}`;
    const resText = `${formatNumber(input.crs.geographic ? input.cog.pixelSize * 111_320 : input.cog.pixelSize, { maximumFractionDigits: 3 })} m`;
    ctx.addAnalysisResult({ kind: 'function', name, fn, ...STYLES[mode], info: `${kind} · ${resText} · ${t('dynamic')}`, source: source.label, dataDate: source.dataDate, method: methodOf(kind, source), origin: sourceAbout(source) });
    state.rows = [
      { label: t('Height raster'), value: source.label },
      { label: t('Cell size'), value: `${resText} (${t('input, full resolution')})` },
      { label: t('Extent'), value: state.areaId === 'full' ? t('Whole input raster') : t('Map view or drawn area') },
      ...(hillshade ? [{ label: t('Light'), value: state.multi ? t('four directions') : `${formatNumber(Number(state.azimuth))}° / ${formatNumber(Number(state.altitude))}°` }] : []),
      { label: t('Reference system'), value: crsText(input.crs.epsg) },
    ];
    state.message = { kind: 'ok', text: t('"{name}" is listed under Temporary layers › Analysis results; the export symbol next to it saves it (COG, GeoTIFF, PNG …).', { name }) };
    state.name = '';
  }

  async function compute() {
    const source = state.sources.find((entry) => entry.id === state.sourceId);
    if (!source) return;
    if (source.kind !== 'grid') {
      try {
        state.message = null;
        await computeFunction(source);
      } catch (error) {
        state.message = { kind: 'error', text: error?.message || String(error) };
      }
      present();
      return;
    }
    // Raster im Speicher (DSM-DIFF, Ergebnis): ganz oder im Gebiet gerechnet.
    const area =
      state.areaId === 'full'
        ? (() => {
            const g = source.grid;
            return { work: crsSync(g.epsg || 2056), bbox: [g.originX, g.originY - g.height * g.res, g.originX + g.width * g.res, g.originY], ring: null, wgs84: gridBboxWgs84(g) };
          })()
        : toolArea(ctx, state.areaId);
    if (!area?.bbox) return;
    controller?.abort();
    controller = new AbortController();
    const own = controller;
    state.rows = null;
    state.progress = 0;
    state.message = { kind: 'info', text: t('Reading the height raster …') };
    present();
    try {
      const grid = await loadSourceGrid(ctx, source, area, {
        signal: own.signal,
        onProgress: (value) => {
          state.progress = 0.9 * value;
          present();
        },
      });
      const mode = hillshade ? 'hillshade' : state.mode;
      const values = terrainDerivative(grid, { mode, azimuth: Number(state.azimuth), altitude: Number(state.altitude), zFactor: Number(state.zFactor) || 1, multidirectional: hillshade && state.multi });
      const kind = { hillshade: t('Hillshade'), slope: t('Slope (°)'), 'slope-percent': t('Slope (%)'), aspect: t('Aspect (°)') }[mode];
      const name = state.name.trim() || `${kind} · ${source.label.replace(/^[^·]+·\s*/, '').slice(0, 60)}`;
      const style = STYLES[mode];
      ctx.addAnalysisResult({
        kind: 'grid',
        name,
        grid: { ...grid, values },
        ...style,
        info: `${kind} · ${formatNumber(grid.res)} m`,
        source: source.label,
        dataDate: source.dataDate,
        method: methodOf(kind, source),
        origin: sourceAbout(source),
      });
      state.rows = [
        { label: t('Height raster'), value: source.label },
        { label: t('Cells'), value: `${formatNumber(grid.width)} × ${formatNumber(grid.height)} · ${formatNumber(grid.res)} m` },
        ...(hillshade ? [{ label: t('Light'), value: state.multi ? t('four directions') : `${formatNumber(Number(state.azimuth))}° / ${formatNumber(Number(state.altitude))}°` }] : []),
        { label: t('Reference system'), value: crsText(grid.epsg) },
      ];
      state.message = { kind: 'ok', text: t('"{name}" is listed under Temporary layers › Analysis results; the export symbol next to it saves it (COG, GeoTIFF, PNG …).', { name }) };
      state.name = '';
    } catch (error) {
      if (error?.name !== 'AbortError') state.message = { kind: 'error', text: error?.message || String(error) };
    } finally {
      if (controller === own) controller = null;
      state.progress = null;
      present();
    }
  }

  return {
    id,
    open() {
      state ||= { sources: [], sourceId: null, areaId: 'full', azimuth: 315, altitude: 45, multi: false, mode: 'slope', zFactor: 1, name: '', progress: null, message: null, rows: null, loading: false };
      present();
      void refresh();
    },
    close() {
      controller?.abort();
      controller = null;
      state = null;
      present();
    },
    refresh: () => (state ? refresh() : undefined),
    get isOpen() {
      return Boolean(state);
    },
    field(field, value) {
      if (!state) return;
      if (field === 'source') state.sourceId = value;
      else if (field === 'area') state.areaId = value;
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
      else if (action === 'cancel') {
        controller?.abort();
        controller = null;
        present();
      } else if (action === 'close') this.close();
    },
    present,
  };
}
