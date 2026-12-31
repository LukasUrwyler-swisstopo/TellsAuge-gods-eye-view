import { t } from '../i18n/index.js';
import { areaText, num, percent } from '../dataCube/cubeText.js';
import { intersectBbox } from '../geoprocessing/dsmDiff.js';
import { advanced, fullArea, numberOrNull, validRange } from './environment.js';
import { cellField, createFormTool } from './formTool.js';
import { CALC_FUNCTIONS, compileCalc } from './rasterCalc.js';
import { maskGrid, sourceAbout } from './rasterSources.js';
import { crsText } from './rasterTools.js';
import { REFRACTION } from './viewshed.js';

/**
 * @file Ribbon ▸ DEM: Rasterrechner (rasterCalc.js), Sichtbarkeit (viewshed.js),
 * Fliesswege und Einzugsgebiet (hydrology.js).
 * @module gisTools/surfaceTools
 */

const nameOf = (source) => (source.name || source.label.replace(/^[^·]+·\s*/, '')).slice(0, 60);
const inTemporary = (name) => t('"Analysis-{name}" is listed under Temporary layers; the export symbol next to it saves it (COG, GeoTIFF, PNG …).', { name });
const cellRow = (grid) => ({ label: t('Cell size'), value: `${num(grid.res, 2)} m · ${num(grid.width)} × ${num(grid.height)}` });

