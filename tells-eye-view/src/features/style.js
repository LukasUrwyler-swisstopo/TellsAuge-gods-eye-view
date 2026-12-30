import { formatNumber, msg, t } from '../i18n/index.js';
import { rampRgb } from '../data/colorRamps.js';
import { LAYER_COLOR } from '../data/layerColor.js';
import { kindOf, measureGeometry } from './geometry.js';

/**
 * @file Symbologie der Vektor-Layer (Zeichnungen, Feature-Layer, lokale
 * Dateien): Einzelsymbol, eindeutige Werte oder abgestufte Farben, dazu die
 * Beschriftung. Ein Stil ist ein flaches Objekt; was fehlt, gilt aus
 * `DEFAULT_STYLE`. Reihenfolge: Vorgabe < Farbe der Zeichnung < Layer <
 * Klassierung < einzelnes Feature.
 * @module features/style
 */

export const DEFAULT_STYLE = Object.freeze({
  opacity: 1,
  // Polygon
  fillPattern: 'solid',
  fillColor: LAYER_COLOR,
  fillOpacity: 0.25,
  // Linie und Rand
  strokeColor: LAYER_COLOR,
  strokeOpacity: 1,
  strokeWidth: 3,
  strokeDash: 'solid',
  // Punkt
  pointShape: 'circle',
  pointColor: LAYER_COLOR,
  pointSize: 12,
  pointRotation: 0,
  pointOutlineColor: '#111111',
  pointOutlineWidth: 1.5,
  // Klassierung
  mode: 'single',
  field: '',
  ramp: 'viridis',
  invert: false,
  method: 'quantile',
  classes: 5,
  // Beschriftung
  label: false,
  labelField: '@name',
  labelSize: 13,
  labelColor: '#ffffff',
  labelBold: false,
  labelHalo: true,
  labelHaloColor: '#111111',
  labelHaloWidth: 2,
  labelPlacement: 'auto',
  labelOverlap: false,
});

export const FILL_PATTERNS = Object.freeze({ solid: msg('Solid'), none: msg('No fill'), lines: msg('Hatched'), grid: msg('Grid') });
export const DASHES = Object.freeze({ solid: msg('Solid line'), dash: msg('Dashed'), dot: msg('Dotted'), none: msg('No line') });
export const POINT_SHAPES = Object.freeze({
  circle: msg('Circle'),
  square: msg('Square'),
  triangle: msg('Triangle'),
  diamond: msg('Diamond'),
  star: msg('Star'),
  cross: msg('Cross'),
  pin: msg('Pin'),
});
export const MODES = Object.freeze({ single: msg('Single symbol'), categories: msg('Unique values'), graduated: msg('Graduated colours') });
export const METHODS = Object.freeze({ quantile: msg('Quantile (equal count)'), equal: msg('Equal interval') });
export const PLACEMENTS = Object.freeze({ auto: msg('Automatic'), centre: msg('Centred'), above: msg('Above'), below: msg('Below'), right: msg('Right') });

/** Feld-Ids mit @ sind berechnet, nicht aus den Attributen. */
export const VIRTUAL_FIELDS = Object.freeze({ '@name': msg('Name'), '@area': msg('Area (m²)'), '@length': msg('Length / perimeter (m)'), '@coordinates': msg('Coordinates') });
/** Höchstzahl eigener Klassen bei "Eindeutige Werte"; der Rest ist grau. */
export const MAX_CATEGORIES = 24;
const REST_COLOR = '#9a9a9a';
/** Gut unterscheidbare Farben (Tableau 10 / ColorBrewer Set3), dann über den Farbkreis. */
const CATEGORY_COLORS = ['#4e9ee6', '#f28e2b', '#59c76a', '#e15759', '#b07aa1', '#edc948', '#76d7c4', '#ff9da7', '#9c755f', '#bab0ac'];

const NUMBERS = Object.freeze({
  opacity: [0, 1], fillOpacity: [0, 1], strokeOpacity: [0, 1], strokeWidth: [0.5, 20], pointSize: [4, 60], pointRotation: [-180, 180],
  pointOutlineWidth: [0, 6], classes: [2, 10], labelSize: [8, 40], labelHaloWidth: [1, 6],
});
const CHOICES = Object.freeze({
  fillPattern: Object.keys(FILL_PATTERNS), strokeDash: Object.keys(DASHES), pointShape: Object.keys(POINT_SHAPES),
  mode: Object.keys(MODES), method: Object.keys(METHODS), labelPlacement: Object.keys(PLACEMENTS),
});

