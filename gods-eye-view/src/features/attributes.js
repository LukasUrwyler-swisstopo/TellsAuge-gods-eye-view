import { formatNumber, msg, t } from '../i18n/index.js';
import { parseNumber } from '../coordinates/coordinateInput.js';

/**
 * @file Attributfelder der Vektor-Layer: Feldtypen (wie in ArcGIS/QGIS), das
 * Prüfen und Umwandeln von Werten und die Feldstatistik. Rein, ohne Oberfläche.
 * @module features/attributes
 */

/** Feldtypen in der Reihenfolge der Auswahl. */
export const FIELD_TYPES = Object.freeze({
  text: { label: msg('Text'), note: msg('Any characters, up to the given length.') },
  short: { label: msg('Short integer (16 bit)'), note: msg('Whole numbers from −32,768 to 32,767.'), min: -32768, max: 32767, integer: true },
  long: { label: msg('Long integer (32 bit)'), note: msg('Whole numbers from −2,147,483,648 to 2,147,483,647.'), min: -2147483648, max: 2147483647, integer: true },
  bigint: { label: msg('Big integer (64 bit)'), note: msg('Very large whole numbers, exact up to ±9,007,199,254,740,991.'), min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER, integer: true },
  float: { label: msg('Float (32 bit)'), note: msg('Decimal numbers with about 7 significant digits.') },
  double: { label: msg('Double (64 bit)'), note: msg('Decimal numbers with about 15 significant digits: the right choice for coordinates, areas and measured values.') },
  numeric: { label: msg('Numeric (fixed decimals)'), note: msg('Decimal numbers with a fixed number of digits and decimals, e.g. for amounts.') },
  date: { label: msg('Date'), note: msg('A date, entered as 2026-12-26 or 26.12.2026.') },
  boolean: { label: msg('Yes / no'), note: msg('Only yes or no.') },
});
export const isNumberType = (type) => ['short', 'long', 'bigint', 'float', 'double', 'numeric'].includes(type);
export const isEmpty = (value) => value === null || value === undefined || value === '' || (typeof value === 'number' && !Number.isFinite(value));

