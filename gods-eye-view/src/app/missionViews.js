import * as Cesium from 'cesium';
import { STARTUP_CAMERA, STARTUP_VISUAL_DEFAULTS } from './startupDefaults.js';
import { startView } from '../camera.js';
import { STARTUP_COLLAPSED_PANEL_IDS } from '../ui/panelStartupDefaults.js';
import { resetLayerGroups } from '../ui/layerPanel/groupState.js';

/**
 * @file Die Ansicht "Tell’s Auge", die einzige Ansicht der App.
 *
 * Layout ArcGIS Pro mit den eigenen Vorgaben, Stil "Normal", alle Layer aus,
 * nur die Basemap Google 3D (auch in der Schweiz). Links ist das Contents
 * Pane offen mit allen Gruppen zugeklappt, auch "Basemap"; rechts sind alle
 * Panes zu. Die Kamera fliegt zum Bundeshaus (`STARTUP_CAMERA`). Sie gilt zu
 * Beginn jeder Browser-Sitzung (firstRunExperience.js).
 * @module app/missionViews
 */

/** Dauer des Anflugs zur Startansicht in Sekunden (wie ein Share-Link). */
const START_FLIGHT_SECONDS = 3;

/** Steht die Kamera schon (fast) in der Pose? Dann braucht es keinen Flug. */
function atView(camera, view) {
  const position = camera?.positionWC ?? camera?.position;
  if (!position || !Number.isFinite(camera.heading) || !Number.isFinite(camera.pitch)) return false;
  return (
    Cesium.Cartesian3.distance(position, view.destination) < 5 &&
    Math.abs(Cesium.Math.negativePiToPi(camera.heading - view.orientation.heading)) < 0.01 &&
    Math.abs(camera.pitch - view.orientation.pitch) < 0.01
  );
}

/**
 * Zur Startansicht fliegen. Am Ende wird die Pose genau gesetzt, wie es ein
 * Share-Link tut; eine Eingabe während des Flugs bricht ihn ab. Steht die
 * Kamera schon dort (Start ohne Share-Link), wird nicht nochmals geflogen:
 * ein Flug liesse Cesium die Kachelanfragen zurückstellen.
 * @param {object} viewer Cesium-Viewer.
 * @returns {boolean} Ob die Startansicht gesetzt oder ein Flug begonnen hat.
 */
export function flyToStartView(viewer, camera = STARTUP_CAMERA) {
  if (!viewer?.camera?.flyTo) return false;
  const view = startView(camera);
  if (atView(viewer.camera, view)) {
    viewer.camera.setView(view);
    viewer.scene?.requestRender?.();
    return true;
  }
  try {
    viewer.camera.flyTo({
      ...view,
      duration: START_FLIGHT_SECONDS,
      easingFunction: Cesium.EasingFunction.CUBIC_IN_OUT,
      complete: () => {
        if (viewer.isDestroyed?.()) return;
        viewer.camera.setView(view);
        viewer.scene?.requestRender?.();
      },
    });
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
  // Alle Layer des Contents Pane aus; nur die Basemap Google 3D bleibt, ohne
  // Dark Canvas.
  const failedLayerIds = await disableAllLayers(dataManager);
  basemap?.setDarkCanvas?.(false);
  try {
    await basemap?.selectDefault?.();
  } catch (error) {
    console.warn('[Mission] Google 3D not selected:', error);
  }
  // Rechts alles zu, links das Contents Pane offen.
  for (const panelId of STARTUP_COLLAPSED_PANEL_IDS)
    styleManager?.setPanelCollapsed?.(panelId, true, { explicit: true });
  styleManager?.setPanelCollapsed?.('data-panel', false, { explicit: true });
  // Contents Pane: Schweiz und swisstopo offen, alles andere zu.
  resetLayerGroups();
  // Zum Bundeshaus (Startansicht).
  flyToStartView(styleManager?.viewer);
  return { ok: failedLayerIds.length === 0, failedLayerIds };
}
