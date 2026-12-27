import { crsFor, crsSync, transformBox } from './crsRegistry.js';
import { LV95_PERIMETER } from './lv95.js';
import { utmZone } from '../map2d/projections.js';

/**
 * @file Koordinatensystem einer Datei ohne EPSG-Angabe erkennen (z.B. die
 * swissSURFACE3D-Kacheln bei "Open Lidar Data"): das System, in dem das
 * Rechteck der Datei auf die Bounding-Box des STAC-Items fällt; ohne Item nur
 * LV95, dessen Zahlenbereich eindeutig ist.
 * @module data/crsGuess
 */

/** Landessysteme (EPSG) mit ihrem Gebiet [W, S, O, N]; Definition bei epsg.io. */
const NATIONAL = [
  [2154, [-6, 41, 10, 51.5]],
  [28992, [3, 50.5, 7.5, 53.8]],
  [27700, [-9, 49.5, 2.2, 61]],
  [31370, [2.3, 49.4, 6.5, 51.6]],
  [3812, [2.3, 49.4, 6.5, 51.6]],
  [2169, [5.7, 49.4, 6.6, 50.2]],
  [31287, [9.4, 46.3, 17.2, 49.1]],
  [31254, [9.4, 46.3, 11.9, 49.1]],
  [31255, [11.8, 46.3, 14.9, 49.1]],
  [31256, [14.8, 46.3, 17.2, 49.1]],
  [2180, [14, 49, 24.2, 55]],
  [5514, [12, 47.7, 22.6, 51.1]],
  [3794, [13.3, 45.4, 16.7, 46.9]],
  [3006, [10.5, 55, 24.2, 69.2]],
];
const inside = (lon, lat, [w, s, e, n]) => lon >= w && lon <= e && lat >= s && lat <= n;

/** Bounding-Box eines STAC-Items als [W, S, O, N] (auch mit Höhen, 6 Werte), oder null. */
export function flatBox(bbox) {
  const box = Array.isArray(bbox) && bbox.length === 6 ? [bbox[0], bbox[1], bbox[3], bbox[4]] : bbox;
  return Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) ? box : null;
}

/** Passt das Rechteck in diesem System auf die Item-Box? Abweichung in Metern. */
function misfit(box, crs, itemBox) {
  let found;
  try {
    found = transformBox(box, crs, crsSync(4326));
  } catch {
    return Infinity;
  }
  if (!found?.every(Number.isFinite)) return Infinity;
  const perLon = 111_320 * Math.cos((itemBox[1] * Math.PI) / 180);
  return Math.max(...found.map((value, i) => Math.abs(value - itemBox[i]) * (i % 2 ? 111_320 : perLon)));
}

/**
 * @param {{box: number[], itemBox?: number[]|null, fetchImpl?: Function}} options
 *   `box`: Rechteck der Datei in ihren eigenen Koordinaten
 * @returns {Promise<number|null>} EPSG-Code, oder null, wenn keiner eindeutig passt
 */
export async function guessEpsg({ box, itemBox = null, fetchImpl }) {
  if (!Array.isArray(box) || !box.every(Number.isFinite)) return null;
  const { eastMin, eastMax, northMin, northMax } = LV95_PERIMETER;
  const swiss = box[0] >= eastMin - 10_000 && box[2] <= eastMax + 10_000 && box[1] >= northMin - 10_000 && box[3] <= northMax + 10_000;
  const item = flatBox(itemBox);
  if (!item) return swiss ? 2056 : null;
  const [lon, lat] = [(item[0] + item[2]) / 2, (item[1] + item[3]) / 2];
  const size = Math.hypot((item[2] - item[0]) * 111_320 * Math.cos((lat * Math.PI) / 180), (item[3] - item[1]) * 111_320);
  // Das Item darf gerundet oder leicht grösser sein als die Datei.
  const allowed = 60 + size * 0.05;
  const zone = utmZone(lon);
  const europe = inside(lon, lat, [-32, 30, 45, 72]);
  const zones = [zone, zone - 1, zone + 1].filter((z) => z >= 1 && z <= 60);
  const builtin = [2056, 21781, ...zones.map((z) => (europe ? 25800 : lat < 0 ? 32700 : 32600) + z), 3857, 3035, 4326];
  for (const code of builtin) if (misfit(box, crsSync(code), item) <= allowed) return code;
  for (const [code, area] of NATIONAL) {
    if (!inside(lon, lat, area)) continue;
    const crs = await crsFor(code, { fetchImpl }).catch(() => null);
    if (crs && misfit(box, crs, item) <= allowed) return code;
  }
  return null;
}