const clamp = (value, min, max, fallback) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && value !== '' && value !== null && value !== undefined ? Math.min(max, Math.max(min, n)) : fallback;
};
/** Eine vollständige, gültige Felddefinition. */
export function cleanField(def = {}) {
  const type = def.type in FIELD_TYPES ? def.type : 'text';
  if (type === 'text') return { type, length: clamp(def.length, 1, 10_000, 255) };
  if (type !== 'numeric') return { type };
  const precision = clamp(def.precision, 1, 15, 10);
  return { type, precision, scale: Math.min(precision, clamp(def.scale, 0, 15, 2)) };
}
export function typeText(def) {
  if (def.type === 'numeric') return `${t('Numeric (fixed decimals)')} ${def.precision}, ${def.scale}`;
  return def.type === 'text' && def.length ? `${t('Text')} (${def.length})` : t(FIELD_TYPES[def.type].label);
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
function parseDate(raw) {
  const text = String(raw).trim();
  const swiss = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text);
  const iso = swiss ? `${swiss[3]}-${swiss[2].padStart(2, '0')}-${swiss[1].padStart(2, '0')}` : text.slice(0, 10);
  if (!ISO.test(iso)) return null;
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

/** Der Typ eines Felds ohne Definition (Dateien), aus seinen Werten. */
export function inferField(values) {
  const list = values.filter((value) => !isEmpty(value));
  if (!list.length) return { type: 'text', length: 255 };
  if (list.every((value) => typeof value === 'number')) {
    const { min, max } = FIELD_TYPES.long;
    if (!list.every(Number.isInteger)) return { type: 'double' };
    return { type: list.every((value) => value >= min && value <= max) ? 'long' : 'double' };
  }
  if (list.every((value) => typeof value === 'boolean')) return { type: 'boolean' };
  if (list.every((value) => typeof value === 'string' && ISO.test(value) && parseDate(value))) return { type: 'date' };
  // Ohne Längengrenze: eine Datei kennt keine, und Werte sollen nicht abgelehnt werden.
  return { type: 'text', length: 10_000 };
}

/** Zahl wie in der Schweiz geschrieben, oder mit Exponent (1e-7). */
const numberOf = (text) => (/^[+-]?\d*\.?\d+e[+-]?\d+$/i.test(text) ? Number(text) : (parseNumber(text) ?? Number.NaN));
const good = (value) => ({ ok: true, value });
const bad = (error) => ({ ok: false, value: null, error });

/**
 * Einen Wert für ein Feld prüfen und umwandeln. `round`: Kommazahlen für ganze
 * Zahlen runden (Feld berechnen); von Hand eingetippt sind sie ein Fehler.
 * @returns {{ok: boolean, value: *, error?: string}}
 */
export function coerce(def, raw, { round = false } = {}) {
  if (isEmpty(raw) || (typeof raw === 'string' && !raw.trim())) return good(null);
  if (isNumberType(def.type)) {
    const spec = FIELD_TYPES[def.type];
    let n = typeof raw === 'number' ? raw : typeof raw === 'boolean' ? Number(raw) : numberOf(String(raw).trim());
    if (!Number.isFinite(n)) return bad(t('"{value}" is not a number.', { value: String(raw).slice(0, 40) }));
    if (spec.integer) {
      if (!Number.isInteger(n) && !round) return bad(t('This field takes whole numbers only.'));
      n = Math.round(n);
      if (n < spec.min || n > spec.max) return bad(t('Out of range: {min} to {max}.', { min: formatNumber(spec.min), max: formatNumber(spec.max) }));
    } else if (def.type === 'float') n = Number(Math.fround(n).toPrecision(7));
    else if (def.type === 'numeric') {
      n = Number(n.toFixed(def.scale));
      if (Math.abs(n) >= 10 ** (def.precision - def.scale)) return bad(t('Too many digits: at most {count} before the decimal point.', { count: def.precision - def.scale }));
    }
    return Number.isFinite(n) ? good(n === 0 ? 0 : n) : bad(t('The number is too large for this field.'));
  }
  if (def.type === 'date') {
    const date = parseDate(raw);
    return date ? good(date) : bad(t('Not a date: use 2026-12-26 or 26.12.2026.'));
  }
  if (def.type === 'boolean') {
    if (typeof raw === 'boolean') return good(raw);
    const text = String(raw).trim().toLowerCase();
    if (['true', 'yes', 'ja', 'wahr', '1'].includes(text)) return good(true);
    if (['false', 'no', 'nein', 'falsch', '0'].includes(text)) return good(false);
    return bad(t('Only yes or no is possible here.'));
  }
  const text = String(raw);
  return text.length > def.length ? bad(t('Too long: at most {count} characters.', { count: formatNumber(def.length) })) : good(text);
}

/** Fehler eines Feldnamens, sonst ''. `others`: die übrigen Namen des Layers. */
export function fieldNameError(name, others = []) {
  const text = String(name ?? '').trim();
  if (!text) return t('Enter a field name.');
  if (text.length > 60) return t('Too long: at most {count} characters.', { count: 60 });
  if (/^@|[[\]"]/.test(text)) return t('The name must not start with @ or contain [ ] or ".');
  return others.some((other) => other.toLowerCase() === text.toLowerCase()) ? t('A field with this name already exists.') : '';
}

/** Kennzahlen von Zahlen; Standardabweichung der Stichprobe (n − 1), Quartile linear interpoliert. */
export function numberStats(values) {
  const list = values.filter(Number.isFinite).sort((a, b) => a - b);
  const n = list.length;
  if (!n) return null;
  const sum = list.reduce((total, value) => total + value, 0);
  const mean = sum / n;
  const at = (p) => {
    const i = (n - 1) * p;
    const low = Math.floor(i);
    return list[low] + (list[Math.min(n - 1, low + 1)] - list[low]) * (i - low);
  };
  return { count: n, sum, mean, min: list[0], max: list[n - 1], q1: at(0.25), median: at(0.5), q3: at(0.75), std: n > 1 ? Math.sqrt(list.reduce((total, value) => total + (value - mean) ** 2, 0) / (n - 1)) : null };
}
/** Werte mit ihrer Anzahl, häufigste zuerst. */
export function valueCounts(values) {
  const counts = new Map();
  for (const value of values) if (!isEmpty(value)) counts.set(value, (counts.get(value) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

/**
 * Eine Eingabe von Hand. Bei einem Feld ohne festgelegten Typ (Datei) darf der
 * erkannte Typ mitwachsen: Kommazahl im Ganzzahlfeld, Zahl im leeren Feld.
 * @param {object} def Felddefinition aus dem Hub, `typed` = festgelegt
 */
export function typed(def, raw, values = []) {
  const text = String(raw ?? '').trim();
  if (!text) return good(null);
  if (def && !def.typed) {
    const number = numberOf(text);
    const isEmptyField = values.every(isEmpty);
    if (Number.isFinite(number) && (isNumberType(def.type) || isEmptyField)) return good(number);
  }
  return coerce(def ?? { type: 'text', length: 10_000 }, raw);
}

/** Anzeige in der Tabelle: unformatiert, damit Lesen und Eingeben gleich aussehen. */
export function cellText(def, value) {
  if (isEmpty(value)) return '';
  if (typeof value === 'boolean') return value ? t('Yes') : t('No');
  if (def?.type === 'numeric' && typeof value === 'number') return value.toFixed(def.scale);
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}
