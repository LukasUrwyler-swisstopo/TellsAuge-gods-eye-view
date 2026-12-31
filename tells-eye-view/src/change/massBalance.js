import { median, nmad } from './robust.js';

/**
 * @file Geodätische Massenbilanz eines Gletschers je Höhenstufe: Mittlere
 * Höhenänderung je Stufe × Fläche der Stufe, Lücken mit dem Mittel ihrer Stufe
 * gefüllt (McNabb, R. et al. 2019, The Cryosphere 13, 895–910: "local
 * hypsometric"), Umrechnung in Wasseräquivalent mit 850 ± 60 kg/m³
 * (Huss, M. 2013, The Cryosphere 7, 877–887, https://doi.org/10.5194/tc-7-877-2013;
 * gilt für Zeiträume ab etwa 5 Jahren).
 * @module change/massBalance
 */

export const ICE_DENSITY = 850;
export const ICE_DENSITY_ERROR = 60;
const WATER = 1000;

/**
 * @param {Float32Array} dh Höhenänderung (m)
 * @param {Float32Array} heights Höhe des älteren Modells im selben Gitter
 * @param {number} cell Zellfläche (m²)
 * @param {{step?: number, outliers?: number}} [options] `step`: Höhe einer Stufe (m); `outliers`: Vielfaches der NMAD je Stufe, 0 = alle
 * @returns {{bands: object[], area: number, measured: number, mean: number, volume: number, removed: number}}
 *   Stufen von unten nach oben: `{from, to, area, measured, mean, spread, volume, filled}`
 */
export function elevationBands(dh, heights, cell, { step = 100, outliers = 5 } = {}) {
  const groups = new Map();
  let total = 0;
  for (let i = 0; i < heights.length; i += 1) {
    const z = heights[i];
    if (z !== z) continue;
    const k = Math.floor(z / step);
    let group = groups.get(k);
    if (!group) groups.set(k, (group = { cells: 0, values: [] }));
    group.cells += 1;
    total += 1;
    if (dh[i] === dh[i]) group.values.push(dh[i]);
  }
  if (!total) return { bands: [], area: 0, measured: 0, mean: Number.NaN, volume: Number.NaN, removed: 0 };
  let removed = 0;
  const keys = [...groups.keys()].sort((a, b) => a - b);
  const bands = [];
  for (let k = keys[0]; k <= keys.at(-1); k += 1) {
    const group = groups.get(k);
    if (!group) continue;
    let { values } = group;
    if (outliers > 0 && values.length >= 20) {
      const middle = median(values);
      const limit = outliers * Math.max(0.01, nmad(values, middle));
      const kept = values.filter((v) => Math.abs(v - middle) <= limit);
      removed += values.length - kept.length;
      values = kept;
    }
    const mean = values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : Number.NaN;
    bands.push({ from: k * step, to: (k + 1) * step, area: group.cells * cell, measured: values.length * cell, mean, spread: values.length > 1 ? Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (values.length - 1)) : 0, filled: !values.length });
  }
  const known = bands.filter((band) => !band.filled);
  if (!known.length) return { bands, area: total * cell, measured: 0, mean: Number.NaN, volume: Number.NaN, removed };
  // Stufen ganz ohne Messung: linear zwischen den Nachbarstufen, aussen der nächste Wert.
  for (const band of bands) {
    if (band.filled) {
      const below = known.filter(({ from }) => from < band.from).at(-1);
      const above = known.find(({ from }) => from > band.from);
      band.mean = below && above ? below.mean + ((above.mean - below.mean) * (band.from - below.from)) / (above.from - below.from) : (below ?? above).mean;
    }
    band.volume = band.mean * band.area;
  }
  const volume = bands.reduce((sum, band) => sum + band.volume, 0);
  const area = total * cell;
  return { bands, area, measured: bands.reduce((sum, band) => sum + band.measured, 0), mean: volume / area, volume, removed };
}

/**
 * Volumen → Masse und spezifische Bilanz.
 * @param {{volume: number, area: number}} result aus `elevationBands`
 * @param {{density?: number, densityError?: number, years?: number|null, meanError?: number}} options
 *   `meanError`: Standardabweichung der mittleren Höhenänderung (m)
 * @returns {{mass: number, massError: number, specific: number, specificError: number, rate: number|null, rateError: number|null}}
 *   Masse in t; spezifisch in m Wasseräquivalent, Rate je Jahr; Fehler als Standardabweichung
 */
export function massBalance({ volume, area }, { density = ICE_DENSITY, densityError = ICE_DENSITY_ERROR, years = null, meanError = 0 } = {}) {
  const mass = (volume * density) / 1000;
  const massError = Math.hypot(meanError * area * density, volume * densityError) / 1000;
  const specific = (mass * 1000) / area / WATER;
  const specificError = (massError * 1000) / area / WATER;
  return { mass, massError, specific, specificError, rate: years > 0 ? specific / years : null, rateError: years > 0 ? specificError / years : null };
}