/** Nur bekannte Stil-Eigenschaften mit gültigen Werten. */
export function cleanStyle(patch = {}) {
  const out = {};
  for (const [key, value] of Object.entries(patch || {})) {
    if (!(key in DEFAULT_STYLE)) continue;
    if (NUMBERS[key]) {
      const n = Number(value);
      if (value !== '' && value !== null && Number.isFinite(n)) out[key] = Math.min(NUMBERS[key][1], Math.max(NUMBERS[key][0], n));
    } else if (CHOICES[key]) {
      if (CHOICES[key].includes(value)) out[key] = value;
    } else if (/Color$/.test(key)) {
      if (/^#[0-9a-f]{6}$/i.test(value)) out[key] = value.toLowerCase();
    } else if (typeof DEFAULT_STYLE[key] === 'boolean') out[key] = value === true || value === 'true';
    else out[key] = String(value ?? '').slice(0, 120);
  }
  return out;
}

/** Dieselbe Farbe für Füllung, Linie und Punkt. */
export const colorStyle = (color) => ({ fillColor: color, strokeColor: color, pointColor: color });

const hex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

/** Wert eines Felds, auch der berechneten (@name, @area, …). */
export function fieldValue(feature, field) {
  if (!field) return undefined;
  if (field === '@name') return feature.name || feature.autoLabel || '';
  if (field === '@area') return kindOf(feature.geometry) === 'polygon' ? measureGeometry(feature.geometry).area : undefined;
  if (field === '@length') return kindOf(feature.geometry) === 'point' ? undefined : measureGeometry(feature.geometry).length;
  return feature.properties?.[field];
}

/** Anzeige eines Feldwerts (Beschriftung, Legende). */
export function fieldText(feature, field) {
  if (field === '@coordinates') return '';
  const value = fieldValue(feature, field);
  if (value === undefined || value === null || value === '') return '';
  if (field === '@area') return value >= 1e6 ? `${formatNumber(value / 1e6, { maximumFractionDigits: 3 })} km²` : `${formatNumber(Math.round(value))} m²`;
  if (field === '@length') return value >= 10_000 ? `${formatNumber(value / 1000, { maximumFractionDigits: 2 })} km` : `${formatNumber(value, { maximumFractionDigits: 1 })} m`;
  return typeof value === 'number' ? formatNumber(value, { maximumFractionDigits: 3 }) : String(value).slice(0, 120);
}

const numeric = (value) => (typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN);

/**
 * Klassen einer Klassierung: `{label, color, count, test(feature)}`; leer beim
 * Einzelsymbol oder ohne passendes Feld.
 */
export function classesOf(style, features) {
  const { mode, field, ramp, invert } = style;
  if (mode === 'single' || !field) return [];
  if (mode === 'categories') {
    const counts = new Map();
    for (const feature of features) {
      const text = fieldText(feature, field);
      counts.set(text, (counts.get(text) || 0) + 1);
    }
    const values = [...counts].sort((a, b) => b[1] - a[1]);
    const kept = values.slice(0, MAX_CATEGORIES).sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
    const colorAt = (i) => CATEGORY_COLORS[i] || hslHex((i * 137.5) % 360);
    const out = kept.map(([text, count], i) => ({ key: text, label: text || t('(empty)'), color: colorAt(i), count }));
    const rest = values.slice(MAX_CATEGORIES).reduce((sum, [, count]) => sum + count, 0);
    if (rest) out.push({ key: null, label: t('Other values'), color: REST_COLOR, count: rest });
    return out;
  }
  const values = features.map((feature) => numeric(fieldValue(feature, field))).filter(Number.isFinite).sort((a, b) => a - b);
  if (!values.length) return [];
  const [min, max] = [values[0], values.at(-1)];
  const n = min === max ? 1 : style.classes;
  const limits = Array.from({ length: n + 1 }, (_, i) =>
    i === 0 ? min : i === n ? max : style.method === 'equal' ? min + ((max - min) * i) / n : values[Math.min(values.length - 1, Math.round((values.length * i) / n))],
  );
  const text = (value) => formatNumber(value, { maximumFractionDigits: Math.abs(max - min) < 10 ? 2 : 0 });
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const last = i === n - 1;
    // Gleiche Grenzen (viele gleiche Werte): die leere Klasse weglassen.
    if (!last && limits[i] === limits[i + 1]) continue;
    out.push({
      from: limits[i],
      to: limits[i + 1],
      last,
      label: `${text(limits[i])} – ${text(limits[i + 1])}`,
      color: hex(rampRgb(ramp, n === 1 ? 0.5 : i / (n - 1), invert)),
      count: values.filter((v) => v >= limits[i] && (last ? v <= limits[i + 1] : v < limits[i + 1])).length,
    });
  }
  return out;
}

