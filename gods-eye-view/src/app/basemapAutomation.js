import { SWISSTOPO_OVERLAYS } from '../data/swisstopoOverlays.js';
import { SPECIAL_FLIGHT_LAYERS } from '../layers/swissSpecialFlights/model.js';

/**
 * @file Die Basemap folgt den eingeschalteten Layern.
 *
 * - Punktwolken (DSM-PointCloud): Dark Canvas an, sobald eine eingeschaltet
 *   wird; aus, wenn keine mehr an ist und die Punktwolken es eingeschaltet
 *   haben.
 * - Layer der Gruppe "swisstopo" (Standard-Befliegungen, GLAMOS, Rapid
 *   Mapping): swisstopo 3D, sobald einer eingeschaltet wird, damit die Daten
 *   auf dem swisstopo-Gelände liegen; Google 3D, wenn keiner mehr an ist und
 *   die Automatik umgeschaltet hat.
 *
 * Was von Hand gewählt wurde, schaltet nur die Hand zurück
 * (maps/basemapControl.js). Massgebend ist der eingeschwungene Zustand des
 * Layer-Managers (`isEnabled` nach dem Ereignis "visibility"), nicht die
 * blosse Absicht: ein Layer, der sich nicht einschalten lässt, schaltet
 * nichts um.
 * @module app/basemapAutomation
 */

/** Die Ebenen mit DSM-PointCloud (Spezialbefliegungen GLAMOS, Rapid Mapping). */
export const POINT_CLOUD_LAYER_IDS = Object.freeze(
  SPECIAL_FLIGHT_LAYERS.filter((layer) => layer.product === 'pointcloud').map(
    (layer) => layer.id,
  ),
);

/** Die Ebenen der Gruppe "swisstopo" im Contents Pane. */
export const SWISSTOPO_LAYER_IDS = Object.freeze([
  ...SWISSTOPO_OVERLAYS.map((overlay) => overlay.id),
  ...SPECIAL_FLIGHT_LAYERS.map((layer) => layer.id),
]);

/**
 * Eine Menge von Layern beobachten.
 * @param {object} options
 * @param {object} options.dataManager Layer-Manager (`subscribe`, `isEnabled`).
 * @param {ReadonlyArray<string>} options.layerIds Die beobachteten Layer.
 * @param {() => void} options.onActivated Ein Layer der Menge ging an.
 * @param {() => void} options.onAllOff Der letzte Layer der Menge ging aus.
 * @param {string} [options.name] Für Warnungen.
 * @returns {() => void} Beendet die Beobachtung.
 */
export function watchLayerSet({
  dataManager,
  layerIds,
  onActivated,
  onAllOff,
  name = 'layer set',
}) {
  if (typeof dataManager?.subscribe !== 'function') return () => {};
  const watched = new Set(layerIds);
  /** Die Layer der Menge, die gerade an sind. */
  const active = new Set();

  const isOn = (id) => {
    try {
      return dataManager.isEnabled(id) === true;
    } catch {
      return false;
    }
  };

  function sync(id) {
    const on = isOn(id);
    try {
      if (on && !active.has(id)) {
        active.add(id);
        onActivated();
      } else if (!on && active.delete(id) && active.size === 0) {
        onAllOff();
      }
    } catch (error) {
      console.warn(`[Basemap] ${name} automation failed:`, error);
    }
  }

  const off = dataManager.subscribe((change) => {
    if (change?.type === 'visibility' && watched.has(change.layerId))
      sync(change.layerId);
  });
  // Schon eingeschaltete Layer (z.B. wiederhergestellt) zählen mit.
  for (const id of watched) sync(id);
  return () => off?.();
}

/** Punktwolken → Dark Canvas. */
export function linkPointCloudDarkCanvas({
  dataManager,
  basemap,
  layerIds = POINT_CLOUD_LAYER_IDS,
}) {
  if (!basemap) return () => {};
  return watchLayerSet({
    dataManager,
    layerIds,
    name: 'point cloud dark canvas',
    onActivated: () => basemap.requestAutoDarkCanvas?.(),
    onAllOff: () => basemap.releaseAutoDarkCanvas?.(),
  });
}

/** Layer der Gruppe "swisstopo" → swisstopo 3D. */
export function linkSwisstopoBasemap({
  dataManager,
  basemap,
  layerIds = SWISSTOPO_LAYER_IDS,
}) {
  if (!basemap) return () => {};
  return watchLayerSet({
    dataManager,
    layerIds,
    name: 'swisstopo basemap',
    onActivated: () => basemap.requestAutoSwiss?.(),
    onAllOff: () => basemap.releaseAutoSwiss?.(),
  });
}
