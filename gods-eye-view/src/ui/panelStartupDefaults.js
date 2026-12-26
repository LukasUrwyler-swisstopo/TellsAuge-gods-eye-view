/**
 * @file Klappzustand der Seiten-Panels beim Start (Tell’s Auge).
 *
 * Die Panels der rechten Seite (Anzeige, CCTV, Strassenebene, Kontext und
 * was darin aufgeht) starten ohne Share-Link immer eingeklappt, auch wenn sie
 * beim letzten Mal offen waren. Während der Sitzung lassen sie sich wie
 * gewohnt öffnen und schliessen; ein Share-Link bringt seinen eigenen Zustand
 * mit. Links ist "Datenebenen" (Contents Pane) beim Start immer offen und
 * vorne, wie in der Ansicht "Tell’s Auge": "Werkzeuge" und "Einstellungen"
 * beginnen deshalb zu, auch wenn sie beim letzten Mal offen waren.
 * @module ui/panelStartupDefaults
 */

export const STARTUP_COLLAPSED_PANEL_IDS = Object.freeze([
  // Links: Werkzeuge (ui/stores/toolPane.js) und Einstellungen.
  'utilities-panel',
  'settings-panel',
  'pp-toggles',
  'cctv-panel',
  'street-level-panel',
  'global-context-panel',
  'symbology-panel',
  'weather-panel',
  'recent-imagery-panel',
  'radio-panel',
]);

/** Diese Panels beginnen ohne Share-Link immer offen. */
export const STARTUP_OPEN_PANEL_IDS = Object.freeze(['data-panel']);

/** Ob ein Panel beim Start (ohne Share-Link) offen beginnt. */
export const startsOpen = (panelId) => STARTUP_OPEN_PANEL_IDS.includes(panelId);

/** Ob ein Panel beim Start (ohne Share-Link) eingeklappt beginnt. */
export const startsCollapsed = (panelId) =>
  STARTUP_COLLAPSED_PANEL_IDS.includes(panelId);
