import {
  LV95_PERIMETER,
  inSwissPerimeter,
  lv95Ln02ToWgs84,
  lv95ToWgs84,
} from '../data/lv95.js';

/**
 * @file Koordinateneingabe (Abfrage ▸ Koordinaten): Eingaben prüfen und in
 * WGS84 umrechnen, wohin die Kamera fliegt.
 *
 * Bezugssysteme:
 * - `wgs84`: geografisch, Breite/Länge in Dezimalgrad (EPSG:4326).
 * - `lv95`: CH1903+ / LV95 (EPSG:2056), Ost/Nord in Metern, Höhe optional
 *   in LN02 (Gebrauchshöhen der Landesvermessung). Umrechnung mit
 *   `data/lv95.js` (strenge swisstopo-Formeln + REFRAME-Höhenraster, gegen
 *   REFRAME und GDAL/PROJ geprüft).
 * - `lv03`: altes CH1903 / LV03 (EPSG:21781), y (Ost) / x (Nord). Umgerechnet
 *   mit der amtlichen Näherung LV95 = LV03 + 2 000 000 / 1 000 000 m; ohne
 *   das Dreiecksnetz FINELTRA bleiben lokal Abweichungen bis rund 1–2 m.
 * @module coordinates/coordinateInput
 */

/** Plausible Höhen in der Schweiz (LN02, m): unter 193 m (Lago Maggiore) bis 4634 m. */
const HEIGHT_RANGE = Object.freeze({ min: -100, max: 5000 });

/** LV03-Rechteck (= LV95-Perimeter ohne die Zusatzkonstanten). */
const LV03_PERIMETER = Object.freeze({
  eastMin: LV95_PERIMETER.eastMin - 2_000_000,
  eastMax: LV95_PERIMETER.eastMax - 2_000_000,
  northMin: LV95_PERIMETER.northMin - 1_000_000,
  northMax: LV95_PERIMETER.northMax - 1_000_000,
});

/**
 * Felder je Bezugssystem: Kennung, Bezeichnung (Übersetzungsschlüssel),
 * Beispielwert, Pflicht.
 */
export const COORDINATE_SYSTEMS = Object.freeze({
  wgs84: {
    label: 'Global: WGS 84 (latitude / longitude)',
    epsg: 'EPSG:4326',
    fields: [
      { id: 'lat', label: 'Latitude (°)', example: '46.9480', required: true },
      { id: 'lon', label: 'Longitude (°)', example: '7.4474', required: true },
    ],
  },
  lv95: {
    label: 'Switzerland: CH1903+ / LV95 (east / north)',
    epsg: 'EPSG:2056',
    fields: [
      { id: 'east', label: 'East E (m)', example: '2600000', required: true },
      { id: 'north', label: 'North N (m)', example: '1200000', required: true },
      { id: 'height', label: 'Height LN02 (m, optional)', example: '540', required: false },
    ],
  },
  lv03: {
    label: 'Old format: CH1903 / LV03 (y / x) – not LV95',
    epsg: 'EPSG:21781',
    fields: [
      { id: 'east', label: 'y East (m)', example: '600000', required: true },
      { id: 'north', label: 'x North (m)', example: '200000', required: true },
      { id: 'height', label: 'Height LN02 (m, optional)', example: '540', required: false },
    ],
  },
});

/**
 * Eine Zahl wie in der Schweiz geschrieben: Tausender mit ' oder Leerschlag,
 * Dezimalpunkt oder (allein stehendes) Dezimalkomma.
 * @param {string} text
 * @returns {number|null} null für leer, NaN für ungültig.
 */
export function parseNumber(text) {
  let value = String(text ?? '').trim();
  if (!value) return null;
  value = value.replace(/[\s'’  ]/g, '');
  if (!value.includes('.') && (value.match(/,/g) || []).length === 1)
    value = value.replace(',', '.');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(value)) return NaN;
  return Number(value);
}

/** Fehler mit dem Feld, das ihn verursacht (Text = Übersetzungsschlüssel). */
const fail = (field, message, params = {}) => ({ ok: false, field, message, params });

/**
 * Eine Eingabe prüfen und nach WGS84 umrechnen.
 * @param {'wgs84'|'lv95'|'lv03'} system
 * @param {Record<string, string>} values Feldtexte.
 * @returns {{ok: true, lon: number, lat: number, height: number|null,
 *   east?: number, north?: number} | {ok: false, field: string|null,
 *   message: string, params: object}}
 *   `height` ist ellipsoidisch (WGS84), wenn eine Höhe eingegeben wurde.
 */
export function parseCoordinates(system, values = {}) {
  const spec = COORDINATE_SYSTEMS[system];
  if (!spec) return fail(null, 'Unknown coordinate system.');
  const numbers = {};
  for (const field of spec.fields) {
    const number = parseNumber(values[field.id]);
    if (number === null) {
      if (field.required) return fail(field.id, 'Please enter a value.');
      continue;
    }
    if (!Number.isFinite(number))
      return fail(field.id, 'Not a number. Use digits, a decimal point and optionally \' as thousands separator.');
    numbers[field.id] = number;
  }

  if (system === 'wgs84') {
    const { lat, lon } = numbers;
    if (lat < -90 || lat > 90) return fail('lat', 'Latitude must lie between −90° and 90°.');
    if (lon < -180 || lon > 180) return fail('lon', 'Longitude must lie between −180° and 180°.');
    return { ok: true, lon, lat, height: null };
  }

  let { east, north } = numbers;
  const height = numbers.height ?? null;
  if (system === 'lv03') {
    if (east > 1_000_000 || north > 1_000_000)
      return fail('east', 'These look like LV95 values (7 digits). Choose LV95 or enter LV03 (6 digits).');
    if (inSwissPerimeter(north, east, LV03_PERIMETER) && !inSwissPerimeter(east, north, LV03_PERIMETER))
      return fail('east', 'East and north seem swapped: y (east) is the larger value in Switzerland.');
    if (!inSwissPerimeter(east, north, LV03_PERIMETER))
      return fail('east', 'Outside Switzerland: LV03 covers y {eastMin}–{eastMax} m, x {northMin}–{northMax} m.', LV03_PERIMETER);
    east += 2_000_000;
    north += 1_000_000;
  } else {
    if (east < 1_000_000 && north < 1_000_000)
      return fail('east', 'These look like LV03 values (6 digits). Choose LV03 or enter LV95 (7 digits).');
    if (inSwissPerimeter(north, east) && !inSwissPerimeter(east, north))
      return fail('east', 'East and north seem swapped: E (east) is the larger value in Switzerland.');
    if (!inSwissPerimeter(east, north))
      return fail('east', 'Outside Switzerland: LV95 covers E {eastMin}–{eastMax} m, N {northMin}–{northMax} m.', LV95_PERIMETER);
  }
  if (height !== null && (height < HEIGHT_RANGE.min || height > HEIGHT_RANGE.max))
    return fail('height', 'Height must lie between {min} and {max} m.', HEIGHT_RANGE);
  // Mit Höhe: LN02 → ellipsoidisch (REFRAME-Raster); ohne Höhe nur die Lage.
  const [lon, lat, hEll] =
    height === null ? lv95ToWgs84(east, north, 0) : lv95Ln02ToWgs84(east, north, height);
  return { ok: true, lon, lat, height: height === null ? null : hEll, east, north };
}
