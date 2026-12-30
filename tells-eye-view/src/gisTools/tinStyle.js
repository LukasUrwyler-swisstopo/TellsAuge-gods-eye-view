import { formatNumber, msg, t } from '../i18n/index.js';
import { COLOR_RAMPS, rampCss, rampRgb } from '../data/colorRamps.js';
import { gradient } from './tinMesh.js';
import { usedNodes } from './tinEdit.js';

/**
 * @file Symbologie eines TIN wie in ArcGIS Pro: Punkte, Höhenlinien, Kanten und
 * Oberfläche, je ein- und ausschaltbar mit "Draw using", Klassierung, Farbschema
 * und Klassengrenzen. Hier stehen die Vorgaben, die Klassen und die Regler für das
 * Register "Symbology"; gezeichnet wird in tinPainter.js.
 * @module gisTools/tinStyle
 */

export const MAX_CLASSES = 32;
/** Methoden der Klassierung (`manual`: die Grenzen von Hand). */
export const CLASS_METHODS = Object.freeze({
  natural: msg('Natural breaks (Jenks)'),
  quantile: msg('Quantile (equal count)'),
  equal: msg('Equal interval'),
  defined: msg('Defined interval'),
  stddev: msg('Standard deviation'),
  manual: msg('Manual interval'),
});
const classed = (ramp, more = {}) => ({ method: 'natural', classes: 6, interval: 0, ramp, invert: false, breaks: null, colors: {}, ...more });

/** Farben der Exposition wie in ArcGIS: flach, dann im Uhrzeigersinn ab Norden. */
const ASPECTS = [
  [msg('Flat'), '#b0b0b0'],
  [msg('North'), '#ff0000'],
  [msg('Northeast'), '#ffa600'],
  [msg('East'), '#ffff00'],
  [msg('Southeast'), '#00ff00'],
  [msg('South'), '#00ffff'],
  [msg('Southwest'), '#00a6ff'],
  [msg('West'), '#0000ff'],
  [msg('Northwest'), '#ff00ff'],
];
const TAG_COLORS = ['#4e9ee6', '#f28e2b', '#59c76a', '#e15759', '#b07aa1', '#edc948', '#76d7c4', '#ff9da7', '#9c755f'];
export const MAX_TAGS = 24;

export const defaultTinStyle = () => ({
  points: { on: false, by: 'simple', color: '#1a1a1a', size: 4, elevation: classed('terrain') },
  contours: { on: false, by: 'simple', interval: 0, every: 5, color: '#8a5a2b', indexColor: '#5e3a17', width: 1, labels: true, elevation: classed('terrain') },
  edges: { on: true, by: 'type', color: '#4a4a4a', width: 0.8, soft: '#2f96e0', hard: '#e6007e', rim: '#111111' },
  surface: { on: true, by: 'elevation', color: '#c8c8c8', shade: true, elevation: classed('terrain'), slope: classed('rdylgn', { invert: true }), aspect: {}, tag: {} },
});

/** Gespeicherte Angaben über die Vorgaben legen (Projektdatei). */
export function mergeTinStyle(saved) {
  const style = defaultTinStyle();
  const lay = (target, source) => {
    for (const [key, value] of Object.entries(source ?? {})) {
      if (value && typeof value === 'object' && !Array.isArray(value) && target[key] && typeof target[key] === 'object') lay(target[key], value);
      else if (key !== '__proto__') target[key] = value;
    }
    return target;
  };
  return lay(style, saved);
}