function hslHex(hue) {
  const f = (n) => {
    const k = (n + hue / 30) % 12;
    return 255 * (0.6 - 0.65 * 0.4 * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return hex([f(0), f(8), f(4)]);
}

/** Klassenfarbe eines Features, oder null beim Einzelsymbol. */
export function classColor(style, classes, feature) {
  if (!classes.length) return null;
  if (style.mode === 'categories') {
    const text = fieldText(feature, style.field);
    return (classes.find((entry) => entry.key === text) || classes.find((entry) => entry.key === null))?.color ?? REST_COLOR;
  }
  const value = numeric(fieldValue(feature, style.field));
  if (!Number.isFinite(value)) return REST_COLOR;
  return classes.find((entry) => value >= entry.from && (entry.last ? value <= entry.to : value < entry.to))?.color ?? REST_COLOR;
}

/** Der wirksame Stil eines Features (nur Zeichnen; die Deckkraft des Layers ist eingerechnet). */
export function resolveStyle(layerStyle, classes, feature) {
  const color = classColor(layerStyle, classes, feature);
  const style = {
    ...DEFAULT_STYLE,
    ...layerStyle,
    ...(feature.baseColor ? colorStyle(feature.baseColor) : null),
    ...(color ? { fillColor: color, pointColor: color, ...(kindOf(feature.geometry) === 'line' ? { strokeColor: color } : null) } : null),
    ...feature.style,
  };
  return { ...style, fillOpacity: style.fillOpacity * style.opacity, strokeOpacity: style.strokeOpacity * style.opacity };
}

/** Punktsymbol als Canvas (Globus und 2D-Karte), doppelt aufgelöst; `size` in CSS-Pixeln. */
export function pointSymbol(style, documentRef = globalThis.document) {
  const ratio = 2;
  const { pointSize: size, pointOutlineWidth: outline } = style;
  const full = Math.ceil(size + outline * 2 + 2);
  const canvas = documentRef.createElement('canvas');
  canvas.width = full * ratio;
  canvas.height = full * ratio;
  const c = canvas.getContext?.('2d');
  if (!c) return { canvas, size: full };
  c.scale(ratio, ratio);
  c.translate(full / 2, full / 2);
  c.rotate((style.pointRotation * Math.PI) / 180);
  const r = size / 2;
  const poly = (points) => {
    points.forEach(([x, y], i) => (i ? c.lineTo(x * r, y * r) : c.moveTo(x * r, y * r)));
    c.closePath();
  };
  c.beginPath();
  if (style.pointShape === 'square') poly([[-0.88, -0.88], [0.88, -0.88], [0.88, 0.88], [-0.88, 0.88]]);
  else if (style.pointShape === 'triangle') poly([[0, -1], [0.95, 0.8], [-0.95, 0.8]]);
  else if (style.pointShape === 'diamond') poly([[0, -1], [0.8, 0], [0, 1], [-0.8, 0]]);
  else if (style.pointShape === 'star')
    poly(Array.from({ length: 10 }, (_, i) => [Math.sin((i * Math.PI) / 5) * (i % 2 ? 0.45 : 1), -Math.cos((i * Math.PI) / 5) * (i % 2 ? 0.45 : 1)]));
  else if (style.pointShape === 'cross') poly([[-0.3, -1], [0.3, -1], [0.3, -0.3], [1, -0.3], [1, 0.3], [0.3, 0.3], [0.3, 1], [-0.3, 1], [-0.3, 0.3], [-1, 0.3], [-1, -0.3], [-0.3, -0.3]]);
  else if (style.pointShape === 'pin') {
    c.arc(0, -r * 0.35, r * 0.6, Math.PI * 0.85, Math.PI * 0.15);
    c.lineTo(0, r);
    c.closePath();
  } else c.arc(0, 0, r, 0, Math.PI * 2);
  c.globalAlpha = style.opacity;
  c.fillStyle = style.pointColor;
  c.fill();
  if (outline > 0) {
    c.lineWidth = outline;
    c.lineJoin = 'round';
    c.strokeStyle = style.pointOutlineColor;
    c.stroke();
  }
  return { canvas, size: full };
}

/** Schlüssel der Eigenschaften, die ein Punktsymbol bestimmen. */
export const pointKey = (s) => [s.pointShape, s.pointColor, s.pointSize, s.pointRotation, s.pointOutlineColor, s.pointOutlineWidth, s.opacity].join('|');

/** Versatz (px) und Ausrichtung der Beschriftung. */
export function labelOffset(style, kind) {
  const placement = style.labelPlacement === 'auto' ? (kind === 'point' ? 'above' : 'centre') : style.labelPlacement;
  const clear = (kind === 'point' ? style.pointSize / 2 : 0) + 4;
  if (placement === 'above') return { dx: 0, dy: -(clear + style.labelSize / 2), align: 'center' };
  if (placement === 'below') return { dx: 0, dy: clear + style.labelSize / 2, align: 'center' };
  if (placement === 'right') return { dx: clear + 2, dy: 0, align: 'left' };
  return { dx: 0, dy: 0, align: 'center' };
}
export const labelFont = (style) => `${style.labelBold ? '700' : '500'} ${style.labelSize}px "Segoe UI", system-ui, sans-serif`;
