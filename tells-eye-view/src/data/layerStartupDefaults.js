/**
 * @file Vorgaben für den Start ohne Link (lokale Sitzung), zusätzlich zur
 * gespeicherten Layer-Wahl der letzten Sitzung.
 * @module data/layerStartupDefaults
 */

/**
 * Diese Ebenen starten immer ausgeschaltet, auch wenn sie beim letzten Mal an
 * waren (Gruppe Schweiz › Topo und › MeteoSchweiz). Ein geteilter Link – und damit auch ein
 * Neuladen der Seite mit dem Zustand in der Adresszeile – schaltet sie
 * weiterhin ein.
 */
export const STARTUP_DISABLED_LAYER_IDS = Object.freeze([
  'ch-swissimage',
  'ch-landeskarte',
  'ch-swissalti3d-relief',
  'ch-swisssurface3d-relief',
  'ch-swissalti3d-raster',
  'ch-swisssurface3d-raster',
  'ch-meteoswiss-radar',
]);

/** Die gespeicherte Layer-Wahl ohne die Ebenen, die ausgeschaltet starten. */
export function withoutStartupDisabled(enabledLayerIds) {
  return (enabledLayerIds || []).filter(
    (id) => !STARTUP_DISABLED_LAYER_IDS.includes(id),
  );
}
