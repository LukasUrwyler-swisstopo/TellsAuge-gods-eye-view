import { formatNumber, t } from '../i18n/index.js';

/**
 * @file Farbstufen einer Höhenänderung (DSM-DIFF): Grenzen mit Vorzeichen und
 * je Stufe eine Farbe. Vier Arten, die Grenzen zu setzen:
 * - `fixed`: feste Stufen (dsmDiffLayer.js), für vergleichbare Ergebnisse;
 * - `quantile`: gleich viel Fläche je Stufe, je Seite getrennt: liegt das
 *   Meiste zwischen −15 und −25 m, liegen dort auch die meisten Stufen;
 * - `equal`: gleiche Abstände bis zum 98. Perzentil von |Δh|;
 * - `custom`: eigene Grenzen.
 * Farben: ColorBrewer (Brewer 2003, colorbrewer2.org), hell nach dunkel.
 * @module geoprocessing/diffClasses
 */

export const FIXED_BREAKS = Object.freeze([1, 2, 3, 5, 7, 10, 20, 50]);
export const REDS = [[254, 224, 210], [252, 187, 161], [252, 146, 114], [251, 106, 74], [239, 59, 44], [203, 24, 29], [165, 15, 21], [103, 0, 13]];
export const GREENS = [[229, 245, 224], [199, 233, 192], [161, 217, 155], [116, 196, 118], [65, 171, 93], [35, 139, 69], [0, 109, 44], [0, 68, 27]];
const BLUES = [[222, 235, 247], [198, 219, 239], [158, 202, 225], [107, 174, 214], [66, 146, 198], [33, 113, 181], [8, 81, 156], [8, 48, 107]];
const PURPLES = [[239, 237, 245], [218, 218, 235], [188, 189, 220], [158, 154, 200], [128, 125, 186], [106, 81, 163], [84, 39, 143], [63, 0, 125]];
const ORANGES = [[254, 230, 206], [253, 208, 162], [253, 174, 107], [253, 141, 60], [241, 105, 19], [217, 72, 1], [166, 54, 3], [127, 39, 4]];
// Gelb → rot → violett: benachbarte Stufen unterscheiden sich auch im Farbton.
const HEAT = [[255, 237, 160], [254, 204, 92], [253, 160, 60], [252, 100, 45], [232, 40, 32], [189, 0, 38], [128, 0, 60], [70, 0, 75]];

/** Farbreihen [tiefer, höher]. */
export const DIFF_PALETTES = Object.freeze({
  'red-green': [REDS, GREENS],
  'red-blue': [REDS, BLUES],
  'heat-green': [HEAT, GREENS],
  'heat-blue': [HEAT, BLUES],
  'orange-purple': [ORANGES, PURPLES],
});
export const DIFF_METHODS = Object.freeze(['fixed', 'quantile', 'equal', 'custom']);
export const defaultSymbology = () => ({ method: 'fixed', count: 8, threshold: 1, custom: '', palette: 'red-green', invert: false, colors: {} });

/** `n` Farben gleichmässig aus einer Reihe. */
function pick(ramp, n) {
  if (n === 1) return [ramp[4]];
  return Array.from({ length: n }, (_, k) => {
    const f = (k / (n - 1)) * (ramp.length - 1);
    const i = Math.min(ramp.length - 2, Math.floor(f));
    return ramp[i].map((v, c) => Math.round(v + (ramp[i + 1][c] - v) * (f - i)));
  });
}

const niceStep = (value) => {
  const power = 10 ** Math.floor(Math.log10(Math.max(value, 1e-6)));
  return [1, 2, 5, 10].find((factor) => factor * power >= value * 0.999) * power;
};
const tidy = (value) => Number(value.toPrecision(10));

/** Beträge der Werte einer Seite ab `threshold`, sortiert (höchstens rund 500 000 davon). */
function sideOf(values, sign, threshold) {
  const step = Math.max(1, Math.floor(values.length / 500_000));
  const list = [];
  for (let i = 0; i < values.length; i += step) if (values[i] * sign >= threshold && values[i] !== 0) list.push(Math.abs(values[i]));
  return Float32Array.from(list).sort();
}

/** Beträge der Grenzen einer Seite, ab `threshold`. */
function breaksOf(sorted, method, count, threshold) {
  if (!sorted.length) return [threshold];
  const at = (share) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
  let wanted;
  if (method === 'equal') {
    const step = niceStep((at(0.98) - threshold) / count);
    wanted = Array.from({ length: count - 1 }, (_, k) => threshold + (k + 1) * step);
  } else {
    // Auf runde Werte, fein genug für die Mitte der Verteilung.
    const step = niceStep((at(0.85) - at(0.15)) / (count * 2.5) || 0.01);
    wanted = Array.from({ length: count - 1 }, (_, k) => Math.round(at((k + 1) / count) / step) * step);
  }
  return [threshold, ...new Set(wanted.map(tidy).filter((value) => value > threshold * 1.001))];
}

