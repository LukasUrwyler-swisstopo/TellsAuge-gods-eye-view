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
  /** Werkzeug, dessen Pop-up (ToolWindow.vue) offen ist, oder null. */
  const windowId = shallowRef(null);
  /** Aufgeklappte Themen ("Suche", "Analyse" …); zu Beginn sind alle zu. */
  const openGroups = reactive({});
  let serial = 0;

  function toggleGroup(key) {
    if (openGroups[key]) delete openGroups[key];
    else openGroups[key] = true;
  }
  /** Nur dieses Thema aufklappen (Werkzeug im Ribbon gewählt). */
  function showGroup(key) {
    for (const other of Object.keys(openGroups)) if (other !== key) delete openGroups[other];
    openGroups[key] = true;
  }

  function setExpanded(id, open) {
    if (open) expanded[id] = true;
    else delete expanded[id];
  }

  function toggleExpanded(id) {
    setExpanded(id, !expanded[id]);
  }

  /** Werkzeug aufklappen und ins Bild rücken. */
  function reveal(id) {
    for (const other of Object.keys(expanded)) if (other !== id) delete expanded[other];
    setExpanded(id, true);
    // Ein anderes Werkzeug gewählt: sein Pop-up gehört nicht mehr dazu.
    if (windowId.value !== id) windowId.value = null;
    serial += 1;
    focus.value = { id, serial };
  }

  function openWindow(id) {
    windowId.value = id;
  }
  function closeWindow() {
    windowId.value = null;
  }

  return { openGroups, toggleGroup, showGroup, expanded, focus, windowId, openWindow, closeWindow, setExpanded, toggleExpanded, reveal };
});

/** Das Pane "Werkzeuge" öffnen und darin nur dieses Thema aufklappen (z.B. zur Attributtabelle). */
export function openToolGroup(key) {
  try {
    const chrome = usePanelChromeStore();
    if (chrome.panels[TOOL_PANE_ID]?.collapsed !== false) chrome.act('toggle', TOOL_PANE_ID);
    useToolPaneStore().showGroup(key);
  } catch (error) {
    console.warn('[Tools] tool pane not available:', error);
  }
}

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
