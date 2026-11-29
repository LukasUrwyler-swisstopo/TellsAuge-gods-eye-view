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
 * Bringt die Adresse einen geteilten Blick mit (Share-Pfad oder `lat`/`lon`
 * im Hash)? Dann gilt dessen Kamera, nicht die Startansicht.
 * @param {{pathname?: string, hash?: string}} [location]
 */
export function startupHasSharedView(location = globalThis.location) {
  if (!location) return false;
  if (parseSharePath(location.pathname)) return true;
  const params = new URLSearchParams(String(location.hash || '').replace(/^#/, ''));
  return Number.isFinite(parseFloat(params.get('lat'))) && Number.isFinite(parseFloat(params.get('lon')));
}

/**
 * Beim Laden ohne Share-Link: die Kamera sofort auf die Startansicht von
 * Tell’s Auge (Bundeshaus Bern, `STARTUP_CAMERA`) setzen, ohne Anflug.
 * Ein Anflug aus der Höhe liess die Google-3D-Kacheln erst für die grobe
 * Übersicht und während des Flugs nur zögerlich laden (Cesium stellt
 * Kachelanfragen bei bewegter Kamera zurück); so laden sie von Beginn an
 * für den Blick aufs Bundeshaus.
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