// ── Rasterrechner ───────────────────────────────────────────────────────────
const LETTERS = ['A', 'B', 'C', 'D'];
const TEMPLATES = () => [
  ['A - B', t('Difference A − B')],
  ['(A + B) / 2', t('Mean of A and B')],
  ['max(A, B)', t('The higher of the two')],
  ['coalesce(A, B)', t('A, gaps filled with B')],
  ['if(A > 2500, A, nodata)', t('Only heights above 2,500 m')],
  ['if(abs(A - B) > 0.5, A - B, 0)', t('Difference above 0.5 m, otherwise 0')],
  ['A >= 1500 and A < 2000', t('Yes (1) / no (0): height between 1,500 and 2,000 m')],
];
/** Gerechnetes Mittel und Grenzen, NaN ausgelassen. */
function summary(values) {
  let [n, sum, min, max] = [0, 0, Infinity, -Infinity];
  for (const v of values) {
    if (v !== v) continue;
    n += 1;
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { n, min, max, mean: sum / n };
}
function compiled(expression) {
  try {
    return { ...compileCalc(expression), error: '' };
  } catch (error) {
    return { letters: [], error: error.message };
  }
}

export const createRasterCalcTool = (ctx) =>
  createFormTool(ctx, {
    id: 'raster-calc',
    icon: 'calculate',
    startLabel: () => t('New raster calculation'),
    note: () => t('Calculates a new raster from up to four rasters, cell by cell, with a formula. The rasters are called A, B, C and D in the formula; different cell sizes and coordinate systems are matched to A.'),
    values: () => ({ template: 'A - B', expression: 'A - B', colors: 'auto', unit: 'm', resolution: 'auto' }),
    noRaster: () => t('No raster in the map view (its extent must be visible, at least in part).'),
    rasters: (v) => LETTERS.map((letter, i) => ({ id: letter, label: `${t('Raster')} ${letter}`, title: t('Is called {letter} in the formula.', { letter }), none: i ? t('not used') : null, start: (list) => (!i || compiled(v.expression).letters.includes(letter) ? list[0] : null) })).filter((entry, i) => i < 2 || compiled(v.expression).letters.includes(entry.id) || v[LETTERS[i - 1]]),
    env: ['extent', 'epsg', 'resampling', 'validMin', 'validMax'],
    placeholder: (v) => v.expression || t('Raster calculation'),
    changed(form, id) {
      if (id === 'template' && form.v.template) form.v.expression = form.v.template;
      if (id === 'expression') form.v.template = '';
    },
    fields: (form) => {
      const { v } = form;
      const { error, letters } = compiled(v.expression);
      const lacking = letters.filter((letter) => !form.source(letter));
      return [
        { id: 'template', type: 'select', label: t('Example formulas'), title: t('Finished formulas; the chosen one is written into the field below and can be changed there.'), value: v.template, options: [{ value: '', label: t('own formula') }, ...TEMPLATES().map(([value, label]) => ({ value, label: `${label}: ${value}` }))] },
        {
          id: 'expression',
          type: 'text',
          label: t('Formula'),
          title: `${t('Operators')}: + − * / % ^ < <= > >= == != and or not\n${t('Functions')}: ${Object.keys(CALC_FUNCTIONS).join(', ')}\n${t('Constants')}: pi, nodata`,
          value: v.expression,
          placeholder: 'A - B',
          warning: error || (lacking.length ? t('Choose a raster for {letters}.', { letters: lacking.join(', ') }) : ''),
          hint: t('Comparisons give 1 (yes) or 0 (no). Empty cells stay empty; "coalesce" and "isnodata" can fill them.'),
        },
        form.clip(t('Overlap of the rasters')),
        { id: 'unit', type: 'text', lazy: true, maxLength: 12, label: t('Unit of the result'), value: v.unit, placeholder: t('none', { context: 'unit' }) },
        { id: 'colors', type: 'select', label: t('Colours'), value: v.colors, options: [{ value: 'auto', label: t('Automatic') }, { value: 'terrain', label: t('Heights') }, { value: 'viridis', label: t('Low to high') }, { value: 'rdbu', label: t('Negative red, positive blue') }, { value: 'gray', label: t('Grey') }] },
        cellField(v),
      ];
    },
    missing(form) {
      const { error, letters } = compiled(form.v.expression);
      return error || !letters.length || letters.some((letter) => !form.source(letter)) ? t('Next: type a formula with the chosen rasters.') : null;
    },
    async run(job) {
      const { letters } = compileCalc(job.v.expression);
      const area = await job.area({ of: letters });
      const { res, coarser } = await job.resolution(area, letters, 40_000_000);
      const grids = await job.grids(area, letters, res, 0, 0.7);
      const { originX, originY, width, height, epsg } = grids[0];
      const rasters = Object.fromEntries(letters.map((letter, i) => [letter, grids[i].values]));
      const grid = await job.work('calc', { expression: job.v.expression, rasters, frame: { originX, originY, width, height, res }, epsg }, 0.7, 1, t('Calculating …'));
      const stats = summary(grid.values);
      if (!stats.n) throw new Error(t('The formula gives no value in this area: check the formula and the overlap of the rasters.'));
      const symmetric = stats.min < 0 && stats.max > 0;
      const ramp = job.v.colors === 'auto' ? (symmetric ? 'rdbu' : 'viridis') : job.v.colors;
      const top = Math.max(Math.abs(stats.min), Math.abs(stats.max));
      const name = job.v.name.trim() || job.v.expression.trim();
      const sources = letters.map((letter) => `${letter} = ${job.source(letter).label}`).join(' · ');
      job.ctx.addAnalysisResult({ kind: 'grid', name, grid, ramp, ...(ramp === 'rdbu' ? { range: [-top, top] } : {}), unit: job.v.unit || ' ', info: `${job.v.expression} · ${num(res, 2)} m`, source: sources, origin: letters.map((letter) => sourceAbout(job.source(letter))).flat(), method: [`${t('Raster calculator')}: ${job.v.expression} · ${sources}`, job.environment()].filter(Boolean).join(' · '), opacity: job.opacity });
      const unit = job.v.unit ? ` ${job.v.unit}` : '';
      return {
        rows: [{ label: t('Formula'), value: job.v.expression }, ...letters.map((letter) => ({ label: letter, value: job.source(letter).label })), { label: 'Min / Max', value: `${num(stats.min, 3)} / ${num(stats.max, 3)}${unit}` }, { label: t('Mean'), value: `${num(stats.mean, 3)}${unit}` }, cellRow(grid), { label: t('Reference system'), value: crsText(epsg) }],
        kind: coarser ? 'warn' : 'ok',
        text: `${inTemporary(name)}${coarser ? ` ${t('Calculated with {res} m cells, because the area is large. A smaller polygon gives finer cells.', { res: num(res, 1) })}` : ''}`,
      };
    },
  });

// ── Sichtbarkeit ────────────────────────────────────────────────────────────
export const createViewshedTool = (ctx) =>
  createFormTool(ctx, {
    id: 'viewshed',
    icon: 'visibility',
    startLabel: () => t('New viewshed'),
    note: () => t('Shows what can be seen from one or more points: places behind a ridge, trees or houses stay empty. With several points each cell shows from how many of them it is visible, e.g. for cameras, antennas or a viewpoint.'),
    values: () => ({ observers: '', height: 1.7, target: 0, radius: 5000, curvature: true, from: '', to: '', area: 'radius', resolution: 'auto' }),
    rasters: [{ id: 'source', label: t('Height raster'), title: t('A surface model (DSM) contains houses and trees that block the view; a terrain model does not.') }],
    usesLayers: true,
    env: ['validMin', 'validMax'],
    placeholder: () => t('Viewshed'),
    fields: (form) => [
      form.points('observers', { label: t('Viewpoints'), title: t('Draw one or more points, or choose points of a layer from the Contents Pane.') }),
      { id: 'height', type: 'number', label: t('Height of the eye above the raster (m)'), title: t('1.7 m = standing person. Camera on a mast: height of the mast.'), value: form.v.height, min: 0, max: 10_000, step: 0.1 },
      { id: 'target', type: 'number', label: t('Height of the target above the raster (m)'), title: t('0 = is the ground visible? 20 = is the top of a 20 m high mast visible?'), value: form.v.target, min: 0, max: 10_000, step: 1 },
      { id: 'radius', type: 'number', label: t('Greatest distance (m)'), value: form.v.radius, min: 10, max: 100_000, step: 500 },
      form.area('area', { label: t('Clipping polygon (optional)'), base: [{ value: 'radius', label: t('Circle around the points') }] }),
      advanced({ id: 'from', type: 'text', lazy: true, label: t('Direction from (°)'), title: t('Limits the view to a sector, clockwise from north, e.g. from 45 to 135 for a camera looking east.'), value: form.v.from, placeholder: t('all round') }, ''),
      advanced({ id: 'to', type: 'text', lazy: true, label: t('Direction to (°)'), value: form.v.to, placeholder: t('all round') }, ''),
      advanced({ id: 'curvature', type: 'check', label: t('Earth curvature and refraction'), title: t('Lowers distant places: 0.7 m at 3 km, 6.8 m at 10 km (refraction coefficient 0.13).'), value: form.v.curvature }, true),
      cellField(form.v),
    ],
    missing: (form) => (form.v.observers ? null : t('Next: draw or choose the viewpoints.')),
    async run(job) {
      const source = job.source();
      const { work, bbox } = await fullArea(job.ctx, source);
      const places = job.places('observers').map(({ name, lonLat }) => ({ name, at: work.forward(...lonLat) }));
      if (!places.length) throw new Error(t('The chosen points no longer exist.'));
      const { radius } = job.v;
      const xs = places.map(({ at }) => at[0]);
      const ys = places.map(({ at }) => at[1]);
      const box = intersectBbox(bbox, [Math.min(...xs) - radius, Math.min(...ys) - radius, Math.max(...xs) + radius, Math.max(...ys) + radius]);
      if (!box) throw new Error(t('The viewpoints lie outside the raster.'));
      const ring = job.ring('area', work);
      const area = { work, bbox: box, ring: null, maskRing: null, resampling: 'bilinear', anchor: null, valid: validRange(job.env) };
      const { res, coarser } = await job.resolution(area, ['source'], 16_000_000);
      const [grid] = await job.grids(area, ['source'], res, 0, 0.5);
      const [from, to] = [numberOrNull(job.v.from), numberOrNull(job.v.to)];
      const azimuth = from !== null && to !== null ? [from, to] : null;
      const result = await job.work('visible', { grid, observers: places.map(({ at }) => ({ x: at[0], y: at[1] })), options: { observer: job.v.height, target: job.v.target, radius, azimuth, curvature: job.v.curvature } }, 0.5, 1, t('Calculating the lines of sight …'));
      const good = result.results.filter(Boolean);
      if (!good.length) throw new Error(t('The raster has no height at the viewpoints.'));
      const several = places.length > 1;
      const { grid: count } = result;
      // Unsichtbares bleibt leer: Die Karte darunter ist dort zu sehen.
      const [visible, tested] = [result.any, result.tested];
      for (let i = 0; i < count.values.length; i += 1) if (count.values[i] === 0) count.values[i] = Number.NaN;
      if (ring) maskGrid(count, { maskRing: ring });
      const name = job.v.name.trim() || `${t('Viewshed')} · ${several ? t('{n} points', { n: places.length }) : places[0].name}`;
      job.ctx.addAnalysisResult({ kind: 'grid', name, grid: count, ramp: 'viridis', range: several ? [0, places.length] : [0, 1.2], unit: several ? t('viewpoints') : ' ', info: `${t('Viewshed')} · ${num(radius)} m`, source: source.label, dataDate: source.dataDate, origin: sourceAbout(source), method: `${t('Viewshed')} (Franklin & Ray 1994, R2) · ${t('eye')} ${job.v.height} m · ${t('target')} ${job.v.target} m · r ${num(radius)} m${job.v.curvature ? ` · k ${REFRACTION}` : ''}`, opacity: job.opacity });
      const cell = res * res;
      const lost = places.length - good.length;
      return {
        rows: [
          { label: t('Visible'), value: `${areaText(visible * cell)} (${percent(visible / tested)})` },
          { label: t('Tested'), value: areaText(tested * cell) },
          ...(several ? result.results.map((entry, i) => ({ label: places[i].name, value: entry ? `${areaText(entry.seen * cell)} · ${t('eye')} ${num(entry.eye, 1)} m` : t('no height') })) : [{ label: t('Height of the eye'), value: `${num(good[0].eye, 1)} m` }]),
          cellRow(count),
          { label: t('Reference system'), value: crsText(count.epsg) },
        ],
        kind: lost || coarser ? 'warn' : 'ok',
        text: `${inTemporary(name)}${lost ? ` ${t('{n} points lie outside the raster.', { n: lost })}` : ''}${coarser ? ` ${t('Calculated with {res} m cells, because the area is large. A smaller distance gives finer cells.', { res: num(res, 1) })}` : ''}`,
      };
    },
  });

// ── Fliesswege und Einzugsgebiet ────────────────────────────────────────────
export const createFlowTool = (ctx) =>
  createFormTool(ctx, {
    id: 'flow',
    icon: 'water',
    startLabel: () => t('New flow paths'),
    note: () => t('Finds where water flows on the surface: streams with their order (Strahler) and, for a point on a stream, the area that drains there. Sinks are filled first (Barnes et al. 2014), then each cell drains to its steepest neighbour (D8).'),
    values: () => ({ area: 'view', outlets: '', snap: 25, least: 1, accumulation: false, resolution: 'auto' }),
    rasters: [
      {
        id: 'source',
        label: t('Height raster'),
        title: t('Best a terrain model without trees and houses, e.g. swissALTI3D.'),
        start: (list) => list.find((entry) => /alti3d|dtm|dgm|dhm/i.test(entry.label)) ?? list[0],
        hint: (entry) => (entry && !/alti3d|dtm|dgm|dhm/i.test(entry.label) ? t('In a surface model trees, bridges and houses dam the water. Better: swissALTI3D or a result of "Ground filter".') : ''),
      },
    ],
    usesLayers: true,
    env: ['extent', 'epsg', 'validMin', 'validMax'],
    placeholder: () => t('Flow paths'),
    fields: (form) => [
      form.clip(),
      form.points('outlets', { label: t('Outlet of the catchment (optional)'), title: t('A point on a stream, e.g. a bridge or a gauge. The area that drains there is outlined.'), none: t('none: all streams of the area') }),
      ...(form.v.outlets ? [{ id: 'snap', type: 'number', label: t('Snap the outlet to the stream within (m)'), title: t('A point beside the stream would only give a tiny catchment. It is moved to the largest stream within this distance.'), value: form.v.snap, min: 0, max: 1000, step: 5 }] : []),
      { id: 'least', type: 'number', label: t('A stream begins from (ha)'), title: t('Catchment from which a flow path is drawn. Small = many small channels, large = only the main streams. 1 ha = 10,000 m².'), value: form.v.least, min: 0.001, max: 100_000, step: 0.5 },
      { id: 'accumulation', type: 'check', label: t('Also add the catchment size of each cell as a raster'), value: form.v.accumulation },
      cellField(form.v),
    ],
    async run(job) {
      const source = job.source();
      const area = await job.area();
      const { res, coarser } = await job.resolution(area, ['source'], 9_000_000);
      const [grid] = await job.grids(area, ['source'], res, 0, 0.4);
      const { work } = area;
      const places = job.v.outlets ? job.places('outlets') : [];
      const result = await job.work('water', { grid, least: job.v.least * 10_000, outlets: places.map(({ lonLat }) => work.forward(...lonLat)), snap: job.v.snap, accumulation: job.v.accumulation }, 0.4, 1, t('Following the water …'));
      const wgs = ([x, y]) => work.inverse(x, y);
      const basins = result.basins.map((basin, i) => basin && { ...basin, name: places[i].name }).filter(Boolean);
      if (places.length && !basins.length) throw new Error(t('The outlet lies outside the raster.'));
      const base = job.v.name.trim() || `${t('Flow paths')} · ${nameOf(source)}`;
      const names = { order: t('Order'), length: `${t('Length')}_m`, area: `${t('Catchment')}_ha` };
      if (result.lines.length)
        job.ctx.addFeatureLayer({
          name: base,
          geometry: 'line',
          fields: [{ name: names.order, type: 'short' }, { name: names.length, type: 'double' }, { name: names.area, type: 'double' }],
          features: result.lines.map((line, i) => ({ name: `${t('Stream')} ${i + 1}`, geometry: { type: 'LineString', coordinates: line.points.map(wgs) }, style: { strokeWidth: Math.min(8, 1 + 0.9 * line.order) }, properties: { [names.order]: line.order, [names.length]: Number(line.length.toFixed(1)), [names.area]: Number((line.area / 10_000).toFixed(3)) } })),
        });
      const fields = { area: `${t('Area')}_ha`, low: 'Hmin_m', high: 'Hmax_m', mean: 'Hmean_m' };
      if (basins.length)
        job.ctx.addFeatureLayer({
          name: `${t('Catchment')} · ${base}`,
          geometry: 'polygon',
          fields: Object.values(fields).map((name) => ({ name, type: 'double' })),
          style: { fillOpacity: 0.15, strokeWidth: 2 },
          features: basins.map((basin) => ({ name: `${t('Catchment')} ${basin.name}`, geometry: { type: 'Polygon', coordinates: basin.rings.map((ring) => [...ring, ring[0]].map(wgs)) }, properties: { [fields.area]: Number((basin.area / 10_000).toFixed(3)), [fields.low]: Number(basin.low.toFixed(1)), [fields.high]: Number(basin.high.toFixed(1)), [fields.mean]: Number(basin.mean.toFixed(1)) } })),
        });
      if (result.accumulation) job.ctx.addAnalysisResult({ kind: 'grid', name: `${t('Catchment size')} · ${base}`, grid: result.accumulation, ramp: 'viridis', unit: 'log₁₀ m²', info: `D8 · ${num(res, 2)} m`, source: source.label, dataDate: source.dataDate, origin: sourceAbout(source), method: t('Flow accumulation (D8) after filling sinks (Priority-Flood); value: decimal logarithm of the area in m².'), opacity: job.opacity });
      const length = result.lines.reduce((sum, line) => sum + line.length, 0);
      const cut = basins.some((basin) => basin.atEdge);
      return {
        rows: [
          { label: t('Streams'), value: `${num(result.lines.length)} · ${num(length / 1000, 2)} km` },
          { label: t('Highest order (Strahler)'), value: num(Math.max(0, ...result.lines.map((line) => line.order))) },
          ...basins.map((basin) => ({ label: `${t('Catchment')} ${basin.name}`, value: `${areaText(basin.area)} · ${num(basin.low)} – ${num(basin.high)} m` })),
          { label: t('Filled sinks'), value: `${num(result.sinks)} ${t('cells')} · ${t('deepest')} ${num(result.deepest, 1)} m` },
          cellRow(grid),
          { label: t('Reference system'), value: crsText(area.work.epsg) },
        ],
        kind: cut || coarser || !result.lines.length ? 'warn' : 'ok',
        text: [
          result.lines.length ? t('"{name}" is in the Contents Pane, with order, length and catchment in the attribute table.', { name: base }) : t('No stream with this catchment in the area: choose a smaller value.'),
          cut ? t('The catchment reaches the edge of the calculated area: it is larger in reality. Choose a larger area.') : '',
          coarser ? t('Calculated with {res} m cells, because the area is large. A smaller polygon gives finer cells.', { res: num(res, 1) }) : '',
        ].filter(Boolean).join(' '),
      };
    },
  });
