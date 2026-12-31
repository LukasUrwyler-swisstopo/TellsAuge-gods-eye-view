import { t } from '../i18n/index.js';
import { crsSync } from '../data/crsRegistry.js';
import { prjFor, textBytes } from '../export/exportFormats.js';
import { writeGeoTiffBands } from '../export/geotiff.js';
import { gdalItems, layerMetadata, mergeAbout, qmdText, resolveAbout } from '../export/layerMetadata.js';
import { epochBlock } from './cubeRun.js';
import { flowSpan } from './flowRun.js';
import { resultStyles, spanText, zName, zUnit } from './cubeText.js';
import { writeNetcdf } from './netcdf.js';

/**
 * @file Exporte des Data Cube: der ganze Würfel als NetCDF (CF-1.8) oder als
 * GeoTIFF mit einem Band je Zeitpunkt, die Reihen als CSV; je Raster eine
 * `.qmd` für QGIS.
 * @module dataCube/cubeExport
 */

const NODATA = -9999;
/** Über dieser Grösse ist eine Datei im Browser nicht mehr sinnvoll. */
const MAX_BYTES = 3e9;
const MAX_TIFF_VALUES = 120_000_000;
const ROWS = 1024;
const filled = (values) => Float32Array.from(values, (value) => (value === value ? value : NODATA));

/** Herkunft aller Zeitpunkte zusammen. */
export async function cubeAbout(cube) {
  const sources = cube.epochs.flatMap((epoch) => epoch.items.map((item) => item.about));
  const list = await Promise.all(sources.flat().slice(0, 40).map((about) => resolveAbout(about)));
  const [first, last] = [cube.epochs[0], cube.epochs.at(-1)];
  return mergeAbout({ abstract: `Data Cube · ${zName(cube.z)} · ${cube.epochs.map((epoch) => epoch.label).join(', ')}`, source: '', dataDate: { start: new Date(first.time).toISOString(), end: new Date(last.time).toISOString() }, keywords: ['Data Cube'], history: [cube.method ?? ''].filter(Boolean) }, list);
}

const boxOf = ({ originX, originY, width, height, res }) => [originX, originY - height * res, originX + width * res, originY];

async function metaOf(cube, title, facts) {
  return layerMetadata({ title, about: await cubeAbout(cube), crs: crsSync(cube.grid.epsg), box: boxOf(cube.grid), facts, kind: 'raster' });
}

function tooLarge(bytes) {
  if (bytes > MAX_BYTES) throw new Error(t('The file would be {size} GB: choose a larger cell size or fewer time steps.', { size: (bytes / 1e9).toFixed(1) }));
}

/** Fliessgeschwindigkeit als eigene Dimensionen: ein gröberes Gitter und Zeiträume statt Zeitpunkte. */
function flowVariables({ grid, epochs, pairs, u, v, speed }, crsAttributes) {
  const days = (k) => epochs[k].time / 86_400_000;
  const attributes = (long_name, units = 'm year-1') => ({ long_name, units, _FillValue: Float32Array.of(NODATA), grid_mapping: 'flow_crs' });
  const perPair = (name, key, text, units) => ({ name, type: 'float', dimensions: ['flow_time', 'flow_y', 'flow_x'], attributes: attributes(text, units), async *parts() { for (const pair of pairs) yield filled(pair[key]); } });
  const median = (name, values, text) => ({ name, type: 'float', dimensions: ['flow_y', 'flow_x'], attributes: attributes(text), async *parts() { yield filled(values); } });
  return {
    dimensions: { flow_time: pairs.length, bounds: 2, flow_y: grid.height, flow_x: grid.width },
    variables: [
      { name: 'flow_crs', type: 'int', dimensions: [], attributes: crsAttributes(grid), values: [grid.epsg] },
      { name: 'flow_time', type: 'double', dimensions: ['flow_time'], attributes: { standard_name: 'time', long_name: 'middle of the period', units: 'days since 1970-01-01 00:00:00', calendar: 'standard', bounds: 'flow_time_bounds' }, values: pairs.map(({ from, to }) => (days(from) + days(to)) / 2) },
      { name: 'flow_time_bounds', type: 'double', dimensions: ['flow_time', 'bounds'], attributes: {}, values: pairs.flatMap(({ from, to }) => [days(from), days(to)]) },
      { name: 'flow_y', type: 'double', dimensions: ['flow_y'], attributes: { standard_name: 'projection_y_coordinate', units: 'm' }, values: Float64Array.from({ length: grid.height }, (_, i) => grid.originY - (i + 0.5) * grid.res) },
      { name: 'flow_x', type: 'double', dimensions: ['flow_x'], attributes: { standard_name: 'projection_x_coordinate', units: 'm' }, values: Float64Array.from({ length: grid.width }, (_, i) => grid.originX + (i + 0.5) * grid.res) },
      perPair('flow_vx', 'u', 'horizontal surface velocity towards east'),
      perPair('flow_vy', 'v', 'horizontal surface velocity towards north'),
      perPair('flow_speed', 'speed', 'horizontal surface speed'),
      perPair('flow_correlation', 'corr', 'normalised cross-correlation of the match', '1'),
      { name: 'flow_detection_limit', type: 'double', dimensions: ['flow_time'], attributes: { long_name: 'level of detection of the speed (95 %)', units: 'm year-1' }, values: pairs.map((pair) => pair.lod) },
      median('flow_vx_median', u, 'median velocity towards east over all periods'),
      median('flow_vy_median', v, 'median velocity towards north over all periods'),
      median('flow_speed_median', speed, 'median speed over all periods'),
    ],
  };
}