/** Eigene Grenzen "-20, -10, -1, 1, 10" als Zahlen, aufsteigend; null bei Unsinn. */
export function parseBreaks(text) {
  const parts = String(text ?? '').replace(/−/g, '-').split(/[;\s]+|,(?=\s|[-+])|,(?!\d*$)/).filter((part) => part.trim() !== '').map((part) => Number(part.replace(',', '.')));
  if (!parts.length || parts.length > 24 || !parts.every(Number.isFinite)) return null;
  return [...new Set(parts)].sort((a, b) => a - b);
}

const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export const rgbHex = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/**
 * Die Farbstufen: `edges` aufsteigend, `colors` je Stufe (eine mehr als
 * Grenzen; null = durchsichtig).
 * @param {object} symbology wie `defaultSymbology`
 * @param {ArrayLike<number>} values Δh des Rasters (für `quantile` und `equal`)
 * @param {{adapt?: boolean}} [options] `adapt`: seltene Seite mit weniger Stufen
 */
export function diffScheme(symbology, values = [], { adapt = false } = {}) {
  const { method, count, threshold, custom, palette, invert, colors: own } = { ...defaultSymbology(), ...symbology };
  let edges = method === 'custom' ? parseBreaks(custom) : null;
  if (!edges) {
    let lower = FIXED_BREAKS;
    let higher = FIXED_BREAKS;
    if (method === 'quantile' || method === 'equal') {
      const sides = [-1, 1].map((sign) => sideOf(values, sign, threshold));
      const total = sides[0].length + sides[1].length;
      [lower, higher] = sides.map((side) => breaksOf(side, method, adapt && side.length < total * 0.05 ? Math.min(3, count) : count, threshold));
    }
    edges = [...lower.map((v) => -v).reverse(), ...higher];
    // Ohne durchsichtigen Bereich gibt es nur eine Grenze bei 0.
    edges = [...new Set(edges.map((v) => (v === 0 ? 0 : v)))];
  }
  const [down, up] = invert ? [...(DIFF_PALETTES[palette] ?? DIFF_PALETTES['red-green'])].reverse() : (DIFF_PALETTES[palette] ?? DIFF_PALETTES['red-green']);
  // Stufen unter 0, über 0 und (falls die 0 nicht Grenze ist) die durchsichtige dazwischen.
  const below = edges.filter((edge) => edge <= 0).length;
  const above = edges.filter((edge) => edge >= 0).length;
  const colors = [...pick(down, Math.max(1, below)).slice(0, below).reverse(), ...(edges.includes(0) ? [] : [null]), ...pick(up, Math.max(1, above)).slice(0, above)];
  for (const [index, hex] of Object.entries(own ?? {})) if (Number(index) < colors.length && /^#[0-9a-f]{6}$/i.test(hex)) colors[index] = hexRgb(hex);
  return { edges, colors };
}

/** Stufe von Δh; Grenzwerte gehören zur Stufe mit dem grösseren |Δh|. */
export function classOf({ edges }, value) {
  let k = 0;
  while (k < edges.length && (edges[k] > 0 ? value >= edges[k] : value > edges[k])) k += 1;
  return k;
}
/** Farbe von Δh; null = durchsichtig oder keine Daten. */
export const schemeColor = (scheme, value) => (value !== value ? null : scheme.colors[classOf(scheme, value)]);

const signed = (value) => (value < 0 ? `−${formatNumber(-value)}` : value > 0 ? `+${formatNumber(value)}` : '0');
export const cssColor = (rgb) => (rgb ? `rgb(${rgb.join(', ')})` : 'transparent');

/** Legende der Stufen, von tief nach hoch: {color, label, blurb?}. */
export function schemeLegend({ edges, colors }) {
  return colors.map((color, k) => {
    const [low, high] = [edges[k - 1], edges[k]];
    if (color) return { color: cssColor(color), label: low === undefined ? `≤ ${signed(high)} m` : high === undefined ? `≥ ${signed(low)} m` : `${signed(low)}…${signed(high)} m` };
    const range = { low: signed(low ?? 0), high: signed(high ?? 0) };
    return { color: 'transparent', label: t('{low}…{high} m: transparent', range), blurb: t('Height differences between {low} and {high} m are not coloured.', range) };
  });
}

/** Legende als Farbstreifen: Felder und dazwischen die Grenzen (m). */
export const schemeStrip = (scheme) => ({
  cells: schemeLegend(scheme).map(({ color, label }) => ({ color, label })),
  breaks: scheme.edges.map(signed),
});

/** Stufen für die Karte der Zonenstatistik: der Verteilung der Werte angepasst. */
export function adaptedScheme(values) {
  // Kleine Änderungen (z.B. nur Dezimeter): der durchsichtige Bereich schrumpft mit.
  const sizes = Float32Array.from(sideOf(values, -1, 0)).length ? [...sideOf(values, -1, 0), ...sideOf(values, 1, 0)] : [...sideOf(values, 1, 0)];
  sizes.sort((a, b) => a - b);
  const p90 = sizes[Math.floor(0.9 * (sizes.length - 1))] ?? 1;
  const threshold = p90 >= 3 ? 1 : tidy(niceStep(Math.max(0.01, p90 / 10)));
  return diffScheme({ method: 'quantile', count: 8, threshold, palette: 'heat-green' }, values, { adapt: true });
}
