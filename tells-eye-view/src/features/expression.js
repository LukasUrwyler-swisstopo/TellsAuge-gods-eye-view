import { t } from '../i18n/index.js';
import { inSwissPerimeter, wgs84ToLv95 } from '../data/lv95.js';
import { labelPoint, measureGeometry, verticesOf } from './geometry.js';
import { isEmpty } from './attributes.js';

/**
 * @file Ausdrücke für "Feld berechnen": `[Feld]`, Geometriewerte (`$area`),
 * Zahlen, "Text", Rechen- und Vergleichszeichen, Funktionen. Eigener kleiner
 * Parser statt `eval`: Ausdrücke können nichts anderes als rechnen.
 * Ein leerer Wert in einer Rechnung ergibt leer.
 * @module features/expression
 */

export class ExpressionError extends Error {}
const fail = (text) => {
  throw new ExpressionError(text);
};

const swiss = (feature) => {
  const point = labelPoint(feature.geometry);
  if (!point) return null;
  const at = wgs84ToLv95(point[0], point[1]);
  return inSwissPerimeter(at[0], at[1]) ? at : null;
};
/** Werte aus Geometrie und Feature. */
export const VARIABLES = Object.freeze({
  $area: (feature) => measureGeometry(feature.geometry).area || null,
  $length: (feature) => measureGeometry(feature.geometry).length || null,
  $x: (feature) => swiss(feature)?.[0] ?? null,
  $y: (feature) => swiss(feature)?.[1] ?? null,
  $lon: (feature) => labelPoint(feature.geometry)?.[0] ?? null,
  $lat: (feature) => labelPoint(feature.geometry)?.[1] ?? null,
  $vertices: (feature) => verticesOf(feature.geometry).length,
  $name: (feature) => feature.name || null,
  $id: (feature, index) => index + 1,
});

const text = (value) => (isEmpty(value) ? '' : String(value));
const number = (value) => {
  if (isEmpty(value)) return null;
  const n = typeof value === 'string' ? Number(value.trim() || Number.NaN) : Number(value);
  return Number.isFinite(n) ? n : fail(t('"{value}" is not a number.', { value: String(value).slice(0, 40) }));
};
const finite = (n) => (Number.isFinite(n) ? n : null);
const numeric = (fn) => (...args) => {
  const list = args.map(number);
  return list.includes(null) ? null : finite(fn(...list));
};
/**
 * Kaufmännisch runden, Hälften von null weg (-2.5 → -3, wie QGIS und PostGIS).
 * Über die Dezimalschreibweise, damit 1.005 auf 1.01 kommt; Zahlen mit
 * Exponent (1e-7) direkt.
 */