// ── Klassen ─────────────────────────────────────────────────────────────────
/** Grenzen nach Jenks/Fisher über ein Histogramm der Werte (Fisher 1958; Jenks 1967). */
function naturalBreaks(sorted, count) {
  const bins = Math.min(400, sorted.length);
  const [min, max] = [sorted[0], sorted.at(-1)];
  const n = new Float64Array(bins + 1);
  const sum = new Float64Array(bins + 1);
  const square = new Float64Array(bins + 1);
  const top = new Float64Array(bins).fill(Number.NaN);
  const width = (max - min) / bins || 1;
  for (const v of sorted) {
    const b = Math.min(bins - 1, Math.floor((v - min) / width));
    n[b + 1] += 1;
    sum[b + 1] += v - min;
    square[b + 1] += (v - min) ** 2;
    top[b] = v;
  }
  for (let b = 1; b <= bins; b += 1) {
    n[b] += n[b - 1];
    sum[b] += sum[b - 1];
    square[b] += square[b - 1];
  }
  /** Summe der quadrierten Abweichungen in den Behältern [i, j). */
  const cost = (i, j) => {
    const m = n[j] - n[i];
    return m ? square[j] - square[i] - (sum[j] - sum[i]) ** 2 / m : 0;
  };
  let best = Float64Array.from({ length: bins + 1 }, (_, j) => cost(0, j));
  const from = [];
  for (let k = 1; k < count; k += 1) {
    const next = new Float64Array(bins + 1).fill(Infinity);
    const at = new Int32Array(bins + 1);
    for (let j = 0; j <= bins; j += 1)
      for (let i = 0; i <= j; i += 1) {
        const value = best[i] + cost(i, j);
        if (value < next[j]) [next[j], at[j]] = [value, i];
      }
    from.push(at);
    best = next;
  }
  const breaks = [];
  for (let k = count - 2, j = bins; k >= 0; k -= 1) {
    j = from[k][j];
    // Obergrenze: der grösste Wert davor.
    let b = j - 1;
    while (b >= 0 && top[b] !== top[b]) b -= 1;
    if (b >= 0) breaks.unshift(top[b]);
  }
  return breaks;
}

/**
 * Obergrenzen der Klassen, aufsteigend; die letzte ist der grösste Wert.
 * @param {Float64Array} sorted aufsteigend sortierte Werte
 */
export function classBreaks(sorted, { method, classes, interval, breaks }) {
  if (!sorted.length) return [];
  const [min, max] = [sorted[0], sorted.at(-1)];
  if (min === max) return [max];
  let inner = [];
  if (method === 'manual' && breaks?.length) inner = breaks;
  else if (method === 'equal') inner = Array.from({ length: classes - 1 }, (_, i) => min + ((max - min) * (i + 1)) / classes);
  else if (method === 'quantile') inner = Array.from({ length: classes - 1 }, (_, i) => sorted[Math.min(sorted.length - 1, Math.round((sorted.length * (i + 1)) / classes))]);
  else if (method === 'defined') {
    const step = definedInterval([min, max], interval);
    for (let v = (Math.floor(min / step) + 1) * step; v < max; v += step) inner.push(Number(v.toPrecision(12)));
  } else if (method === 'stddev') {
    const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length;
    const deviation = Math.sqrt(sorted.reduce((a, b) => a + (b - mean) ** 2, 0) / sorted.length);
    inner = [-2.5, -1.5, -0.5, 0.5, 1.5, 2.5].map((k) => mean + k * deviation);
  } else inner = naturalBreaks(sorted, classes);
  const last = method === 'manual' && breaks?.length ? Math.max(max, breaks.at(-1)) : max;
  return [...new Set([...inner.filter((v) => v >= min && v < last), last])].sort((a, b) => a - b);
}

/** "Schöner" Abstand für etwa `parts` Teile. */
export function niceInterval([min, max], parts) {
  const raw = Math.max(1e-6, max - min) / parts;
  const power = 10 ** Math.floor(Math.log10(raw));
  return Number(([1, 2, 5, 10].find((f) => f * power >= raw) * power).toPrecision(6));
}
/** Klassenbreite: die eigene, soweit nicht mehr als `MAX_CLASSES` entstehen. */
const definedInterval = (range, own) => (own > 0 ? Math.max(own, (range[1] - range[0]) / (MAX_CLASSES - 1)) : niceInterval(range, 8));

const toHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const toRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Sortierte Höhen bzw. Neigungen (höchstens etwa 200 000), einmal je Stand des TIN. */
export function tinValues(tin) {
  const cache = {};
  const sorted = (make) => Float64Array.from(make()).sort();
  return {
    get elevation() {
      return (cache.elevation ??= sorted(() => {
        const used = usedNodes(tin);
        const step = Math.max(1, Math.floor(used.length / 200_000));
        let [low, high] = [-1, -1];
        const list = [];
        for (let v = 0; v < used.length; v += 1) {
          if (!used[v]) continue;
          if (low < 0 || tin.z[v] < tin.z[low]) low = v;
          if (high < 0 || tin.z[v] > tin.z[high]) high = v;
          if (v % step === 0) list.push(tin.z[v]);
        }
        // Tiefster und höchster Wert sind immer dabei.
        return low < 0 ? [] : [...list, tin.z[low], tin.z[high]];
      }));
    },
    get slope() {
      return (cache.slope ??= sorted(() => {
        const step = Math.max(1, Math.floor(tin.inside.length / 200_000));
        const list = [];
        for (let i = 0; i < tin.inside.length; i += step) if (tin.inside[i]) list.push((Math.atan(Math.hypot(...gradient(tin, i))) * 180) / Math.PI);
        return list;
      }));
    },
    /** Vorkommende Tag-Werte, aufsteigend (höchstens `MAX_TAGS`). */
    get tags() {
      return (cache.tags ??= (() => {
        const found = new Set();
        for (let i = 0; i < tin.inside.length; i += 1) if (tin.inside[i]) found.add(tin.tag[i]);
        return [...found].sort((a, b) => a - b).slice(0, MAX_TAGS);
      })());
    },
  };
}

const numberText = (value, digits = 2) => formatNumber(value, { maximumFractionDigits: digits });

/** Klassen {upper, label, color} einer klassierten Grösse. */
export function classesOf(sorted, spec, unit = 'm') {
  const uppers = classBreaks(sorted, spec);
  return uppers.map((upper, i) => ({
    upper,
    label: `${numberText(i ? uppers[i - 1] : sorted[0])} – ${numberText(upper)} ${unit}`,
    color: spec.colors?.[i] ?? toHex(rampRgb(spec.ramp, uppers.length === 1 ? 0.5 : i / (uppers.length - 1), spec.invert)),
  }));
}
export const aspectClasses = (colors = {}) => ASPECTS.map(([label, color], i) => ({ label: t(label), color: colors[i] ?? color }));
const tagClasses = (tags, colors = {}) => tags.map((tag, i) => ({ tag, label: tag === 0 ? t('0 (no tag)') : String(tag), color: colors[tag] ?? (tag === 0 ? '#9a9a9a' : TAG_COLORS[i % TAG_COLORS.length]) }));

/** Klasse 0 … 8 der Exposition aus dem Gradienten. */
export function aspectClass(gx, gy) {
  if (Math.hypot(gx, gy) < 1e-6) return 0;
  // Gefällsrichtung, im Uhrzeigersinn ab Norden.
  const azimuth = ((Math.atan2(-gx, -gy) * 180) / Math.PI + 360) % 360;
  return (Math.round(azimuth / 45) % 8) + 1;
}

/**
 * Den Stil auf ein TIN anwenden: Klassen und Farben fertig für das Zeichnen.
 * @param {ReturnType<typeof tinValues>} values
 */
export function compileTinStyle(style, values) {
  const range = [values.elevation[0] ?? 0, values.elevation.at(-1) ?? 1];
  const byHeight = (part) => (part.by === 'elevation' ? classesOf(values.elevation, part.elevation) : null);
  const { surface, contours, points } = style;
  const surfaceClasses =
    surface.by === 'elevation'
      ? classesOf(values.elevation, surface.elevation)
      : surface.by === 'slope'
        ? classesOf(values.slope, surface.slope, '°')
        : surface.by === 'aspect'
          ? aspectClasses(surface.aspect)
          : surface.by === 'tag'
            ? tagClasses(values.tags, surface.tag)
            : null;
  const ready = (classes) => classes && { classes, uppers: classes.map(({ upper }) => upper), rgb: classes.map(({ color }) => toRgb(color)) };
  return {
    range,
    surface: { ...surface, plain: toRgb(surface.color), ...ready(surfaceClasses) },
    contours: { ...contours, step: contours.interval > 0 ? contours.interval : niceInterval(range, 25), ...ready(byHeight(contours)) },
    edges: style.edges,
    points: { ...points, ...ready(byHeight(points)) },
  };
}

