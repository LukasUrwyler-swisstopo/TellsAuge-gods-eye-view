import { STARTUP_CAMERA, STARTUP_VISUAL_DEFAULTS } from './startupDefaults.js';
import { startView } from '../camera.js';
import { STARTUP_COLLAPSED_PANEL_IDS } from '../ui/panelStartupDefaults.js';
import { resetLayerGroups } from '../ui/layerPanel/groupState.js';

/**
 * @file Die Ansicht "Tell’s Auge", die einzige Ansicht der App.
 *
 * Layout ArcGIS Pro mit den eigenen Vorgaben, Stil "Normal", alle Layer aus,
 * nur die Basemap: am Aletschgletscher swisstopo 3D (Alpen im Bild), sonst
 * Google 3D (maps/basemapControl.js). Links ist das Contents Pane offen mit
 * allen Gruppen zugeklappt, auch "Basemap"; rechts sind alle Panes zu. Die
 * Kamera steht auf dem Aletschgletscher (`STARTUP_CAMERA`). Sie gilt zu
 * Beginn jeder Browser-Sitzung (firstRunExperience.js).
 * @module app/missionViews
 */

/**
 * Die Kamera auf die Startansicht setzen, ohne Anflug: die Ansicht entsteht
 * hinter der Ladeanzeige (app/startupChrome.js), ein Flug liesse Cesium nur
 * die Kachelanfragen zurückstellen. Ein laufender Flug wird abgebrochen.
 * @param {object} viewer Cesium-Viewer.
 * @returns {boolean} Ob die Startansicht gesetzt ist.
 */
export function showStartView(viewer, camera = STARTUP_CAMERA) {
  if (!viewer?.camera?.setView) return false;
  try {
    viewer.camera.cancelFlight?.();
    viewer.camera.setView(startView(camera));
    viewer.scene?.requestRender?.();
    return true;
  } catch (error) {
    console.warn('[Mission] start view not reached:', error);
    return false;
  }
}

/**
 * Alle Layer des Contents Pane ausschalten.
 * @returns {Promise<string[]>} Die Layer, die sich nicht ausschalten liessen.
 */
export async function disableAllLayers(dataManager) {
  const enabled = (dataManager?.getAll?.() || []).filter(
    (layer) => layer.enabled && layer.showInTogglePanel !== false,
  );
  const outcomes = await Promise.all(
    enabled.map(async ({ id }) => {
      try {
        await dataManager.setEnabled(id, false, { origin: 'user' });
        return { id, ok: !dataManager.isEnabled(id) };
      } catch {
        return { id, ok: false };
      }
    }),
  );
  return outcomes.filter((entry) => !entry.ok).map((entry) => entry.id);
}

/**
 * Die Ansicht "Tell’s Auge" herstellen.
 * @returns {Promise<{ok: boolean, failedLayerIds: string[]}>}
 */
export async function applyTellsAugeView({
  styleManager,
  dataManager,
  basemap,
}) {
  // Sauber beginnen: ein Kontext-Modus (Contacts, Space Missions) behielte
  // seine Layer.
  try {
    await styleManager?.setContextMode?.(null);
  } catch (error) {
    console.warn('[Mission] context mode not left:', error);
  }
  try {
    await styleManager?.applyStartupDefaults?.(STARTUP_VISUAL_DEFAULTS);
  } catch (error) {
    console.warn('[Mission] ArcGIS Pro look not applied:', error);
  }
  // Alle Layer des Contents Pane aus; nur die Basemap bleibt, ohne Dark
  // Canvas. Erst die Kamera auf die Startansicht: die Basemap richtet sich
  // nach dem Bild (Alpen im Bild: swisstopo 3D).
  const failedLayerIds = await disableAllLayers(dataManager);
  showStartView(styleManager?.viewer);
  basemap?.setDarkCanvas?.(false);
  try {
    await basemap?.selectDefault?.();
  } catch (error) {
    console.warn('[Mission] default basemap not selected:', error);
  }
  // Rechts alles zu, links das Contents Pane offen.
  for (const panelId of STARTUP_COLLAPSED_PANEL_IDS)
    styleManager?.setPanelCollapsed?.(panelId, true, { explicit: true });
  styleManager?.setPanelCollapsed?.('data-panel', false, { explicit: true });
  // Contents Pane: Schweiz und swisstopo offen, alles andere zu.
  resetLayerGroups();
  return { ok: failedLayerIds.length === 0, failedLayerIds };
}
