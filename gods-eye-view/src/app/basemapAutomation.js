/**
 * @file Dark Canvas folgt "Zoom to Asset" (STAC-Item/Asset-Register).
 *
 * Zeigt "Zoom to Asset" ein Asset im Viewer (Punktwolke, DOP, DSM …), geht
 * Dark Canvas an; es geht wieder aus, wenn keine der so gezeigten Ebenen mehr
 * an ist. Nur dieser Knopf schaltet: eine Ebene, die im Contents Pane
 * eingeschaltet wird, lässt die Basemap, wie sie ist (Vorgabe von Lukas,
 * 2026-12-01).
 *
 * Layer der Gruppe "swisstopo" schalten die Basemap nicht um (Vorgabe von
 * Lukas, 2026-11-30): in Bern bliebe sonst statt des Google-3D-Modells des
 * Bundeshauses swisstopo 3D. swisstopo 3D wählt nur die Alpen-Regel
 * (maps/alpsZone.js, maps/basemapControl.js) bzw. Swipe; die Raster liegen
 * auch auf Google 3D (Imagery auf dem Kachelsatz).
 *
 * Was von Hand gewählt wurde, schaltet nur die Hand zurück
 * (maps/basemapControl.js). Massgebend ist der Zustand des Layer-Managers
 * (`isEnabled`), nicht die blosse Absicht: eine Ebene, die sich nicht
 * einschalten lässt, schaltet nichts um.
 * @module app/basemapAutomation
 */

/**
 * Dark Canvas für "Zoom to Asset".
 * @param {object} options
 * @param {object} options.dataManager Layer-Manager (`subscribe`, `isEnabled`).
 * @param {object|null} options.basemap Basemap-Steuerung
 *   (`requestAutoDarkCanvas`, `releaseAutoDarkCanvas`).
 * @returns {{shown: (layerId: string) => boolean, destroy: () => void}}
 */
export function createZoomDarkCanvas({ dataManager, basemap }) {
  /** Ebenen, die "Zoom to Asset" gezeigt hat und die noch an sind. */
  const layers = new Set();
  let destroyed = false;

  const isOn = (id) => {
    try {
      return dataManager?.isEnabled?.(id) === true;
    } catch {
      return false;
    }
  };
  const call = (method) => {
    try {
      basemap?.[method]?.();
    } catch (error) {
      console.warn(`[Basemap] Dark Canvas (${method}) failed:`, error);
    }
  };

  const off =
    typeof dataManager?.subscribe === 'function'
      ? dataManager.subscribe((change) => {
          if (destroyed || change?.type !== 'visibility') return;
          if (!layers.has(change.layerId) || isOn(change.layerId)) return;
          layers.delete(change.layerId);
          if (!layers.size) call('releaseAutoDarkCanvas');
        })
      : null;

  return {
    /**
     * "Zoom to Asset" zeigt die Ebene `layerId` im Viewer: Dark Canvas an.
     * @returns {boolean} false, wenn die Ebene nicht an ist.
     */
    shown(layerId) {
      if (destroyed || !basemap || !layerId || !isOn(layerId)) return false;
      layers.add(layerId);
      call('requestAutoDarkCanvas');
      return true;
    },
    destroy() {
      destroyed = true;
      layers.clear();
      if (typeof off === 'function') off();
    },
  };
}
