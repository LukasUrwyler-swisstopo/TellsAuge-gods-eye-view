import { msg } from '../i18n/index.js';
import { formatDegrees, formatMetres, formatUtc } from './probeModel.js';

/**
 * @file Data-Info für angeklickte Objekte von Layern ohne eigene Beschreibung
 * (`describePick`): ihr Datensatz aus `getAnalystRecords()` – derselbe, den
 * die Sprachsteuerung abfragt – als lesbare Zeilen.
 *
 * Die Kennung des Klicks (z.B. ICAO-Adresse eines Flugzeugs, MMSI eines
 * Schiffs) wird in den Kennungsfeldern der Datensätze gesucht. Rein, ohne
 * Cesium; die Bezeichnungen sind englisch und werden beim Anzeigen übersetzt.
 * @module probe/recordRows
 */

/** Felder, die ein Objekt eindeutig kennzeichnen, in dieser Reihenfolge. */
const ID_KEYS = Object.freeze(['icao24', 'noradId', 'mmsi', 'icao', 'usgsId', 'id']);

/**
 * Den Datensatz des angeklickten Objekts finden.
 * @param {object[]} records Aus `getAnalystRecords()`.
 * @param {string} pickId Kennung des Klicks (`resolvePickId`).
 * @returns {object|null}
 */
export function findRecord(records, pickId) {
  const wanted = String(pickId ?? '').trim().toLowerCase();
  if (!wanted || !Array.isArray(records)) return null;
  for (const key of ID_KEYS)
    for (const record of records) {
      const value = record?.[key];
      if (value !== null && value !== undefined && String(value).trim().toLowerCase() === wanted)
        return record;
    }
  return null;
}

const fixed = (digits, unit = '') => (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? `${formatMetres(number, digits)}${unit}` : null;
};
const utc = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? formatUtc(Number(value)) : null);
const kmh = (value) => (Number.isFinite(Number(value)) ? `${formatMetres(Number(value) * 3.6, 0)} km/h` : null);
const percent = (value) => (Number.isFinite(Number(value)) ? `${Math.round(Number(value) * 100)} %` : null);

/**
 * Bekannte Felder: [Schlüssel, Bezeichnung, Format]. Nicht aufgeführte
 * Felder erscheinen mit ihrem Schlüssel; Kennungen und Lage gesondert.
 */
const FIELDS = Object.freeze([
  ['name', msg('Name')],
  ['callsign', msg('Callsign')],
  ['label', msg('Label')],
  ['icao24', msg('ICAO 24-bit address')],
  ['icao', msg('ICAO 24-bit address')],
  ['noradId', 'NORAD ID'],
  ['mmsi', 'MMSI'],
  ['aircraftClass', msg('Aircraft class')],
  ['satelliteClass', msg('Class')],
  ['class', msg('Class')],
  ['kind', msg('Kind')],
  ['shipType', msg('Ship type')],
  ['classification', msg('Classification')],
  ['operator', msg('Operator')],
  ['provider', msg('Provider')],
  ['manufacturer', msg('Manufacturer')],
  ['cameraType', msg('Camera type')],
  ['originCountry', msg('Country of origin')],
  ['squawk', 'Squawk'],
  ['emergencyBroadcast', msg('Emergency')],
  ['routeId', msg('Route')],
  ['mode', msg('Mode')],
  ['status', msg('Status')],
  ['occupancy', msg('Occupancy')],
  ['missionName', msg('Mission')],
  ['launchSite', msg('Launch site')],
  ['launchTimeMs', msg('Launch time (UTC)'), utc],
  ['destination', msg('Destination')],
  ['basin', msg('Basin')],
  ['magnitude', msg('Magnitude'), fixed(1)],
  ['place', msg('Place')],
  ['depthKm', msg('Depth'), fixed(1, ' km')],
  ['timeMs', msg('Time (UTC)'), utc],
  ['altitudeM', msg('Altitude'), fixed(0, ' m')],
  ['speedMps', msg('Speed'), kmh],
  ['speedKts', msg('Speed'), fixed(0, ' kn')],
  ['windKt', msg('Wind'), fixed(0, ' kn')],
  ['pressureHpa', msg('Pressure'), fixed(0, ' hPa')],
  ['heading', msg('Course'), fixed(0, '°')],
  ['courseDeg', msg('Course'), fixed(0, '°')],
  ['directionDeg', msg('Direction'), fixed(0, '°')],
  ['verticalRateMps', msg('Vertical rate'), fixed(1, ' m/s')],
  ['frp', msg('Fire radiative power'), fixed(1, ' MW')],
  ['confidence', msg('Confidence'), percent],
  ['satellite', msg('Satellite')],
  ['sensor', msg('Sensor')],
  ['acqTime', msg('Acquired (UTC)'), utc],
  ['value', msg('Value')],
  ['scale', msg('Scale')],
  ['band', msg('Band')],
  ['zone', msg('Zone')],
  ['risk', msg('Risk')],
  ['observedMs', msg('Observed (UTC)'), utc],
  ['capacity', msg('Capacity')],
  ['river', msg('River')],
  ['output', msg('Output')],
  ['lastContactAtMs', msg('Last contact (UTC)'), utc],
]);
const KNOWN = new Set(FIELDS.map(([key]) => key));
/** Nur intern oder schon in anderen Zeilen enthalten. */
const SKIPPED = new Set([
  'id', 'lat', 'lon', 'routeOrigin', 'routeDestination', 'emergency', 'emergencyKind',
  'emergencySource', 'onGround', 'military', 'hoursUntil', 'navStatus', 'group', 'properties',
]);

