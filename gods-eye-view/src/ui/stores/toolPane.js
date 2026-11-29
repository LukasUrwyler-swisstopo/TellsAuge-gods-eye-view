import { defineStore } from 'pinia';
import { reactive, shallowRef } from 'vue';
import { usePanelChromeStore } from './panelChrome.js';

/** Das Pane "Werkzeuge" (LayerPanelsView.vue, ToolCatalog.vue). */
export const TOOL_PANE_ID = 'utilities-panel';

/**
 * @file Bereich "Werkzeuge": welche Werkzeuge aufgeklappt sind und welches
 * zuletzt im Ribbon gewählt wurde. Wird im Ribbon ein Werkzeug gewählt,
 * öffnet sich das Pane, das Werkzeug klappt auf und rückt ins Bild
 * (revealToolPane); die Einstellungen stehen dann dort statt in einem Pop-up.
 * @module ui/stores/toolPane
 */
export const useToolPaneStore = defineStore('gev-tool-pane', () => {
  /** Von Hand aufgeklappte Werkzeuge (Id → true). */
  const expanded = reactive({});
  /** Zuletzt gewähltes Werkzeug, mit Zähler: auch dasselbe rückt erneut ins Bild. */
  const focus = shallowRef(null);
  let serial = 0;

  function setExpanded(id, open) {
    if (open) expanded[id] = true;
    else delete expanded[id];
  }

  function toggleExpanded(id) {
    setExpanded(id, !expanded[id]);
  }

  /** Werkzeug aufklappen und ins Bild rücken. */
  function reveal(id) {
    setExpanded(id, true);
    serial += 1;
    focus.value = { id, serial };
  }

  return { expanded, focus, setExpanded, toggleExpanded, reveal };
});

/**
 * Das Pane "Werkzeuge" öffnen (falls zu) und Werkzeug `id` darin aufklappen.
 * Ohne Pinia/Pane (Tests, andere Layouts) geschieht nichts.
 */
export function revealToolPane(id) {
  try {
    const chrome = usePanelChromeStore();
    if (chrome.panels[TOOL_PANE_ID]?.collapsed !== false) chrome.act('toggle', TOOL_PANE_ID);
    useToolPaneStore().reveal(id);
  } catch (error) {
    console.warn('[Tools] tool pane not available:', error);
  }
}
