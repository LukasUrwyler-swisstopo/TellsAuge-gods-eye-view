import { t } from '../i18n/index.js';
import { changeClasses, cubeReportPdf } from '../dataCube/cubeReport.js';
import { css, lineChartSvg } from '../dataCube/cubeCharts.js';
import { coarsen } from '../dataCube/cubeModel.js';
import { num, signed } from '../dataCube/cubeText.js';
import { rampRgb } from '../data/colorRamps.js';
import { overlay } from '../simulation/simulationReport.js';
import { boxRing } from '../simulation/slideModel.js';
import { zonalMap } from './zonalReport.js';

/**
 * @file Berichte der Werkzeuge aus formTool.js, aufgebaut wie die übrigen:
 * Zusammenfassung, Grundlagen, Methode mit Quellen, Kennzahlen, Diagramme,
 * Tabellen und Karten. Nummern der Abbildungen und Tabellen vergibt
 * `toolReport`. Pop-up: ZonalReportDialog.vue; PDF und CSV aus derselben Beschreibung.
 * @module gisTools/toolReport
 */

/** Fachliche Quellen, je einmal. */
export const SOURCES = Object.freeze({
  nuth: 'Nuth, C. & Kääb, A. (2011): Co-registration and bias corrections of satellite elevation data sets for quantifying glacier thickness change. The Cryosphere 5, 271–290.',
  hoehle: 'Höhle, J. & Höhle, M. (2009): Accuracy assessment of digital elevation models by means of robust statistical methods. ISPRS Journal of Photogrammetry and Remote Sensing 64, 398–406.',
  rolstad: 'Rolstad, C., Haug, T. & Denby, B. (2009): Spatially integrated geodetic glacier mass balance and its uncertainty based on geostatistical analysis. Journal of Glaciology 55(192), 666–680.',
  hugonnet: 'Hugonnet, R. et al. (2022): Uncertainty analysis of digital elevation models by spatial inference from stable terrain. IEEE JSTARS 15, 6456–6472.',
  wheaton: 'Wheaton, J. M., Brasington, J., Darby, S. E. & Sear, D. A. (2010): Accounting for uncertainty in DEMs from repeat topographic surveys: improved sediment budgets. Earth Surface Processes and Landforms 35, 136–156.',
  huss: 'Huss, M. (2013): Density assumptions for converting geodetic glacier volume change to mass change. The Cryosphere 7, 877–887.',
  mcnabb: 'McNabb, R., Nuth, C., Kääb, A. & Girod, L. (2019): Sensitivity of glacier volume change estimation to DEM void interpolation. The Cryosphere 13, 895–910.',
  asprs: 'ASPRS (2023): Positional Accuracy Standards for Digital Geospatial Data, Edition 2.',
  iso: 'ISO 19157-1:2023 Geographic information — Data quality.',
  lague: 'Lague, D., Brodu, N. & Leroux, J. (2013): Accurate 3D comparison of complex topography with terrestrial laser scanner: Application to the Rangitikei canyon (N-Z). ISPRS Journal of Photogrammetry and Remote Sensing 82, 10–26.',
});

const NEUTRAL_AREA = 1500;

/**
 * Ein Raster als Kartenbild mit Legende. `edges`: Klassengrenzen, `colors`: eine Farbe mehr.
 * Grosse Raster werden gemittelt. Null ohne Canvas oder ausserhalb von LV95.
 */
function gridOverlay(grid, edges, colors, unit, note, digits) {
  if (grid.epsg && grid.epsg !== 2056) return null;
  const k = Math.max(1, Math.ceil(Math.max(grid.width, grid.height) / NEUTRAL_AREA));
  const values = coarsen(grid.values, grid.width, grid.height, k);
  const classOf = (value) => edges.reduce((n, edge) => n + (value > edge ? 1 : 0), 0);
  const labels = [`< ${digits(edges[0])}`, ...edges.slice(1).map((edge, i) => `${digits(edges[i])} … ${digits(edge)}`), `> ${digits(edges.at(-1))}`];
  return overlay(
    { originX: grid.originX, originY: grid.originY, width: Math.ceil(grid.width / k), height: Math.ceil(grid.height / k), res: grid.res * k },
    values,
    (value) => colors[classOf(value)],
    { cells: colors.map((color, i) => ({ color: css(color), label: `${labels[i]}${unit}` })), breaks: edges.map(digits) },
    note,
  );
}

