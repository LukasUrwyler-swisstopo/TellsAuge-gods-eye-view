import { t } from '../i18n/index.js';
import { advanced, numberOrNull } from './environment.js';

/**
 * @file Erweiterte Einstellungen der Punktwolken-Werkzeuge: freie Klassenwahl,
 * Höhenbereich und die Zahl der höchstens gelesenen Punkte.
 * @module gisTools/pointFilter
 */

const base = Object.freeze({ classList: '', zMin: '', zMax: '', maxPoints: '' });
export const defaultPointFilter = () => ({ ...base });

/** @param {number} limit Vorgabe des Werkzeugs (Punkte) */
export const pointFilterFields = (filter, limit) =>
  [
    { id: 'classList', label: t('Classes by number (e.g. 2, 6, 9; empty = as chosen above)'), placeholder: '2, 6, 9' },
    { id: 'zMin', label: t('Lowest point height (empty = none)'), placeholder: '–' },
    { id: 'zMax', label: t('Highest point height (empty = none)'), placeholder: '–' },
    { id: 'maxPoints', label: t('Points read at most (million)'), placeholder: String(limit / 1e6), hint: t('More points need more memory and time; above it, coarser octree levels are read where possible.') },
  ].map((field) => advanced({ ...field, id: `points:${field.id}`, type: 'text', lazy: true, value: filter[field.id] }, ''));

export function setPointFilter(filter, id, value) {
  const key = id.startsWith('points:') ? id.slice(7) : null;
  if (!key || !(key in filter)) return false;
  filter[key] = String(value).slice(0, 80);
  return true;
}

/** Test (Klasse, Höhe) aus der Auswahl `classTest` und den erweiterten Angaben. */
export function pointTest(classTest, filter) {
  const codes = filter.classList.split(/[,;\s]+/).filter(Boolean).map(Number);
  if (codes.some((code) => !Number.isInteger(code) || code < 0 || code > 255)) throw new Error(t('Classes by number: whole numbers from 0 to 255, separated by commas.'));
  const wanted = codes.length ? new Set(codes) : null;
  const [min, max] = [numberOrNull(filter.zMin) ?? -Infinity, numberOrNull(filter.zMax) ?? Infinity];
  return (code, z) => (wanted ? wanted.has(code) : classTest(code)) && z >= min && z <= max;
}

/** Punkte höchstens: 1 bis 100 Millionen. */
export const pointLimit = (filter, limit) => {
  const wanted = numberOrNull(filter.maxPoints);
  return wanted > 0 ? Math.round(Math.min(100, Math.max(1, wanted)) * 1e6) : limit;
};

/**
 * Leere Zellen aus den Nachbarn füllen (Gewicht 1/Abstand², Umkreis `radius`
 * Zellen); grössere Lücken bleiben.
 * @returns {number} gefüllte Zellen
 */
export function fillGaps({ values, width, height }, radius) {
  const source = values.slice();
  const around = [];
  for (let dy = -radius; dy <= radius; dy += 1) for (let dx = -radius; dx <= radius; dx += 1) if ((dx || dy) && dx * dx + dy * dy <= radius * radius) around.push([dx, dy, 1 / (dx * dx + dy * dy)]);
  let filled = 0;
  for (let row = 0; row < height; row += 1)
    for (let col = 0; col < width; col += 1) {
      const i = row * width + col;
      if (source[i] === source[i]) continue;
      let sum = 0;
      let weight = 0;
      for (const [dx, dy, w] of around) {
        const [c, r] = [col + dx, row + dy];
        if (c < 0 || r < 0 || c >= width || r >= height) continue;
        const v = source[r * width + c];
        if (v !== v) continue;
        sum += v * w;
        weight += w;
      }
      if (!weight) continue;
      values[i] = sum / weight;
      filled += 1;
    }
  return filled;
}
