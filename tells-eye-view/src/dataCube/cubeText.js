import { formatNumber, t } from '../i18n/index.js';

import { flowSpan } from './flowRun.js';

/** @file Namen, Einheiten und Zahlen des Data Cube für Werkzeug, Register und Bericht. @module dataCube/cubeText */

/** Name der Grösse z. */
export const zName = (z) =>
  z.kind === 'height' ? t('Height') : { brightness: t('Brightness'), green: t('Share of green'), blueRed: t('Blue/red ratio'), ndvi: 'NDVI', ndwi: 'NDWI' }[z.id];
export const zUnit = (z) => (z.kind === 'height' ? 'm' : '');
const digitsOf = (z) => (z.kind === 'height' ? 2 : 3);

export const num = (value, digits = 0) => (Number.isFinite(value) ? formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '–');
const sign = (value, text) => (value > 0 ? `+${text}` : text.replace(/^-/, '−'));
export const signed = (value, digits = 2) => (Number.isFinite(value) ? sign(value, num(value, digits)) : '–');
const spaced = (text, unit) => (unit ? `${text} ${unit}` : text);
export const zText = (z, value) => spaced(num(value, digitsOf(z)), zUnit(z));
export const zChange = (z, value, error = null) => spaced(`${signed(value, digitsOf(z))}${error === null ? '' : ` ± ${num(error, digitsOf(z))}`}`, zUnit(z));
export const zRate = (z, value, error = null) => `${zChange(z, value, error)}/${t('year')}`;
export const areaText = (m2) => (m2 >= 1e5 ? `${num(m2 / 1e6, m2 >= 1e8 ? 1 : 3)} km²` : `${num(m2)} m²`);
export const percent = (share, digits = 1) => (Number.isFinite(share) ? `${num(100 * share, digits)} %` : '–');
/** Fliessgeschwindigkeit in m/Jahr. */
export const flowText = (value, error = null) => `${num(value, 1)}${error === null ? '' : ` ± ${num(error, 1)}`} m/${t('year')}`;
/** Volumen mit Unsicherheit, ab 1 Mio. m³ in Mio. m³. */
export function volumeText(m3, error = null, { plain = false } = {}) {
  const large = Math.abs(m3) >= 1e6;
  const [k, digits, unit] = large ? [1e6, 2, t('million m³')] : [1, 0, 'm³'];
  return `${plain ? num(Math.abs(m3) / k, digits) : signed(m3 / k, digits)}${error === null ? '' : ` ± ${num(error / k, digits)}`} ${unit}`;
}
/** Zeitraum zweier Zeitpunkte. */
export const spanText = (cube, { from, to }) => `${cube.epochs[from].label} – ${cube.epochs[to].label}`;

/** Dichte für die Umrechnung Volumen → Masse von Gletschern (Huss 2013). */
const ICE = Object.freeze({ mean: 850, error: 60 });
export function iceMass({ volume, volumeError }) {
  const mass = (volume * ICE.mean) / 1e9;
  return { mass, error: Math.hypot((volumeError * ICE.mean) / 1e9, (Math.abs(volume) * ICE.error) / 1e9) };
}

/** Ergebnis-Layer: Name, Einheit und Darstellung; `range` aus den Werten, wenn hier keiner steht. */
export function resultStyles(z) {
  const unit = zUnit(z);
  const perYear = unit ? `${unit}/${t('year')}` : `1/${t('year')}`;
  const height = z.kind === 'height';
  return {
    change: { label: t('Change first → last'), unit, ramp: 'rdbu', diverging: true },
    sigChange: { label: t('Change above the level of detection'), unit, ramp: 'rdbu', diverging: true },
    rate: { label: t('Mean change per year'), unit: perYear, ramp: 'rdbu', diverging: true },
    trend: { label: t('Trend (Theil-Sen)'), unit: perYear, ramp: 'rdbu', diverging: true },
    sigTrend: { label: t('Significant trend'), unit: perYear, ramp: 'rdbu', diverging: true },
    p: { label: t('p-value (Mann-Kendall)'), unit: 'p', ramp: 'viridis', invert: true, range: [0, 0.2] },
    when: { label: t('Time of the strongest change'), unit: t('year'), ramp: 'spectral' },
    std: { label: t('Standard deviation over time'), unit, ramp: 'magma' },
    range: { label: t('Range (highest − lowest)'), unit, ramp: 'magma' },
    mean: { label: t('Mean over time'), unit, ramp: height ? 'terrain' : 'gray' },
    median: { label: t('Median over time'), unit, ramp: height ? 'terrain' : 'gray' },
    count: { label: t('Number of valid time steps'), unit: 'n', ramp: 'viridis' },
  };
}