/** Höhenänderung als Karte: rot tiefer, blau höher, grau unter der Nachweisgrenze. */
export function changeOverlay(grid, lod, note = t('Red: lower, blue: higher, grey: below the level of detection.')) {
  const sample = [];
  const step = Math.max(1, Math.floor(grid.values.length / 20_000));
  for (let i = 0; i < grid.values.length; i += step) if (grid.values[i] === grid.values[i]) sample.push(Math.abs(grid.values[i]));
  if (!sample.length) return null;
  sample.sort((a, b) => a - b);
  const span = Math.max(sample[Math.floor(0.98 * (sample.length - 1))], lod * 2, 0.1);
  const { edges, colors } = changeClasses(span, Math.max(lod, 0.01));
  return gridOverlay(grid, edges, colors, ' m', note, (value) => signed(value, Math.abs(value) < 1 ? 2 : Math.abs(value) < 10 ? 1 : 0));
}

/** Ein anderes Raster (Wassertiefe, Abfluss …) in gleichmässigen Klassen. */
export function rampOverlay(grid, edges, ramp, unit, note) {
  const colors = Array.from({ length: edges.length + 1 }, (_, i) => rampRgb(ramp, i / edges.length).map(Math.round));
  return gridOverlay(grid, edges, colors, unit, note, (value) => num(value, Math.abs(value) < 10 ? 1 : 0));
}

/** Rechteck eines Rasters als Ring. */
export const gridRing = ({ originX, originY, width, height, res }) => boxRing([originX, originY - height * res, originX + width * res, originY]);

/**
 * @param {object} report
 * @param {string} report.title
 * @param {string[]} report.summary
 * @param {{label: string, value: string}[]} report.base Datengrundlage und Annahmen
 * @param {string[]} report.method
 * @param {string[]} report.sources
 * @param {{title: string, rows: object[]}[]} report.figures
 * @param {{title: string, note?: string, chart: object}[]} [report.charts] `chart` wie in cubeCharts.js
 * @param {{title: string, head: string[], rows: string[][]}[]} [report.tables]
 * @param {{diff: object|null, text: string}[]} [report.pictures] nur in LV95
 * @param {number[][]|null} [report.polygon] LV95
 */
export function toolReport({ title, summary, base, method, sources, figures, charts = [], tables = [], pictures = [], polygon = null, areaName = '' }) {
  let [figNo, tabNo] = [0, 0];
  const fig = (text) => `${t('Fig. {n}', { n: (figNo += 1) })} ${text}`;
  const tab = (text) => `${t('Tab. {n}', { n: (tabNo += 1) })} ${text}`;
  return {
    title,
    meta: `Tell's Auge · ${new Date().toLocaleString('de-CH')}`,
    summary: summary.filter(Boolean).join(' '),
    base: base.filter(Boolean),
    method: method.filter(Boolean),
    source: sources.filter(Boolean).join(' · '),
    captions: { base: tab(t('Data basis and assumptions')), figures: tab(t('Key figures')) },
    figures,
    charts: charts.filter((entry) => entry?.chart.lines.some((line) => line.points.length)).map(({ title: text, note = '', chart }) => ({ caption: fig(text), note, chart, svg: lineChartSvg(chart, { width: 460, height: 230, ink: '#3c444e', grid: '#dde1e6' }) })),
    tables: tables.filter((entry) => entry?.rows.length).map(({ title: text, head, rows }) => ({ caption: tab(text), head, rows })),
    classes: [],
    polygon,
    areaName,
    maps: polygon ? pictures.filter((entry) => entry?.diff).map(({ diff, text }) => ({ diff, caption: fig(text), map: zonalMap(polygon, { diff, name: areaName }) })) : [],
  };
}

export const reportPdf = (report) => cubeReportPdf(report);

/** Alle Zahlen eines Berichts als CSV (Semikolon). */
export function reportCsv(report) {
  const line = (cells) => cells.map((cell) => `"${String(cell ?? '').replaceAll('"', '""')}"`).join(';');
  return [
    line([report.title]),
    ...report.base.map((row) => line([row.label, row.value])),
    '',
    ...report.figures.flatMap((group) => [line([group.title]), ...group.rows.map((row) => line([row.label, row.value]))]),
    ...report.tables.flatMap((table) => ['', line([table.caption]), line(table.head), ...table.rows.map(line)]),
  ].join('\n');
}