function roundTo(x, digits = 0) {
  const places = Math.round(digits);
  const size = Math.abs(x);
  const shifted = Number(`${size}e${places}`);
  const whole = Math.round(Number.isFinite(shifted) ? shifted : size * 10 ** places);
  const result = Number(`${whole}e${-places}`);
  return Math.sign(x) * (Number.isFinite(result) ? result : whole / 10 ** places);
}
/** Name → [kleinste, grösste Zahl der Argumente, Funktion]. */
const FUNCTIONS = Object.freeze({
  round: [1, 2, numeric(roundTo)],
  floor: [1, 1, numeric(Math.floor)],
  ceil: [1, 1, numeric(Math.ceil)],
  abs: [1, 1, numeric(Math.abs)],
  sqrt: [1, 1, numeric(Math.sqrt)],
  ln: [1, 1, numeric(Math.log)],
  log10: [1, 1, numeric(Math.log10)],
  exp: [1, 1, numeric(Math.exp)],
  min: [1, 50, (...args) => args.map(number).reduce((a, b) => (a === null ? b : b === null ? a : Math.min(a, b)))],
  max: [1, 50, (...args) => args.map(number).reduce((a, b) => (a === null ? b : b === null ? a : Math.max(a, b)))],
  upper: [1, 1, (s) => text(s).toUpperCase()],
  lower: [1, 1, (s) => text(s).toLowerCase()],
  trim: [1, 1, (s) => text(s).trim()],
  length: [1, 1, (s) => text(s).length],
  left: [2, 2, (s, n) => text(s).slice(0, Math.max(0, number(n) ?? 0))],
  right: [2, 2, (s, n) => (number(n) > 0 ? text(s).slice(-number(n)) : '')],
  replace: [3, 3, (s, from, to) => (text(from) ? text(s).split(text(from)).join(text(to)) : text(s))],
  contains: [2, 2, (s, part) => text(s).toLowerCase().includes(text(part).toLowerCase())],
  number: [1, 1, (s) => { const n = Number(text(s).replace(/['’\s]/g, '').replace(',', '.') || Number.NaN); return finite(n); }],
  text: [1, 1, text],
  isempty: [1, 1, (value) => isEmpty(value)],
  ifempty: [2, 2, (value, other) => (isEmpty(value) ? other : value)],
});
export const FUNCTION_NAMES = Object.freeze(['if', ...Object.keys(FUNCTIONS)]);

function tokenize(source) {
  const out = [];
  const pattern = /\s+|(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+)|\[([^\]]+)\]|"([^"]*)"|'([^']*)'|(\$[a-z]+)|([a-z_][a-z0-9_]*)|(<=|>=|<>|!=|[-+*/%^&=<>(),;])/giy;
  while (pattern.lastIndex < source.length) {
    const at = pattern.lastIndex;
    const m = pattern.exec(source);
    if (!m) fail(t('Unexpected character "{character}" at position {position}.', { character: source[at], position: at + 1 }));
    if (m[1] !== undefined) out.push({ kind: 'number', value: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ kind: 'field', value: m[2] });
    else if (m[3] !== undefined || m[4] !== undefined) out.push({ kind: 'text', value: m[3] ?? m[4] });
    else if (m[5]) out.push({ kind: 'variable', value: m[5].toLowerCase() });
    else if (m[6]) out.push({ kind: 'word', value: m[6].toLowerCase(), raw: m[6] });
    else if (m[7]) out.push({ kind: 'sign', value: m[7] === ';' ? ',' : m[7] === '!=' ? '<>' : m[7] });
  }
  return out;
}

function compare(sign, a, b) {
  if (isEmpty(a) || isEmpty(b)) return sign === '=' ? isEmpty(a) && isEmpty(b) : sign === '<>' ? isEmpty(a) !== isEmpty(b) : false;
  const numbers = [a, b].map((value) => (typeof value === 'string' ? Number(value.trim() || Number.NaN) : Number(value)));
  const order = numbers.every(Number.isFinite) ? Math.sign(numbers[0] - numbers[1]) : String(a).localeCompare(String(b), undefined, { sensitivity: 'accent' });
  return { '=': order === 0, '<>': order !== 0, '<': order < 0, '<=': order <= 0, '>': order > 0, '>=': order >= 0 }[sign];
}
const PRIORITY = { or: 1, and: 2, '=': 4, '<>': 4, '<': 4, '<=': 4, '>': 4, '>=': 4, '&': 5, '+': 6, '-': 6, '*': 7, '/': 7, '%': 7, '^': 9 };
const MATHS = { '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b, '^': (a, b) => a ** b };
const isText = (value) => typeof value === 'string' && !Number.isFinite(Number(value.trim() || Number.NaN));

function combine(sign, left, right) {
  if (sign === 'and') return (f, i) => Boolean(left(f, i)) && Boolean(right(f, i));
  if (sign === 'or') return (f, i) => Boolean(left(f, i)) || Boolean(right(f, i));
  if (sign === '&') return (f, i) => text(left(f, i)) + text(right(f, i));
  if (PRIORITY[sign] === 4) return (f, i) => compare(sign, left(f, i), right(f, i));
  if (sign === '+')
    return (f, i) => {
      const a = left(f, i);
      const b = right(f, i);
      return isText(a) || isText(b) ? text(a) + text(b) : numeric((x, y) => x + y)(a, b);
    };
  const run = numeric(MATHS[sign]);
  return (f, i) => run(left(f, i), right(f, i));
}

/**
 * Einen Ausdruck übersetzen.
 * @param {string} source
 * @param {string[]} fields Feldnamen des Layers
 * @returns {(feature: object, index?: number) => *}
 * @throws {ExpressionError} mit einem verständlichen Text
 */
export function compileExpression(source, fields) {
  const tokens = tokenize(String(source ?? ''));
  if (!tokens.length) fail(t('Enter an expression.'));
  let at = 0;
  const peek = () => tokens[at];
  const isSign = (value) => peek()?.kind === 'sign' && peek().value === value;
  const expect = (value) => (isSign(value) ? (at += 1) : fail(t('"{sign}" is missing.', { sign: value })));

  function call(name, raw) {
    expect('(');
    const args = [];
    if (!isSign(')')) {
      args.push(expression(0));
      while (isSign(',')) {
        at += 1;
        args.push(expression(0));
      }
    }
    expect(')');
    const [min, max, run] = name === 'if' ? [3, 3, null] : Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name] : fail(t('Unknown function "{name}".', { name: raw }));
    if (args.length < min || args.length > max) fail(t('{name}(): wrong number of values ({count}).', { name, count: args.length }));
    if (name === 'if') return (f, i) => (args[0](f, i) ? args[1](f, i) : args[2](f, i));
    return (f, i) => run(...args.map((arg) => arg(f, i)));
  }
  function primary() {
    const token = peek() ?? fail(t('The expression is incomplete.'));
    at += 1;
    if (token.kind === 'number' || token.kind === 'text') return () => token.value;
    if (token.kind === 'field') {
      if (token.value === 'Name' && !fields.includes('Name')) return VARIABLES.$name;
      const name = fields.find((field) => field === token.value) ?? fields.find((field) => field.toLowerCase() === token.value.toLowerCase()) ?? fail(t('There is no field "{name}".', { name: token.value }));
      return (f) => f.properties?.[name] ?? null;
    }
    if (token.kind === 'variable') return VARIABLES[token.value] ?? fail(t('Unknown value "{name}".', { name: token.value }));
    if (token.kind === 'word') {
      if (token.value === 'not') {
        const value = expression(3);
        return (f, i) => !value(f, i);
      }
      if (token.value === 'true' || token.value === 'false') return () => token.value === 'true';
      if (token.value === 'null') return () => null;
      if (isSign('(')) return call(token.value, token.raw);
      return fail(t('Unknown word "{name}": put field names in [ ] and text in quotes.', { name: token.raw }));
    }
    if (token.value === '(') {
      const value = expression(0);
      expect(')');
      return value;
    }
    if (token.value === '-' || token.value === '+') {
      const value = expression(8);
      return token.value === '+' ? value : (f, i) => numeric((x) => -x)(value(f, i));
    }
    return fail(t('Unexpected "{sign}".', { sign: token.value }));
  }
  function expression(minimum) {
    let left = primary();
    for (;;) {
      const token = peek();
      const sign = token && (token.kind === 'sign' || token.kind === 'word') ? token.value : null;
      const priority = Object.hasOwn(PRIORITY, sign ?? '') ? PRIORITY[sign] : 0;
      if (!priority || priority < minimum) return left;
      at += 1;
      // Potenzen binden rechts: 2^3^2 = 2^9.
      left = combine(sign, left, expression(sign === '^' ? priority : priority + 1));
    }
  }
  const run = expression(0);
  if (peek()) fail(t('Unexpected "{sign}".', { sign: peek().raw ?? peek().value }));
  return (feature, index = 0) => run(feature, index);
}