/** Der Würfel als NetCDF: z(time, y, x), die Ergebnisse je Zelle und die Fliessgeschwindigkeit. */
export async function netcdfFiles(ctx, cube, name, { signal, onProgress = () => {} } = {}) {
  const { grid, epochs, layers, z } = cube;
  const cells = grid.width * grid.height;
  tooLarge(cells * 4 * (epochs.length + Object.keys(layers).length));
  const crs = crsSync(grid.epsg);
  const wkt = (await prjFor(grid.epsg, ctx.fetchImpl)) || '';
  const styles = resultStyles(z);
  const unit = zUnit(z) || '1';
  const crsAttributes = (own) => ({ long_name: crs.name, spatial_ref: wkt, crs_wkt: wkt, epsg_code: `EPSG:${own.epsg}`, GeoTransform: `${own.originX} ${own.res} 0 ${own.originY} 0 ${-own.res}` });
  const flow = cube.flow ? flowVariables(cube.flow, crsAttributes) : null;
  let done = 0;
  const total = epochs.length * Math.ceil(grid.height / ROWS);
  const blob = await writeNetcdf({
    dimensions: { time: epochs.length, y: grid.height, x: grid.width, ...flow?.dimensions },
    attributes: {
      Conventions: 'CF-1.8',
      title: name,
      institution: '',
      source: epochs.flatMap((epoch) => epoch.items.map((item) => item.label)).join('; '),
      history: `${new Date().toISOString()} Tell's Auge: Data Cube`,
      references: 'https://cfconventions.org',
      comment: cube.method ?? '',
    },
    variables: [
      { name: 'crs', type: 'int', dimensions: [], attributes: crsAttributes(grid), values: [grid.epsg] },
      { name: 'time', type: 'double', dimensions: ['time'], attributes: { standard_name: 'time', long_name: 'time of the survey', units: 'days since 1970-01-01 00:00:00', calendar: 'standard', axis: 'T' }, values: epochs.map((epoch) => epoch.time / 86_400_000) },
      { name: 'y', type: 'double', dimensions: ['y'], attributes: { standard_name: 'projection_y_coordinate', units: 'm', axis: 'Y' }, values: Float64Array.from({ length: grid.height }, (_, i) => grid.originY - (i + 0.5) * grid.res) },
      { name: 'x', type: 'double', dimensions: ['x'], attributes: { standard_name: 'projection_x_coordinate', units: 'm', axis: 'X' }, values: Float64Array.from({ length: grid.width }, (_, i) => grid.originX + (i + 0.5) * grid.res) },
      {
        name: z.kind === 'height' ? 'height' : z.id.toLowerCase(),
        type: 'float',
        dimensions: ['time', 'y', 'x'],
        attributes: { ...(z.kind === 'height' ? { standard_name: 'surface_altitude' } : {}), long_name: zName(z), units: unit, _FillValue: Float32Array.of(NODATA), grid_mapping: 'crs' },
        async *parts() {
          for (let k = 0; k < epochs.length; k += 1)
            for (let row = 0; row < grid.height; row += ROWS) {
              const block = { originX: grid.originX, originY: grid.originY - row * grid.res, width: grid.width, height: Math.min(ROWS, grid.height - row), res: grid.res, epsg: grid.epsg };
              yield filled(await epochBlock(ctx, cube, k, block, signal));
              onProgress((done += 1) / total);
            }
        },
      },
      ...Object.entries(layers).map(([id, values]) => ({
        name: `cell_${id.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`,
        type: 'float',
        dimensions: ['y', 'x'],
        attributes: { long_name: styles[id].label, units: { p: '1', when: 'year', count: '1' }[id] ?? (['rate', 'trend', 'sigTrend'].includes(id) ? (unit === '1' ? 'year-1' : 'm year-1') : unit), _FillValue: Float32Array.of(NODATA), grid_mapping: 'crs' },
        async *parts() {
          for (let row = 0; row < grid.height; row += ROWS) yield filled(values.subarray(row * grid.width, Math.min(grid.height, row + ROWS) * grid.width));
        },
      })),
      ...(flow?.variables ?? []),
    ],
  });
  const meta = await metaOf(cube, name, [`${t('Cell size')}: ${grid.res} m · ${grid.width} × ${grid.height} × ${epochs.length}`, `NoData: ${NODATA}`]);
  return [
    { name: `${name}.nc`, bytes: blob, type: 'application/x-netcdf' },
    { name: `${name}.qmd`, bytes: textBytes(qmdText(meta, `${name}.nc`)), type: 'application/xml' },
  ];
}