/** Zeitreihe des ganzen Gebiets: Änderung gegen den ersten Zeitpunkt mit 95-%-Bereich. */
export function areaSeries(cube) {
  const own = cube.set.common || cube.stats.cells.all === cube.stats.cells.any;
  let sum = 0;
  let square = 0;
  return cube.epochs.map((epoch, k) => {
    if (k) {
      const step = cube.intervals[k - 1];
      sum += step.mean;
      square += step.error ** 2;
    }
    // Gleiche Zellen zu jedem Zeitpunkt: direkte Differenz; sonst Summe der Zeiträume.
    const y = own ? epoch.mean - cube.epochs[0].mean : sum;
    const error = !k ? 0 : own && cube.total.error > 0 ? cube.total.error * (cube.since[k] / cube.since.at(-1)) : Math.sqrt(square);
    return { x: epoch.year, y, error, label: `${epoch.label}: ${zChange(cube.z, y, error)}` };
  });
}

/** Median der Fliessgeschwindigkeit je Zeitraum (gleiche Zellen, wenn es genug gibt), in der Mitte des Zeitraums. */
export const flowSeries = (flow) =>
  flow.pairs.map((pair) => ({ x: (flow.epochs[pair.from].year + flow.epochs[pair.to].year) / 2, y: pair.common, error: pair.error, label: `${flowSpan(flow, pair)}: ${flowText(pair.common, pair.error)}` }));

/** Hinweise, die für die Aussagekraft wichtig sind (Meldung, Bericht). */
export function cubeWarnings(cube, spreadDays) {
  const out = [];
  const share = cube.stats.cells.any ? cube.stats.cells.all / cube.stats.cells.any : 0;
  const worst = cube.epochs.reduce((a, b) => (b.cells < a.cells ? b : a));
  if (share < 0.6) out.push(t('Only {share} of the area has data at every time step; {epoch} covers the least. Without it the statement applies to a larger area; flights of the same year complement each other with the time step "Year".', { share: percent(share, 0), epoch: worst.label }));
  if (cube.z.kind === 'height' && spreadDays > 45) out.push(t('The surveys lie up to {days} days apart in the season: snow can feign height changes.', { days: num(spreadDays) }));
  if (cube.z.kind === 'height' && !cube.stable) out.push(t('Without a stable area a constant height offset between the surveys stays undetected; the accuracy is an assumption.'));
  const flat = cube.epochs.filter((epoch) => epoch.stable?.flat).map((epoch) => epoch.label);
  if (flat.length) out.push(t('Horizontal shift not determinable (stable area too flat or uniform): {epochs}.', { epochs: flat.join(', ') }));
  if (cube.stats.trend && cube.epochs.length < 5) out.push(t('With fewer than 5 time steps no trend can be significant (p < 0.05).'));
  if (cube.z.kind === 'index') out.push(imageNote());
  if (cube.flowError) out.push(flowFailure(cube.flowError));
  if (cube.flow) out.push(...flowWarnings(cube.flow));
  return out;
}

/** Was Luftbildwerte aussagen: beim Feld z und im Bericht. */
export const imageNote = () => t('Aerial images are not radiometrically calibrated: light, season and processing also change the values. They are indications, not measurements.');

/** Warum keine Fliessgeschwindigkeit herauskam. */
export const flowFailure = (error) =>
  ({
    'flow-few': () => t('Flow velocity: two surveys at least 2.5 months apart are needed.'),
    'flow-far': () => t('Flow velocity: the search distance for {epoch} is too long. Choose a highest speed of at most {speed} m/year, a larger window or surveys closer together in time.', { epoch: error.epoch, speed: num(error.speed) }),
    'flow-none': () => t('Flow velocity: no pattern was found again. Try the other source, a larger window or surveys closer together in time.'),
  })[error?.code]?.() ?? `${t('Flow velocity')}: ${error?.message ?? error}`;

/** Ungenauigkeit der Geschwindigkeit, wenn vom Flug nur das Jahr bekannt ist (± 3 Monate je Aufnahme). */
const DATE_ERROR = Math.SQRT2 * 0.25;
function flowWarnings(flow) {
  const out = [];
  if (!flow.stable) out.push(t('Flow velocity without a stable area: an offset between the surveys cannot be told apart from movement.'));
  else {
    const missing = flow.pairs.filter((pair) => !pair.shift).map((pair) => flowSpan(flow, pair));
    if (missing.length) out.push(t('Flow velocity: too little pattern in the stable area, so the assumed accuracy applies for {periods}.', { periods: missing.join(', ') }));
  }
  if (flow.share < 0.4) out.push(t('Flow velocity: the pattern was found again at only {share} of the points; snow, melt or smooth ice change it.', { share: percent(flow.share, 0) }));
  if (flow.yearOnly) out.push(t('Flow velocity: only the year of some flights is known; for one period the speed can be off by up to {share}.', { share: percent(Math.min(1, DATE_ERROR / Math.min(...flow.pairs.map((pair) => pair.years))), 0) }));
  return out;
}
