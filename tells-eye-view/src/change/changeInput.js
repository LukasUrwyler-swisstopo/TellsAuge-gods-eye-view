import { t } from '../i18n/index.js';
import { formatDataDate } from '../data/dataDate.js';
import { diffStatistics } from '../geoprocessing/dsmDiff.js';
import { areaText, num, percent, signed } from '../dataCube/cubeText.js';
import { diffRecord } from '../gisTools/rasterTools.js';
import { sourceAbout } from '../gisTools/rasterSources.js';

/**
 * @file Was die Werkzeuge im Thema "Change" gemeinsam haben: zwei Höhenmodelle
 * oder ein fertiges DSM-DIFF als Eingang, die Wahl des stabilen Geländes, die
 * Differenz (auf Wunsch nach einer Co-Registrierung) und Sätze für den Bericht.
 * @module change/changeInput
 */

/** Höchstens so viele Zellen je Rechnung: grösser heisst gröbere Zellen. */
export const MAX_CHANGE_CELLS = 16_000_000;

const aboutOf = (entry) => [sourceAbout(entry)].flat()[0] ?? {};
/** Aufnahmedatum einer Quelle als Zeit (ms), oder NaN. */
export const timeOf = (entry) => Date.parse((entry?.dataDate ?? aboutOf(entry).dataDate)?.start ?? '');
export const dateText = (entry) => formatDataDate(entry?.dataDate ?? aboutOf(entry).dataDate) || t('date unknown');
const YEAR_MS = 365.25 * 86_400_000;
/** Jahre zwischen zwei Quellen, oder null. */
export function yearsBetween(newer, older) {
  const years = (timeOf(newer) - timeOf(older)) / YEAR_MS;
  return Number.isFinite(years) && years > 0 ? years : null;
}

const single = (entry) => !entry.difference && entry.bands === 1;
/** Zwei Modelle derselben Reihe: zuerst ein älteres aus demselben Gebiet, dann irgendein älteres. */
function olderThan(list, newer) {
  const time = timeOf(newer);
  const before = list.filter((entry) => !entry.national && timeOf(entry) < time);
  return before.find((entry) => newer?.asset && entry.asset?.area === newer.asset.area) ?? before[0] ?? list.find((entry) => !entry.national) ?? list[0];
}
const NEWER = () => ({ id: 'aId', label: t('Newer height model (after)'), title: t('First height model. The second one is subtracted from it, so usually the newer state.'), filter: single, start: (list) => list.find((entry) => !entry.national) ?? list[0], hint: (entry) => (entry ? `${t('Recorded')}: ${dateText(entry)}` : '') });
const OLDER = () => ({
  id: 'bId',
  label: t('Older height model (before)'),
  title: t('Second height model, usually the older state.'),
  filter: single,
  start: (list, taken) => olderThan(list, taken[0]),
  hint: (entry) => (entry ? `${t('Recorded')}: ${dateText(entry)}` : ''),
});
export const pairRasters = () => [NEWER(), OLDER()];

/** Auswahlfelder: ein Paar oder ein DSM-DIFF (`v.input`). */
export const changeRasters = (v) => (v.input === 'diff' ? [{ id: 'diffId', label: 'DSM-DIFF', title: t('Height difference of this session (newer minus older).'), filter: (entry) => entry.difference }] : pairRasters());
export const inputField = (v) => ({
  id: 'input',
  type: 'segmented',
  label: t('Input'),
  title: t('Two height models: the difference is calculated here. DSM-DIFF: an existing result from the Contents Pane.'),
  value: v.input,
  options: [{ value: 'pair', label: t('Two height models') }, { value: 'diff', label: 'DSM-DIFF' }],
});

/** Zeitfolge verkehrt? Warnung am ersten Feld. */
export const orderWarning = (form) => (timeOf(form.source('aId')) < timeOf(form.source('bId')) ? t('The model above is older than the one below: swap them, otherwise loss and gain are reversed.') : '');

const ALIGN = () => [
  { value: 'none', label: t('No') },
  { value: 'height', label: t('Height only') },
  { value: 'full', label: t('Position and height') },
];
/** Vor der Differenz das ältere Modell auf das neuere legen. */
export const alignField = (v) => ({
  id: 'align',
  type: 'segmented',
  label: t('Co-register first'),
  title: t('Moves the older model onto the newer one on stable terrain before subtracting (Nuth & Kääb 2011). Removes offsets that would otherwise look like change.'),
  value: v.align,
  options: ALIGN(),
});

/**
 * Stabiles Gelände: `modes` aus 'auto' (alles, Ausreisser fallen weg), 'outside'
 * (ausserhalb des ausgewerteten Polygons) und 'polygon' (eigene Fläche).
 */
export function stableFields(form, modes, { hint = '' } = {}) {
  const { v } = form;
  const labels = { auto: t('Automatic (outliers are ignored)'), outside: t('Everything outside the polygon'), polygon: t('Inside a polygon of its own'), except: t('Everything except a polygon') };
  return [
    {
      id: 'stable',
      type: 'select',
      label: t('Stable terrain'),
      title: t('Where nothing has changed, e.g. rock, roads or meadows. There the difference should be zero; what remains shows the offset and the accuracy.'),
      value: v.stable,
      options: modes.map((value) => ({ value, label: labels[value] })),
      hint,
    },
    ...(v.stable === 'polygon' || v.stable === 'except'
      ? [form.area('stableArea', { label: v.stable === 'polygon' ? t('Polygon with stable terrain') : t('Polygon with change (is left out)'), drawLabel: t('Draw polygon …'), base: [{ value: '', label: t('Choose a polygon …') }] })]
      : []),
  ];
}
/** Der Auftrag an den Worker: {mode, ring}. */
export function stableJob(job, work, outline = null) {
  if (job.v.stable === 'outside') return { mode: 'outside', ring: outline };
  if (job.v.stable === 'auto') return { mode: 'auto', ring: null };
  return { mode: job.v.stable === 'except' ? 'outside' : 'polygon', ring: job.ring('stableArea', work) };
}
export const stableMissing = (form) => (['polygon', 'except'].includes(form.v.stable) && !form.polygon('stableArea') ? t('Next: choose or draw the polygon for the stable terrain.') : null);

