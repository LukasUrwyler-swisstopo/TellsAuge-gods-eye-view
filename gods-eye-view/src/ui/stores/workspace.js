import { defineStore } from 'pinia';
import { markRaw, shallowRef } from 'vue';

/**
 * @file Register neben "Normal" (Layout ArcGIS Pro): je Höhenprofil ein
 * Register "Höhenprofil - NAME", je erstellte Karte "Karte - TITEL" und das
 * Register "STAC-Monitor". Ein aktives Register legt seine Ansicht über die
 * Kartenfläche (WorkspaceView.vue); "Normal" zeigt wieder die Karte.
 * @module ui/stores/workspace
 */
export const useWorkspaceStore = defineStore('gev-workspace', () => {
  /** @type {import('vue').ShallowRef<Array<{id:string, kind:string, title:string, onClose?:Function}>>} */
  const tabs = shallowRef([]);
  /** Das gezeigte Register, oder null für die Karte ("Normal"). */
  const active = shallowRef(null);

  /** Ein Register anlegen (oder ersetzen) und zeigen. */
  function open(tab, { show = true } = {}) {
    const next = markRaw({ ...tab });
    const index = tabs.value.findIndex((entry) => entry.id === tab.id);
    tabs.value =
      index >= 0
        ? tabs.value.map((entry, i) => (i === index ? next : entry))
        : [...tabs.value, next];
    if (show) active.value = tab.id;
  }

  /** Ein Register zeigen, oder mit null die Karte. */
  function activate(id) {
    active.value = id && tabs.value.some((entry) => entry.id === id) ? id : null;
  }

  /** Ein Register schliessen; sein Besitzer räumt auf (`onClose`). */
  function close(id) {
    const tab = tabs.value.find((entry) => entry.id === id);
    if (!tab) return;
    tabs.value = tabs.value.filter((entry) => entry.id !== id);
    if (active.value === id) active.value = null;
    try {
      tab.onClose?.();
    } catch (error) {
      console.warn('[Workspace] tab close failed:', error);
    }
  }

  return { tabs, active, open, activate, close };
});
