import { parseSharePath } from '../share/shareLinkPath.js';
import { STARTUP_CAMERA } from './startupDefaults.js';

/**
 * @file Die Kamerapose beim Laden aus der Adresse. Ohne Cesium: src/main.js
 * braucht sie, bevor die Anwendung geladen ist.
 * @module app/startupPose
 */

/** Schlüssel der Kamerapose im Hash. */
const POSE_KEYS = ['lat', 'lon', 'alt', 'heading', 'pitch', 'roll'];

/**
 * Die Kamerapose beim Laden: aus dem Hash eines geteilten Blicks (`lat`,
 * `lon`, `alt`), sonst die Startansicht. null bei einem Share-Pfad: dessen
 * Pose ist erst nach dem Auflösen bekannt.
 * @param {{pathname?: string, hash?: string}|null} [location]
 * @returns {{lat: number, lon: number, alt: number}|null}
 */
export function startupCameraPose(location = globalThis.location) {
  if (!location) return STARTUP_CAMERA;
  if (parseSharePath(location.pathname)) return null;
  const params = new URLSearchParams(String(location.hash || '').replace(/^#/, ''));
  const lat = parseFloat(params.get('lat'));
  const lon = parseFloat(params.get('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return STARTUP_CAMERA;
  // Der Hash mit genau der Startansicht (`startWithStartView`) ist kein geteilter Blick.
  if (POSE_KEYS.every((key) => parseFloat(params.get(key)) === STARTUP_CAMERA[key])) return STARTUP_CAMERA;
  return { lat, lon, alt: parseFloat(params.get('alt')) };
}

/**
 * Beim Neuladen steht in der Adresse die eigene letzte Kamera (sharelink.js
 * schreibt sie laufend hinein). Das Intro soll aber immer in der schrägen
 * Startansicht enden: die Pose im Hash ersetzen, Layer und Anzeige bleiben. Ein
 * neu geöffneter Link behält seine Kamera.
 * @param {object} [options]
 * @returns {boolean} true, wenn die Adresse geändert wurde
 */
export function startWithStartView({
  location = globalThis.location,
  history = globalThis.history,
  navigationType = globalThis.performance?.getEntriesByType?.('navigation')?.[0]?.type,
} = {}) {
  if (navigationType !== 'reload' && navigationType !== 'back_forward') return false;
  if (!location || !startupHasSharedView(location) || parseSharePath(location.pathname)) return false;
  const url = new URL(location.href);
  const params = new URLSearchParams(url.hash.slice(1));
  for (const key of POSE_KEYS) params.set(key, String(STARTUP_CAMERA[key]));
  url.hash = params.toString();
  history.replaceState(null, '', url.href);
  return true;
}

/**
 * Bringt die Adresse einen geteilten Blick mit (Share-Pfad oder `lat`/`lon`
 * im Hash)? Dann gilt dessen Kamera, nicht die Startansicht.
 * @param {{pathname?: string, hash?: string}} [location]
 */
export function startupHasSharedView(location = globalThis.location) {
  return startupCameraPose(location) !== STARTUP_CAMERA;
}
