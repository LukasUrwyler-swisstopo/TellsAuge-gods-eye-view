import { bboxOf, boxesWithin, distanceBetween } from './geometry.js';
import { DEFAULT_TOLERANCE, MIN_TOLERANCE, covered, near, prepare, touches } from './relate.js';
import { fieldText, fieldValue } from './style.js';

/**
 * @file Auswahl nach Lagebezug und nach Attribut (wie "Select By Location"
 * und "Select By Attributes" in ArcGIS Pro), gegen die Layer des Hubs.
 * Lagebezüge nach OGC Simple Features (ISO 19125-1) mit Lagetoleranz:
 * Intersects, Touches, CoveredBy und Covers (Within und Contains, bei denen
 * der Rand dazuzählt); dazu ein Höchstabstand in Metern.
 * @module features/selection
 */

export const RELATIONS = Object.freeze(['intersects', 'touches', 'within', 'contains', 'distance']);
export const OPERATORS = Object.freeze(['=', '!=', '>', '>=', '<', '<=', 'contains', 'empty']);

const TESTS = {
  intersects: near,
  touches,
  within: covered,
  contains: (a, b, tolerance) => covered(b, a, tolerance),
};

/**
 * Features aus `targets`, die im Lagebezug zu mindestens einem aus `sources`
 * stehen. `distance` gilt für den Höchstabstand, `tolerance` für die übrigen
 * Bezüge (beides in Metern).
 */
export function byLocation(targets, sources, relation, { distance = 0, tolerance = DEFAULT_TOLERANCE } = {}) {
  const test = TESTS[relation];
  if (!test && relation !== 'distance') return [];
  const reach = Math.max(MIN_TOLERANCE, test ? tolerance : distance);
  const candidates = sources.map((source) => ({ source, box: bboxOf(source.geometry), shape: prepare(source.geometry) })).filter(({ box }) => box);
  return targets.filter((target) => {
    const box = bboxOf(target.geometry);
    if (!box) return false;
    const shape = prepare(target.geometry);
    return candidates.some(({ source, box: other, shape: sourceShape }) => {
      // Dasselbe Objekt ist kein Nachbar von sich selbst.
      if (source === target || !boxesWithin(box, other, reach)) return false;
      if (!test) return distanceBetween(target.geometry, source.geometry) <= reach;
      const latitude = (Math.max(box[1], other[1]) + Math.min(box[3], other[3])) / 2;
      return test(shape(latitude), sourceShape(latitude), reach);
    });
  });
}

/** Features, deren Feld die Bedingung erfüllt; Zahlen als Zahlen, Text ohne Gross/Klein. */
export function byAttribute(features, field, operator, wanted) {
  const typed = String(wanted ?? '').trim();
  // Datum in Schweizer Schreibweise: Die Felder speichern es nach ISO 8601.
  const swiss = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(typed);
  const isDate = swiss && features.some((feature) => /^\d{4}-\d{2}-\d{2}/.test(String(fieldValue(feature, field) ?? '')));
  const text = isDate ? `${swiss[3]}-${swiss[2].padStart(2, '0')}-${swiss[1].padStart(2, '0')}` : typed;
  // Ohne Wert gibt es nichts zu vergleichen ("grösser als" träfe sonst alles).
  if (!text && operator !== 'empty') return [];
  const number = text === '' ? Number.NaN : Number(text.replace(/['’\s]/g, '').replace(',', '.'));
  return features.filter((feature) => {
    const value = fieldValue(feature, field);
    const empty = value === undefined || value === null || value === '';
    if (operator === 'empty') return empty;
    if (empty) return operator === '!=';
    if (operator === 'contains') return String(value).toLowerCase().includes(text.toLowerCase());
    const own = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
    if (Number.isFinite(own) && Number.isFinite(number)) {
      if (operator === '=') return Math.abs(own - number) < 1e-9 * Math.max(1, Math.abs(number));
      if (operator === '!=') return Math.abs(own - number) >= 1e-9 * Math.max(1, Math.abs(number));
      return operator === '>' ? own > number : operator === '>=' ? own >= number : operator === '<' ? own < number : own <= number;
    }
    const order = String(value).localeCompare(text, undefined, { sensitivity: 'accent', numeric: true });
    return { '=': order === 0, '!=': order !== 0, '>': order > 0, '>=': order >= 0, '<': order < 0, '<=': order <= 0 }[operator] ?? false;
  });
}

/** Vorhandene Werte eines Felds für die Auswahlliste (höchstens `limit`). */
export function fieldChoices(features, field, limit = 200) {
  const values = new Set();
  for (const feature of features) {
    const value = fieldValue(feature, field);
    if (value !== undefined && value !== null && value !== '') values.add(field.startsWith('@') && field !== '@name' ? fieldText(feature, field) : String(value));
    if (values.size >= limit) break;
  }
  return [...values].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
