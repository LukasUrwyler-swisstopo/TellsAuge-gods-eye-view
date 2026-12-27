import { watch } from 'vue';
import { isArcgisTheme, subscribeArcgisTheme } from './arcgisTheme.js';
import { useLayerPanesStore } from './stores/layerPanes.js';
import { usePanelStore } from './stores/panels.js';
import { applicationPinia } from './vueRuntime.js';

/**
 * @file Die rechten Register folgen der Layerauswahl (Layout ArcGIS Pro).
 *
 * - Anzeige (`pp-toggles`) und Kontext (`global-context-panel`) sind immer da.
 * - CCTV und Strassenebene erscheinen nur mit ihrem Layer
 *   ({@link LAYER_BOUND_PANELS}); Wetter und Recent Imagery tun das schon
 *   von sich aus.
 * - Verschwindet das offene Register, geht "Anzeige" auf.
 * - Die Registerleiste scrollt mit dem Mausrad, wenn sie überläuft.
 * In den anderen Layouts bleibt alles wie bisher.
 * @module ui/rightPaneSync
 */

/** Register → Layer, der es braucht. */
export const LAYER_BOUND_PANELS = Object.freeze({
  'cctv-panel': 'cctv',
  'street-level-panel': 'street-level',
});

/** Das Register, das aufgeht, wenn das offene verschwindet. */
export const FALLBACK_PANEL_ID = 'pp-toggles';

/**
 * @param {object} options
 * @param {(panelId: string, collapsed: boolean, options?: object) => void} options.setPanelCollapsed
 * @param {Document} [options.doc]
 * @returns {{destroy: () => void}}
 */
export function initRightPaneSync({ setPanelCollapsed, doc = globalThis.document }) {
  const pinia = applicationPinia();
  const panes = useLayerPanesStore(pinia);
  const panels = usePanelStore(pinia);
  let arcgis = isArcgisTheme();
  let lastOpen = null;
  const quiet = { persist: false, syncShare: false };

  /** CCTV / Strassenebene ein- oder ausblenden; nur eigenes Ausblenden zurücknehmen. */
  function syncBoundPanels() {
    const enabled = new Set((panes.view?.layers || []).map((layer) => layer.id));
    for (const [panelId, layerId] of Object.entries(LAYER_BOUND_PANELS)) {
      const panel = doc?.getElementById(panelId);
      if (!panel) continue;
      if (arcgis && !enabled.has(layerId)) {
        if (panel.hidden) continue;
        // Erst zuklappen, damit es beim Wiederkehren nicht neben einem
        // anderen offenen Register aufgeht.
        if (!panel.classList.contains('collapsed')) setPanelCollapsed(panelId, true, quiet);
        panel.hidden = true;
        panel.dataset.hiddenByLayer = '1';
      } else if (panel.dataset.hiddenByLayer) {
        delete panel.dataset.hiddenByLayer;
        panel.hidden = false;
      }
    }
  }

  const stopPanes = watch(() => panes.view, syncBoundPanels);
  const stopRight = watch(
    () => panels.sides.right,
    (right) => {
      if (!arcgis) {
        lastOpen = null;
        return;
      }
      const open = right.filter((panel) => panel.open && panel.available).map((panel) => panel.id);
      // Ein zurückgekehrtes Register, das noch offen war: zu, das zuletzt
      // gewählte bleibt.
      if (open.length > 1) {
        const keep = open.includes(lastOpen) ? lastOpen : open[0];
        for (const id of open) if (id !== keep) setPanelCollapsed(id, true, quiet);
        lastOpen = keep;
        return;
      }
      if (open.length === 1) {
        lastOpen = open[0];
        return;
      }
      // Keins offen: weg (Layer abgewählt) → Anzeige; nur geschlossen → so lassen.
      const previous = lastOpen && right.find((panel) => panel.id === lastOpen);
      // Nach links verschoben (ui/paneArrangement.js) ist nicht verschwunden.
      const moved = panels.sides.left.some((panel) => panel.id === lastOpen);
      const vanished = lastOpen && !moved && (!previous || !previous.available);
      lastOpen = null;
      if (vanished) setPanelCollapsed(FALLBACK_PANEL_ID, false, { explicit: true });
    },
  );
  const offTheme = subscribeArcgisTheme((now) => {
    arcgis = now;
    syncBoundPanels();
  });

  // Überlaufende Registerleiste: das Mausrad scrollt sie seitwärts.
  const onWheel = (event) => {
    if (!arcgis) return;
    const rail = event.target?.closest?.('.gev-panel-rail .ui-rail');
    if (!rail || rail.scrollWidth <= rail.clientWidth + 1) return;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    rail.scrollLeft += event.deltaY;
    event.preventDefault();
  };
  doc?.addEventListener('wheel', onWheel, { passive: false });
  syncBoundPanels();

  return {
    destroy() {
      stopPanes();
      stopRight();
      offTheme();
      doc?.removeEventListener('wheel', onWheel);
      arcgis = false;
      syncBoundPanels();
    },
  };
}
