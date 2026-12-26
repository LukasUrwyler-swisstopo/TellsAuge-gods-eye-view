import { bboxOf, boxesWithin, distanceBetween, intersects, within } from './geometry.js';
import { fieldText, fieldValue } from './style.js';

/**
 * @file Auswahl nach Lagebezug und nach Attribut (wie "Select By Location"
 * und "Select By Attributes" in ArcGIS Pro), gegen die Layer des Hubs.
 * Lagebezüge nach OGC Simple Features (ISO 19125-1): Intersects, Within,
 * Contains; dazu ein Höchstabstand in Metern.
 * @module features/selection
 */

export const RELATIONS = Object.freeze(['intersects', 'within', 'contains', 'distance']);
export const OPERATORS = Object.freeze(['=', '!=', '>', '>=', '<', '<=', 'contains', 'empty']);

/** Features aus `targets`, die im Lagebezug zu mindestens einem aus `sources` stehen. */
export function byLocation(targets, sources, relation, metres = 0) {
  const boxes = sources.map((source) => ({ source, box: bboxOf(source.geometry) })).filter(({ box }) => box);
  const test = {
    intersects: (a, b) => intersects(a, b),
    within: (a, b) => within(a, b),
    contains: (a, b) => within(b, a),
    distance: (a, b) => distanceBetween(a, b) <= metres,
  }[relation];
  if (!test) return [];
  return targets.filter((target) => {
    const box = bboxOf(target.geometry);
    if (!box) return false;
    // Dasselbe Objekt ist kein Nachbar von sich selbst.
    return boxes.some(({ source, box: other }) => source !== target && boxesWithin(box, other, relation === 'distance' ? metres : 0) && test(target.geometry, source.geometry));
  });
}

/** Features, deren Feld die Bedingung erfüllt; Zahlen als Zahlen, Text ohne Gross/Klein. */
export function byAttribute(features, field, operator, wanted) {
  const text = String(wanted ?? '').trim();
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
