import { defineStore } from 'pinia';
import { markRaw, shallowRef } from 'vue';

/**
 * Die eingeschalteten Layer, wie das Contents Pane sie zeigt (in seiner
 * Reihenfolge), und die gewählte Basemap: daraus leiten sich die rechten
 * Register ab (Layer-Kontext, ein Register je Layer, CCTV/Strassenebene).
 * Veröffentlicht von ui/layerPanel.js bei jedem Neuzeichnen.
 *
 * `view`: `{ basemap, layers: [{id, name, icon, meta, count, toggle,
 * controls}], actions: {toggle, chip, slider, listItem} }` oder null.
 */
export const useLayerPanesStore = defineStore('gev-layer-panes', () => {
  const view = shallowRef(null);
  function publish(next) {
    view.value = next && markRaw(next);
  }
  return { view, publish };
});
