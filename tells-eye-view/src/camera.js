import * as Cesium from 'cesium';
import { STARTUP_CAMERA } from './app/startupDefaults.js';
import { startupCameraPose, startupHasSharedView, startWithStartView } from './app/startupPose.js';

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

export { startupCameraPose, startupHasSharedView, startWithStartView };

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