/**
 * Die Höhendifferenz eines Laufs: geladen oder gerechnet.
 * `around`: Anteil der Ausdehnung, um den das Gebiet für stabiles Gelände wächst.
 * @returns {Promise<{dh, older, found, area, frame, newer, base, coarser, res}>}
 */
export async function loadDifference(job, { around = 0, most = MAX_CHANGE_CELLS, stable = null } = {}) {
  const pair = job.v.input !== 'diff';
  const of = pair ? ['aId', 'bId'] : ['diffId'];
  const area = await job.area({ of });
  const [x0, y0, x1, y1] = area.bbox;
  const pad = around ? Math.max(300, around * Math.max(x1 - x0, y1 - y0)) : 0;
  // Der Rand ausserhalb des Polygons gehört zum stabilen Gelände: nicht zuschneiden.
  const frame = pad ? { ...area, ring: null, maskRing: null, bbox: [x0 - pad, y0 - pad, x1 + pad, y1 + pad] } : area;
  const { res, native, coarser } = await job.resolution(frame, of, most);
  if (!pair) {
    const [dh] = await job.grids(frame, of, res, 0, 0.4);
    const record = job.source('diffId');
    return { dh, older: null, found: null, area, frame, res, native, coarser, newer: null, base: null, label: record.label };
  }
  const [newer, older] = await job.grids(frame, of, res, 0, 0.4);
  const { epsg } = newer;
  const result = await job.work('difference', { newer, older, stable: stable ? stable(area) : { mode: 'auto' }, align: job.v.align ?? 'none' }, 0.4, 0.6, t('Calculating the height difference …'));
  return { ...result, dh: { ...result.dh, epsg }, older: { ...result.older, epsg }, area, frame, res, native, coarser, newer: job.source('aId'), base: job.source('bId'), label: `${job.source('aId').label} − ${job.source('bId').label}` };
}

/** Eine Differenz in den Layer "DSM-DIFF" legen. */
export function addDifference(ctx, { dh, newer, base }, name, opacity = 1) {
  const blank = { flightId: '', date: '', groupLabel: '', href: '', area: '', srs: '' };
  return ctx.addDsmDiff({ grid: dh, stats: diffStatistics(dh.values, dh.res), a: newer ? diffRecord(newer) : blank, b: base ? diffRecord(base) : blank, origin: [newer, base].filter(Boolean).map(sourceAbout) }, { name, opacity });
}

export const shiftText = ({ dx, dy, dz }) => `E ${signed(dx)} m · N ${signed(dy)} m · H ${signed(dz)} m`;

/** Zeilen für Kennzahlen und Bericht. */
export const pairBase = ({ newer, base, label, res, native, coarser, dh, found }) => [
  ...(newer ? [{ label: t('After'), value: `${newer.label} (${dateText(newer)})` }, { label: t('Before'), value: `${base.label} (${dateText(base)})` }] : [{ label: t('Input'), value: label }]),
  { label: t('Cell size'), value: `${num(res, res < 1 ? 2 : 1)} m${coarser ? ` (${t('input {res} m; coarser, because the area is large', { res: num(native, 2) })})` : ''}` },
  { label: t('Reference system'), value: !dh.epsg || dh.epsg === 2056 ? 'LV95 (EPSG:2056)' : `EPSG:${dh.epsg}` },
  ...(found ? [{ label: t('Older model moved by'), value: shiftText(found) }] : []),
];

/** Angaben über das stabile Gelände. */
export const errorRows = (error, stableArea = null) => [
  { label: t('Offset on stable terrain (median)'), value: `${signed(error.bias)} m` },
  { label: t('Spread on stable terrain (NMAD, 1 σ)'), value: `${num(error.sigma, 2)} m` },
  { label: t('Level of detection per cell (95 %)'), value: `${num(1.96 * error.sigma, 2)} m` },
  { label: t('Errors are alike up to'), value: `${num(Math.max(...error.model.parts.map((part) => part.range)))} m` },
  ...(stableArea ? [{ label: t('Stable terrain used'), value: areaText(stableArea) }] : []),
];

/** Variogramm als Diagramm: Punkte gemessen, Linie Modell. */
export const variogramChart = (error, covariance) => ({
  title: t('How far errors are alike (variogram)'),
  note: t('Points: measured on stable terrain. Line: fitted model. Where the line becomes flat, errors are independent.'),
  chart: {
    lines: [
      { points: error.points.map(({ lag, gamma }) => ({ x: lag, y: gamma, label: `${num(lag)} m` })), color: [31, 111, 181], dots: true, width: 0 },
      { points: Array.from({ length: 60 }, (_, i) => ((i + 0.5) / 60) * (error.points.at(-1)?.lag ?? 1)).map((x) => ({ x, y: error.model.variance - covariance(error.model, x) })), color: [214, 110, 20] },
    ],
    x: { label: t('Distance (m)') },
    y: { label: `${t('Semivariance')} (m²)`, zero: true },
  },
});

export { areaText, num, percent, signed };
