import { reactive } from 'vue';
import { usePanelChromeStore } from '../stores/panelChrome.js';

/**
 * @file Zustand des Contents Pane nach dem Vorbild von ArcGIS Pro: Register
 * (Darstellungsreihenfolge, Quelle, Auswahl …), Suche, gewählter Layer, Menü
 * der rechten Maustaste. Die Layerliste (LayerRows.vue) wird für sich
 * gezeichnet; dieser Zustand verbindet sie mit den übrigen Teilen.
 * @module ui/layerPanel/contentsState
 */

export const contents = reactive({
  tab: 'drawing',
  search: '',
  /** Schlüssel des gewählten Eintrags: Layer-Id oder `Layer-Id/Unterzeile`. */
  selected: null,
  /** `{x, y, target}` oder null (LayerMenu.vue). */
  menu: null,
  /** Eintrag, dessen Name gleich umbenannt wird (RowSublayers.vue). */
  renaming: null,
  /** Im Register "Symbology" aufzuklappen: `{key, serial}`. */
  symbology: null,
});

/** Zugeklappte Layerzeilen (Symbole, Regler); ohne Eintrag offen. */
export const closedRows = reactive(new Set());
export function toggleRow(key) {
  if (closedRows.has(key)) closedRows.delete(key);
  else closedRows.add(key);
}

export const rowKey = (layerId, subId = null) => (subId ? `${layerId}/${subId}` : layerId);
/** Id des Vektor-Layers im Hub zu einer Zeile, oder null (features/featureHub.js). */
export const hubIdOf = (layerId, subId) => (subId ? (layerId === 'drawings' ? 'drawings' : String(subId).replace(/^file:/, '')) : layerId === 'drawings' ? 'drawings' : null);

export function openMenu(event, target) {
  event.preventDefault();
  event.stopPropagation();
  // Mit der Menütaste gibt es keine Zeigerstelle: unter dem Eintrag.
  const box = event.currentTarget?.getBoundingClientRect?.();
  const keyboard = !event.clientX && !event.clientY && box;
  contents.selected = target.subId || !target.key ? rowKey(target.layerId, target.subId) : target.key;
  contents.menu = { x: keyboard ? box.left + 24 : event.clientX, y: keyboard ? box.top + 20 : event.clientY, target, from: event.target };
}

/** Ein Register rechts öffnen, falls es zu ist. */
export function openPane(panelId) {
  const chrome = usePanelChromeStore();
  if (chrome.panels[panelId]?.collapsed !== false) chrome.act('toggle', panelId);
}

/** Der Eintrag im Register "Symbology" zu einer Zeile, oder null (`items`: settings/activeLayerSettings.js). */
export function symbologyKeyOf(items, layerId, subId = null) {
  if (!layerId) return null;
  const id = String(subId ?? '').replace(/^file:/, '');
  const keys = subId ? [`vector:${id}`, `raster:${id}`, `import:${id}`, `result:${id}`, `sub:${layerId}|${id}`] : [`layer:${layerId}`];
  if (layerId === 'drawings') keys.unshift('vector:drawings');
  return keys.find((key) => items?.some((item) => item.key === key)) ?? null;
}

let serial = 0;
/** Das Register "Symbology" öffnen und den Layer darin aufklappen. */
export function showSymbology(key) {
  openPane('symbology-panel');
  contents.symbology = { key, serial: (serial += 1) };
}