const shown = (value) =>
  value !== null && value !== undefined && value !== '' && (typeof value !== 'number' || Number.isFinite(value));

/**
 * Ein Datensatz als Zeilen `[Bezeichnung, Wert, Wert übersetzen?]`
 * (Bezeichnungen englisch).
 * @param {object} record Aus `getAnalystRecords()`.
 * @param {number} [limit=16] Höchstzahl Zeilen.
 * @returns {Array<[string, string, boolean?]>}
 */
export function recordRows(record, limit = 16) {
  if (!record || typeof record !== 'object') return [];
  const rows = [];
  const used = new Set();
  for (const [key, label, format] of FIELDS) {
    if (!shown(record[key])) continue;
    const value = format ? format(record[key]) : String(record[key]);
    // Dieselbe Bezeichnung nur einmal (z.B. icao24 und icao).
    if (!shown(value) || used.has(label)) continue;
    used.add(label);
    rows.push([label, value]);
  }
  if (record.routeOrigin || record.routeDestination)
    rows.push([msg('Flight route'), `${record.routeOrigin || '?'} → ${record.routeDestination || '?'}`]);
  // Dritter Eintrag true: auch der Wert ist ein zu übersetzender Text.
  if (record.onGround === true) rows.push([msg('On the ground'), msg('yes'), true]);
  if (record.military === true) rows.push([msg('Military'), msg('yes'), true]);
  if (Number.isFinite(record.lat) && Number.isFinite(record.lon))
    rows.push([msg('Position (WGS 84)'), `${formatDegrees(record.lat)} / ${formatDegrees(record.lon)}`]);
  // Attribute eigener Daten (GeoJSON) und unbekannte Felder unverändert.
  const extra = { ...(record.properties && typeof record.properties === 'object' ? record.properties : {}) };
  for (const [key, value] of Object.entries(record))
    if (!KNOWN.has(key) && !SKIPPED.has(key)) extra[key] = value;
  for (const [key, value] of Object.entries(extra))
    if (shown(value) && ['string', 'number', 'boolean'].includes(typeof value)) rows.push([key, String(value)]);
  // Ohne Namen sagt die Kennung, was es ist.
  if (!used.has(msg('Name')) && !used.has(msg('Callsign')) && shown(record.id))
    rows.unshift(['ID', String(record.id)]);
  return rows.slice(0, limit);
}

/** Kurzname eines Datensatzes für die Zeile unter dem Titel. */
export function recordName(record) {
  return [record?.name, record?.callsign, record?.label, record?.id].find(shown) ?? '';
}
