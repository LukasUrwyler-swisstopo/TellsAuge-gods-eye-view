import * as Cesium from 'cesium';
import { STARTUP_CAMERA } from './app/startupDefaults.js';
import { parseSharePath } from './share/shareLinkPath.js';

/**
 * Die Pose der Startansicht (Grad und Höhe wie im Share-Link) für Cesium.
 * @param {object} [camera] Pose wie im Share-Link (Grad, Höhe ellipsoidisch).
 */
export function startView(camera = STARTUP_CAMERA) {
  return {
    destination: Cesium.Cartesian3.fromDegrees(camera.lon, camera.lat, camera.alt),
    orientation: {
      heading: Cesium.Math.toRadians(camera.heading),
      pitch: Cesium.Math.toRadians(camera.pitch),
      roll: Cesium.Math.toRadians(camera.roll),
    },
  };
}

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
  return { lat, lon, alt: parseFloat(params.get('alt')) };
}

/**
 * Bringt die Adresse einen geteilten Blick mit (Share-Pfad oder `lat`/`lon`
 * im Hash)? Dann gilt dessen Kamera, nicht die Startansicht.
 * @param {{pathname?: string, hash?: string}} [location]
 */
export function startupHasSharedView(location = globalThis.location) {
  return startupCameraPose(location) !== STARTUP_CAMERA;
}

/**
 * Beim Laden ohne Share-Link: die Kamera sofort auf die Startansicht von
 * Tell’s Auge (Aletschgletscher, `STARTUP_CAMERA`) setzen, ohne Anflug.
 * Ein Anflug aus der Höhe liesse die Kacheln erst für die grobe Übersicht
 * und während des Flugs nur zögerlich laden (Cesium stellt Kachelanfragen
 * bei bewegter Kamera zurück); so laden sie von Beginn an für den Blick der
 * Startansicht.
 * @param {object} viewer Cesium-Viewer.
 * @param {object} [camera] Pose wie im Share-Link (Grad, Höhe ellipsoidisch).
 * @returns {Function} Bricht einen laufenden Flug ab (für die Aufräumarbeit).
 */
export function flyToStartCamera(viewer, camera = STARTUP_CAMERA) {
  viewer.camera.cancelFlight?.();
  viewer.camera.setView(startView(camera));
  viewer.scene?.requestRender?.();
  return () => {
    if (!viewer.isDestroyed()) viewer.camera.cancelFlight();
  };
}
