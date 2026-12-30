import { formatNumber, t } from '../i18n/index.js';
import { advanced, numberOrNull } from './environment.js';
import { areaText } from './rasterSources.js';

/**
 * @file Was die TIN-Werkzeuge (tinTool.js, rasterTinTool.js, editTinTool.js)
 * teilen: die Angaben zum VIP-Verfahren, Kennzahlen und der Name der Ergebnisse.
 * @module gisTools/tinFields
 */

export const VIP_WINDOWS = Object.freeze([3, 5, 7, 9, 11]);
export const defaultVip = () => ({ threshold: '', window: '3', degree: '1' });
export const metres = (value, digits = 2) => `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} m`;
const count = (value) => formatNumber(value, { maximumFractionDigits: 0 });

/** Schwellenwert (häufig), Fenster und Grad der Regression (nur im Pop-up). */
export const vipFields = (vip) => [
  {
    id: 'vip:threshold',
    type: 'text',
    lazy: true,
    label: t('Threshold of the VIP method (m; empty = automatic)'),
    value: vip.threshold,
    placeholder: t('automatic'),
    hint: t('A point is kept when its height differs from the height estimated by local regression by at least this much. Automatic: the most important 10 %.'),
  },
  advanced({ id: 'vip:window', type: 'select', label: t('VIP: window of the regression'), value: vip.window, options: VIP_WINDOWS.map((n) => ({ value: String(n), label: t('{n} × {n} cells', { n }) })) }, '3'),
  advanced({ id: 'vip:degree', type: 'segmented', label: t('VIP: regression surface'), value: vip.degree, options: [{ value: '1', label: t('Plane') }, { value: '2', label: t('Quadratic'), title: t('At least 5 × 5 cells') }] }, '1'),
];
/** Ein Feld `vip:…` übernehmen; false, wenn es keines ist. */
export function setVipField(vip, id, value) {
  const key = id.startsWith('vip:') ? id.slice(4) : null;
  if (!key || !(key in vip)) return false;
  vip[key] = String(value).slice(0, 20);
  // Sechs Glieder brauchen mehr als die acht Nachbarn eines 3×3-Fensters.
  if (vip.degree === '2' && vip.window === '3') {
    if (key === 'degree') vip.window = '5';
    else vip.degree = '1';
  }
  return true;
}
/** Angaben für die Rechnung (vip.js); wirft mit Text. */
export function vipOptions(vip) {
  const threshold = numberOrNull(vip.threshold);
  if (vip.threshold.trim() && !(threshold > 0)) throw new Error(t('Thresholds: numbers greater than zero, or leave the field empty.'));
  return { threshold, window: Number(vip.window), degree: Number(vip.degree) };
}
/** Das Verfahren für die Metadaten. */
export const vipText = ({ window, degree }, threshold) =>
  t('Very Important Points (Chen & Guevara 1987): local regression ({surface}, {n} × {n}), threshold {res} m', { surface: degree === 2 ? t('quadratic') : t('plane'), n: window, res: formatNumber(threshold, { maximumFractionDigits: 3 }) });

/** Angaben zum Netz für die Kennzahlen eines Werkzeugs. */
export const tinRows = (stats) => [
  { label: t('Points used'), value: count(stats.nodes) },
  { label: t('Triangles'), value: count(stats.faces) },
  { label: t('Area (plan view)'), value: areaText(stats.area) },
  { label: t('Surface (3D)'), value: areaText(stats.surface) },
  { label: t('Height range'), value: `${metres(stats.min)} – ${metres(stats.max)}` },
];
export const tinInfo = (stats) => `TIN · ${count(stats.faces)} ${t('triangles')} · ${metres(stats.min, 1)} – ${metres(stats.max, 1)}`;

/**
 * Ein TIN mit seinem Höhenraster als Ergebnis ablegen. Das Raster liegt unter dem
 * TIN und ist zuerst ausgeschaltet: beide zeigen dieselbe Oberfläche.
 */
export function addTinResult(ctx, about, { title, tin, grid = null, stats, info }) {
  const { min, max } = stats;
  if (grid) ctx.addAnalysisResult({ ...about, kind: 'grid', name: `${t('Height raster')} · ${title}`, grid, fromTin: Boolean(tin), visible: !tin, ramp: 'terrain', unit: 'm', info: `TIN · ${formatNumber(grid.res, { maximumFractionDigits: 3 })} m · ${metres(min, 1)} – ${metres(max, 1)}` });
  return tin ? ctx.addAnalysisResult({ ...about, kind: 'tin', name: title, tin, info: info ?? tinInfo(stats) }) : null;
}