/** Klasse eines Werts: die erste, deren Obergrenze ihn einschliesst. */
export function classIndex(uppers, value) {
  let [low, high] = [0, uppers.length - 1];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (value <= uppers[middle]) high = middle;
    else low = middle + 1;
  }
  return low;
}

// ── Register "Symbology" ────────────────────────────────────────────────────
export const TIN_PARTS = Object.freeze({
  points: msg('Points'),
  contours: msg('Contours'),
  edges: msg('Edges'),
  surface: msg('Surface'),
});
const DRAW_USING = {
  points: { simple: msg('Simple'), elevation: msg('Elevation') },
  contours: { simple: msg('Simple'), elevation: msg('Elevation') },
  edges: { simple: msg('Simple'), type: msg('Edge type') },
  surface: { simple: msg('Simple'), elevation: msg('Elevation'), slope: msg('Slope'), aspect: msg('Aspect'), tag: msg('Tag values') },
};
const PART_LABELS = { points: msg('Draw points'), contours: msg('Draw contours'), edges: msg('Draw edges'), surface: msg('Draw surface') };
const named = (map) => Object.entries(map).map(([value, label]) => ({ value, label: t(label) }));

/** Regler einer Klassierung mit der Tabelle der Klassengrenzen. */
function classControls(path, spec, look, ramps) {
  return [
    { param: `${path}.method`, type: 'select', label: t('Method'), value: spec.method, options: named(CLASS_METHODS) },
    ...(['natural', 'quantile', 'equal'].includes(spec.method) ? [{ param: `${path}.classes`, type: 'number', label: t('Classes'), value: spec.classes, min: 2, max: MAX_CLASSES, step: 1 }] : []),
    ...(spec.method === 'defined' ? [{ param: `${path}.interval`, type: 'number', label: t('Interval size'), value: spec.interval > 0 ? spec.interval : look.uppers.length > 2 ? Number((look.uppers[1] - look.uppers[0]).toPrecision(6)) : 0, min: 0, step: 1 }] : []),
    { param: `${path}.ramp`, type: 'select', label: t('Color scheme'), value: spec.ramp, options: ramps, preview: rampCss(spec.ramp, spec.invert) },
    { param: `${path}.invert`, type: 'check', label: t('Invert color scheme'), value: Boolean(spec.invert) },
    breaksControl(path, look, { editable: true }),
  ];
}
/** Tabelle "Class breaks": Symbol, Obergrenze (änderbar), Beschriftung. */
const breaksControl = (path, look, { editable = false } = {}) => ({
  type: 'breaks',
  param: `${path}.breaks`,
  label: editable ? t('Class breaks') : t('Classes'),
  rows: look.classes.map(({ label, color, upper, tag }, i) => ({ label, color, colorParam: `${path}.color:${tag ?? i}`, ...(editable ? { upper: Math.round(upper * 100) / 100, upperParam: `${path}.break:${i}`, fixed: i === look.classes.length - 1 } : {}) })),
});

/**
 * Die Regler eines Teils (Punkte, Höhenlinien, Kanten oder Oberfläche).
 * @param {ReturnType<typeof compileTinStyle>} look
 * @param {Array<{value: string, label: string}>} ramps wählbare Farbverläufe
 */
