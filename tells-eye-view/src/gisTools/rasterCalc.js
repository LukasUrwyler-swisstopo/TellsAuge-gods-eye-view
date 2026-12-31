import { t } from '../i18n/index.js';

/**
 * @file Rasterrechner: ein Ausdruck mit den Rastern A, B, C und D, Zelle für
 * Zelle, z. B. `A - B` oder `if(A > 2500, B, nodata)`. Eigener kleiner Parser
 * statt `eval`. NoData in einem benutzten Raster ergibt NoData; nur `if` und
 * `coalesce` sehen darüber hinweg. Vergleiche ergeben 1 oder 0.
 * @module gisTools/rasterCalc
 */

export class CalcError extends Error {}
const fail = (text) => {
  throw new CalcError(text);
};

const RAD = Math.PI / 180;
const known = (v) => v === v;
/** Name → [kleinste, grösste Zahl der Angaben, Funktion]. */
export const CALC_FUNCTIONS = Object.freeze({
  abs: [1, 1, Math.abs],
  sqrt: [1, 1, Math.sqrt],
  exp: [1, 1, Math.exp],
  ln: [1, 1, Math.log],
  log10: [1, 1, Math.log10],
  sin: [1, 1, (v) => Math.sin(v * RAD)],
  cos: [1, 1, (v) => Math.cos(v * RAD)],
  tan: [1, 1, (v) => Math.tan(v * RAD)],
  round: [1, 2, (v, digits = 0) => Math.sign(v) * (Math.round(Math.abs(v) * 10 ** digits) / 10 ** digits)],
  floor: [1, 1, Math.floor],
  ceil: [1, 1, Math.ceil],
  sign: [1, 1, Math.sign],
  min: [2, 9, (...list) => (list.every(known) ? Math.min(...list) : Number.NaN)],
  max: [2, 9, (...list) => (list.every(known) ? Math.max(...list) : Number.NaN)],
  pow: [2, 2, (a, b) => a ** b],
  clamp: [3, 3, (v, low, high) => (known(v) ? Math.min(high, Math.max(low, v)) : v)],
  isnodata: [1, 1, (v) => (known(v) ? 0 : 1)],
  coalesce: [2, 9, (...list) => list.find(known) ?? Number.NaN],
  if: [3, 3, (test, yes, no) => (known(test) ? (test ? yes : no) : Number.NaN)],
});
const NAMES = { pi: Math.PI, nodata: Number.NaN };
const both = (fn) => (a, b) => (known(a) && known(b) ? Number(fn(a, b)) : Number.NaN);
const LEVELS = [
  { or: both((a, b) => a !== 0 || b !== 0) },
  { and: both((a, b) => a !== 0 && b !== 0) },
  { '==': both((a, b) => a === b), '!=': both((a, b) => a !== b), '<=': both((a, b) => a <= b), '>=': both((a, b) => a >= b), '<': both((a, b) => a < b), '>': both((a, b) => a > b) },
  { '+': (a, b) => a + b, '-': (a, b) => a - b },
  { '*': (a, b) => a * b, '/': (a, b) => (b === 0 ? Number.NaN : a / b), '%': (a, b) => a % b },
];

function tokens(source) {
  const list = [];
  const pattern = /\s*(?:(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\.\d+)|([A-Za-z_][A-Za-z_0-9]*)|(<=|>=|==|!=|<>|&&|\|\||[-+*/%^(),<>=−×÷]))/y;
  let at = 0;
  while (source.slice(at).trim()) {
    pattern.lastIndex = at;
    const match = pattern.exec(source);
    if (!match) fail(t('Unknown character "{char}" at position {n}.', { char: source.slice(at).trim()[0], n: at + 1 + (source.slice(at).length - source.slice(at).trimStart().length) }));
    at = pattern.lastIndex;
    const [, number, name, sign] = match;
    const alias = { '=': '==', '<>': '!=', '−': '-', '×': '*', '÷': '/', '&&': 'and', '||': 'or' };
    if (number) list.push({ kind: 'number', value: Number(number) });
    else if (name) list.push({ kind: ['and', 'or', 'not'].includes(name.toLowerCase()) ? 'sign' : 'name', value: ['and', 'or', 'not'].includes(name.toLowerCase()) ? name.toLowerCase() : name });
    else list.push({ kind: 'sign', value: alias[sign] ?? sign });
  }
  return list;
}

