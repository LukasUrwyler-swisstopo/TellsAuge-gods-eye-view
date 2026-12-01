import { msg, t } from '../../i18n/index.js';
import { satelliteClassText } from '../../data/satelliteClass.js';
import { formatDegrees, formatMetres, formatUtc } from '../../probe/probeModel.js';
import {
  cosparIdFromTleLine1,
  satelliteOperator,
  satelliteOwner,
  tleEpochMs,
} from './classes.js';

/**
 * @file Data-Info für einen Satelliten: Kennung (NORAD, COSPAR), Klasse,
 * Besitzer und Betreiber, die Lage jetzt und die Bahn aus dem Elementsatz
 * (TLE) von CelesTrak.
 *
 * Lage, Höhe und Geschwindigkeit rechnet SGP4 für den Zeitpunkt der Abfrage
 * (Zeit der App, auch beim Zeitreisen). Die Bahnelemente stammen aus dem TLE:
 * Bahnneigung, Exzentrizität, Umlaufzeit aus der mittleren Bewegung,
 * Perigäum/Apogäum über die grosse Halbachse (Kepler, μ der Erde) über dem
 * Äquatorradius (WGS 72, wie SGP4).
 * @module layers/satellites/describe
 */

/** Gravitationsparameter der Erde (km³/s², WGS 72 wie SGP4). */
const MU_KM3_S2 = 398600.8;
/** Äquatorradius (km, WGS 72 wie SGP4). */
const EARTH_RADIUS_KM = 6378.135;
const ISS_NORAD = 25544;

/**
 * Bahnelemente aus einem satellite.js-Satrec.
 * @param {{inclo?: number, ecco?: number, no?: number}|null} satrec
 *   Bahnneigung (rad), Exzentrizität, mittlere Bewegung (rad/min).
 * @returns {{inclinationDeg: number, eccentricity: number, periodMin: number,
 *   perigeeKm: number, apogeeKm: number}|null}
 */
export function orbitElements(satrec) {
  const inclination = Number(satrec?.inclo);
  const eccentricity = Number(satrec?.ecco);
  const meanMotion = Number(satrec?.no);
  if (![inclination, eccentricity, meanMotion].every(Number.isFinite) || meanMotion <= 0)
    return null;
  const periodMin = (2 * Math.PI) / meanMotion;
  const n = meanMotion / 60; // rad/s
  const semiMajorKm = Math.cbrt(MU_KM3_S2 / (n * n));
  return {
    inclinationDeg: (inclination * 180) / Math.PI,
    eccentricity,
    periodMin,
    perigeeKm: semiMajorKm * (1 - eccentricity) - EARTH_RADIUS_KM,
    apogeeKm: semiMajorKm * (1 + eccentricity) - EARTH_RADIUS_KM,
  };
}

/**
 * @param {object} state Zustand des Layers (`_catalog`, `now()`).
 * @param {(satrec: object, date: Date) => object|null} propagate Lage per SGP4
 *   (`orbits.propagatePosition`).
 * @param {string} pickedId Kennung des Klicks (NORAD-Nummer).
 * @returns {{name: string, rows: Array<[string, string]>, note: string}|null}
 */
export function describeSatellite(state, propagate, pickedId) {
  const noradId = Number(pickedId);
  const sat = Number.isFinite(noradId) ? state?._catalog?.get?.(noradId) : null;
  if (!sat) return null;
  const isIss = noradId === ISS_NORAD;
  const rows = [['NORAD ID', String(noradId)]];
  const cospar = sat.satcat?.cosparId || cosparIdFromTleLine1(sat.line1);
  if (cospar) rows.push(['COSPAR ID', cospar]);
  rows.push([msg('Class'), satelliteClassText(sat.satelliteClass, sat.group, { isIss })]);
  const owner = satelliteOwner({ ucs: sat.ucs, satcat: sat.satcat, satelliteClass: sat.satelliteClass });
  if (owner?.label) rows.push([msg('Owner'), t(owner.label)]);
  const operator = satelliteOperator({ ucs: sat.ucs, satelliteClass: sat.satelliteClass });
  if (operator) rows.push([msg('Operator'), operator]);
  if (Number.isFinite(sat.launchYear)) rows.push([msg('Launch year'), String(sat.launchYear)]);
  if (sat.sensor?.sensor) rows.push([msg('Sensor'), String(sat.sensor.sensor)]);

  const now = typeof state.now === 'function' ? state.now() : Date.now();
  let position = null;
  try {
    position = sat.satrec ? propagate?.(sat.satrec, new Date(now)) : null;
  } catch {
    position = null;
  }
  if (position && Number.isFinite(position.latitude) && Number.isFinite(position.longitude)) {
    rows.push([msg('Position (WGS 84)'), `${formatDegrees(position.latitude)} / ${formatDegrees(position.longitude)}`]);
    if (Number.isFinite(position.altitude))
      rows.push([msg('Altitude'), `${formatMetres(position.altitude / 1000, 0)} km`]);
    if (Number.isFinite(position.speedMps))
      rows.push([msg('Speed'), `${(position.speedMps / 1000).toFixed(2)} km/s`]);
  }
  const orbit = orbitElements(sat.satrec);
  if (orbit) {
    rows.push([msg('Inclination'), `${orbit.inclinationDeg.toFixed(2)}°`]);
    rows.push([msg('Orbital period'), `${orbit.periodMin.toFixed(1)} min`]);
    rows.push([
      msg('Perigee / apogee'),
      `${formatMetres(orbit.perigeeKm, 0)} / ${formatMetres(orbit.apogeeKm, 0)} km`,
    ]);
    rows.push([msg('Eccentricity'), orbit.eccentricity.toFixed(5)]);
  }
  const epochMs = tleEpochMs(sat.satrec);
  if (epochMs !== null) rows.push([msg('TLE epoch (UTC)'), formatUtc(epochMs)]);
  rows.push([msg('Query time (UTC)'), formatUtc(now)]);
  return {
    name: sat.name?.trim() || `SAT-${noradId}`,
    rows,
    note: msg('Position computed with SGP4 for the query time from the CelesTrak element set (TLE); orbit elements from the TLE.'),
  };
}