export function tinControls(style, look, part, ramps) {
  const own = style[part];
  const color = (key, label) => ({ param: `${part}.${key}`, type: 'color', label, value: own[key] });
  const slider = (key, label, min, max, step) => ({ param: `${part}.${key}`, type: 'slider', label, min, max, step, value: own[key], text: `${numberText(own[key], 1)} px` });
  const controls = [
    { param: `${part}.on`, type: 'check', label: t(PART_LABELS[part]), value: own.on },
    { param: `${part}.by`, type: 'select', label: t('Draw using'), value: own.by, options: named(DRAW_USING[part]) },
  ];
  if (part === 'contours') {
    controls.push(
      { param: 'contours.interval', type: 'number', label: t('Contour interval (m)'), value: look.contours.step, min: 0, step: 1, title: t('0 = automatic') },
      { param: 'contours.every', type: 'number', label: t('Every n-th line is an index contour (0 = none)'), value: own.every, min: 0, max: 20, step: 1 },
      ...(own.by === 'simple' ? [color('color', t('Line colour')), color('indexColor', t('Colour of index contours'))] : []),
      slider('width', t('Line width'), 0.5, 5, 0.5),
      { param: 'contours.labels', type: 'check', label: t('Show labels'), value: own.labels },
    );
  } else if (part === 'edges') {
    controls.push(color('color', own.by === 'type' ? t('Regular edges') : t('Line colour')));
    if (own.by === 'type') controls.push(color('soft', t('Soft edges')), color('hard', t('Hard edges')), color('rim', t('Edge of the data area')));
    controls.push(slider('width', t('Line width'), 0.4, 5, 0.2));
  } else {
    if (own.by === 'simple') controls.push(color('color', part === 'points' ? t('Point colour') : t('Colour')));
    if (part === 'points') controls.push(slider('size', t('Point size'), 1, 14, 1));
    if (part === 'surface') controls.push({ param: 'surface.shade', type: 'check', label: t('Shading (hillshade)'), value: own.shade });
  }
  if (own.by === 'elevation' || own.by === 'slope') controls.push(...classControls(`${part}.${own.by}`, own[own.by], look[part], ramps));
  else if (own.by === 'aspect' || own.by === 'tag') controls.push(breaksControl(`${part}.${own.by}`, look[part]));
  return controls;
}

const LIMITS = { classes: [2, MAX_CLASSES], width: [0.4, 5], size: [1, 14], every: [0, 20], interval: [0, 100_000] };

/**
 * Einen Regler anwenden. @returns {object} der neue Stil (der alte bleibt), oder null bei ungültigem Wert
 * @param {ReturnType<typeof compileTinStyle>} look die bisherigen Klassen (für Änderungen von Hand)
 */
export function applyTinControl(style, look, param, value) {
  const next = structuredClone(style);
  const path = param.split('.');
  const key = path.pop();
  const target = path.reduce((node, name) => node?.[name], next);
  if (!target || !path.length) return null;
  const [name, item] = key.split(':');
  if (name === 'color' && item !== undefined) {
    if (!/^#[0-9a-f]{6}$/i.test(value)) return null;
    // Exposition und Tag-Werte: die Farben stehen direkt am Teil.
    (path[1] === 'aspect' || path[1] === 'tag' ? target : (target.colors ??= {}))[item] = value.toLowerCase();
    return next;
  }
  if (name === 'break') {
    const number = Number(value);
    const uppers = look[path[0]].uppers.slice(0, -1);
    if (!Number.isFinite(number) || value === '' || !(Number(item) < uppers.length)) return null;
    uppers[Number(item)] = number;
    target.breaks = [...new Set(uppers)].sort((a, b) => a - b);
    target.method = 'manual';
    return next;
  }
  if (!(key in target)) return null;
  if (typeof target[key] === 'boolean') target[key] = value === true || value === 'true';
  else if (LIMITS[key]) {
    const number = Number(value);
    if (value === '' || !Number.isFinite(number)) return null;
    target[key] = Math.min(LIMITS[key][1], Math.max(LIMITS[key][0], ['classes', 'every'].includes(key) ? Math.round(number) : number));
  } else if (key === 'by') {
    if (!DRAW_USING[path[0]]?.[value]) return null;
    target.by = value;
    // Wer etwas wählt, will es sehen.
    target.on = true;
  } else if (key === 'method') {
    if (!CLASS_METHODS[value]) return null;
    // Von Hand beginnt mit den bisherigen Grenzen.
    target.breaks = value === 'manual' ? look[path[0]].uppers.slice(0, -1) : null;
    target.method = value;
  } else if (key === 'ramp') {
    if (!COLOR_RAMPS[value]) return null;
    target.ramp = value;
  } else if (/^#[0-9a-f]{6}$/i.test(value)) target[key] = value.toLowerCase();
  else return null;
  if (['method', 'classes', 'interval', 'ramp', 'invert'].includes(key) && target.colors) target.colors = {};
  return next;
}