/**
 * @param {string} source
 * @returns {{letters: string[], run: (values: Record<string, number>) => number}} `letters`: benutzte Raster
 */
export function compileCalc(source) {
  const list = tokens(String(source ?? ''));
  if (!list.length) fail(t('Type an expression, e.g. A - B.'));
  let at = 0;
  const letters = new Set();
  const peek = (value) => list[at]?.kind === 'sign' && list[at].value === value;
  const take = (value) => peek(value) && (at += 1) > 0;
  const need = (value) => take(value) || fail(t('"{sign}" is missing.', { sign: value }));

  function binary(level) {
    if (level === LEVELS.length) return unary();
    let left = binary(level + 1);
    for (;;) {
      const sign = list[at]?.kind === 'sign' && Object.hasOwn(LEVELS[level], list[at].value) ? list[at].value : null;
      if (!sign) return left;
      at += 1;
      const [a, b, fn] = [left, binary(level + 1), LEVELS[level][sign]];
      left = (cell) => fn(a(cell), b(cell));
    }
  }
  function unary() {
    if (take('-')) {
      const a = unary();
      return (cell) => -a(cell);
    }
    if (take('+')) return unary();
    if (take('not')) {
      const a = unary();
      return (cell) => {
        const v = a(cell);
        return known(v) ? Number(v === 0) : v;
      };
    }
    const base = primary();
    if (!take('^')) return base;
    const power = unary();
    return (cell) => base(cell) ** power(cell);
  }
  function primary() {
    const token = list[at];
    if (!token) fail(t('The expression ends too early.'));
    if (take('(')) {
      const inner = binary(0);
      need(')');
      return inner;
    }
    at += 1;
    if (token.kind === 'number') return () => token.value;
    if (token.kind !== 'name') fail(t('"{sign}" is not expected here.', { sign: token.value }));
    const name = token.value.toLowerCase();
    if (take('(')) {
      const entry = CALC_FUNCTIONS[name] ?? fail(t('Unknown function "{name}".', { name: token.value }));
      const args = [];
      if (!peek(')')) do args.push(binary(0));
      while (take(','));
      need(')');
      const [low, high, fn] = entry;
      if (args.length < low || args.length > high) fail(t('"{name}" needs {n} values.', { name, n: low === high ? low : `${low}–${high}` }));
      if (args.length === 1) return (cell) => fn(args[0](cell));
      if (args.length === 2) return (cell) => fn(args[0](cell), args[1](cell));
      return (cell) => fn(...args.map((arg) => arg(cell)));
    }
    if (Object.hasOwn(NAMES, name)) return () => NAMES[name];
    if (/^[a-d]$/.test(name)) {
      const letter = name.toUpperCase();
      letters.add(letter);
      return (cell) => cell[letter];
    }
    return fail(t('Unknown name "{name}": the rasters are called A, B, C and D.', { name: token.value }));
  }
  const root = binary(0);
  if (at < list.length) fail(t('"{sign}" is not expected here.', { sign: list[at].value }));
  return { letters: [...letters].sort(), run: root };
}

/** Den Ausdruck auf gleich grosse Raster anwenden; unendliche Werte werden NoData. */
export function calcGrid({ run, letters }, rasters, length) {
  const out = new Float32Array(length);
  const cell = {};
  const inputs = letters.map((letter) => [letter, rasters[letter]]);
  for (let i = 0; i < length; i += 1) {
    for (const [letter, values] of inputs) cell[letter] = values[i];
    const v = run(cell);
    out[i] = Number.isFinite(v) ? v : Number.NaN;
  }
  return out;
}