/** Ein Band je Zeitpunkt als Cloud Optimized GeoTIFF. */
export async function tiffFiles(ctx, cube, name, { signal } = {}) {
  const { grid, epochs } = cube;
  if (grid.width * grid.height * epochs.length > MAX_TIFF_VALUES) throw new Error(t('Too large for one GeoTIFF: use NetCDF, a larger cell size or fewer time steps.'));
  const bands = [];
  for (let k = 0; k < epochs.length; k += 1) bands.push(Float32Array.from(await epochBlock(ctx, cube, k, grid, signal)));
  const meta = await metaOf(cube, name, [`${t('Cell size')}: ${grid.res} m · ${grid.width} × ${grid.height}`, ...epochs.map((epoch, k) => `${t('Band')} ${k + 1}: ${epoch.label}`)]);
  const bytes = await writeGeoTiffBands({ bands, ...grid, cog: true, noData: NODATA, unit: zUnit(cube.z), description: epochs.map((epoch) => epoch.label), metadata: gdalItems(meta) });
  return [
    { name: `${name}.tif`, bytes, type: 'image/tiff' },
    { name: `${name}.qmd`, bytes: textBytes(qmdText(meta, `${name}.tif`)), type: 'application/xml' },
  ];
}

const cell = (value) => (typeof value === 'number' ? (Number.isFinite(value) ? String(Number(value.toFixed(4))) : '') : `"${String(value).replaceAll('"', '""')}"`);
const table = (head, rows) => [head.join(';'), ...rows.map((row) => row.map(cell).join(';'))].join('\n');

/** Zeitpunkte, Zeiträume und (wenn gewählt) die Reihe einer Zelle als CSV (Semikolon, UTF-8). */
export function cubeCsv(cube, point = null) {
  const unit = zUnit(cube.z) || '1';
  const parts = [
    table(
      ['zeitpunkt', 'jahr_dezimal', 'zellen_mit_daten', `mittel_${unit}`, `std_${unit}`, `min_${unit}`, `max_${unit}`, ...(cube.set.threshold === null ? [] : ['flaeche_ab_schwelle_m2']), ...(cube.stable ? [`korrektur_${unit}`, 'lagekorrektur_e_m', 'lagekorrektur_n_m'] : [])],
      cube.epochs.map((e) => [e.label, e.year, e.cells, e.mean, e.std, e.min, e.max, ...(cube.set.threshold === null ? [] : [e.above]), ...(cube.stable ? [0 - e.stable.bias, 0 - (e.stable.shift?.[0] ?? 0), 0 - (e.stable.shift?.[1] ?? 0)] : [])]),
    ),
    table(
      ['zeitraum', 'jahre', 'flaeche_m2', `aenderung_${unit}`, 'unsicherheit_95', 'aenderung_pro_jahr', 'volumen_m3', 'volumen_unsicherheit_95_m3', 'gewinn_m3', 'verlust_m3', 'nachweisgrenze_95', 'flaeche_ueber_nachweisgrenze_m2'],
      [...cube.intervals, cube.total].map((p) => [spanText(cube, p), p.years, p.area, p.mean, p.error, p.rate, ...(cube.z.kind === 'height' ? [p.volume, p.volumeError, p.up, p.down] : ['', '', '', '']), p.lod, p.sigArea]),
    ),
  ];
  if (cube.stats.bands.length) parts.push(table(['hoehenstufe_von_m', 'hoehenstufe_bis_m', 'flaeche_m2', 'aenderung_m'], cube.stats.bands.map((b) => [b.from, b.to, b.n * cube.grid.res ** 2, b.mean])));
  if (cube.flow)
    parts.push(
      table(
        ['fliessen_zeitraum', 'jahre', 'geschwindigkeit_median_m_a', 'median_gleiche_zellen_m_a', 'unsicherheit_95_m_a', 'p95_m_a', 'max_m_a', 'nachweisgrenze_95_m_a', 'anteil_gefunden', 'versatz_e_m', 'versatz_n_m'],
        cube.flow.pairs.map((pair) => [flowSpan(cube.flow, pair), pair.years, pair.median, pair.common, pair.error, pair.high, pair.max, pair.lod, pair.share, pair.shift?.dx ?? '', pair.shift?.dy ?? '']),
      ),
    );
  if (point) parts.push(`# E ${point.x} / N ${point.y}\n${table(['zeitpunkt', 'jahr_dezimal', `wert_${unit}`], cube.epochs.map((e, k) => [e.label, e.year, point.values[k]]))}`);
  return `\uFEFF${parts.join('\n\n')}\n`;
}
