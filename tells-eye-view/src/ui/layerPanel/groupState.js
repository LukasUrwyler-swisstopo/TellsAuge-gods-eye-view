import { reactive } from 'vue';

/**
 * @file Klappzustand der Gruppen im Contents Pane, für alle Listen gemeinsam
 * und von aussen setzbar (z.B. von der Ansicht "Tell’s Auge").
 *
 * Alle Gruppen sind standardmässig zu, auch der Abschnitt "Basemap" (Schlüssel
 * `BASEMAP_OPEN`); gemerkt wird (pro Browser), welche offen sind.
 * @module ui/layerPanel/groupState
 */

const OPEN_GROUPS_KEY = 'gev:layer-groups-open:v1';
export const BASEMAP_OPEN = 'basemap:open';
/** Früherer Merker "Basemap zugeklappt" (damals standardmässig offen). */
const LEGACY_BASEMAP_CLOSED = 'basemap:closed';

function readOpenGroups() {
  try {
    const stored = JSON.parse(localStorage.getItem(OPEN_GROUPS_KEY) || '[]');
    return Array.isArray(stored)
      ? stored.map(String).filter((key) => key !== LEGACY_BASEMAP_CLOSED)
      : [];
  } catch {
    return [];
  }
}

/** Schlüssel der offenen Gruppen (Basemap: `BASEMAP_OPEN`). */
export const openGroups = reactive(new Set(readOpenGroups()));

function persist() {
  try {
    localStorage.setItem(OPEN_GROUPS_KEY, JSON.stringify([...openGroups]));
  } catch {
    /* Speicher nicht verfügbar: die Wahl gilt für diese Sitzung. */
  }
}

/** Eine Gruppe auf- oder zuklappen. */
export function toggleGroup(key) {
  if (openGroups.has(key)) openGroups.delete(key);
  else openGroups.add(key);
  persist();
}

/** Eine Gruppe aufklappen (z.B. "Temporäre Layer" mit einem neuen Ergebnis). */
export function openLayerGroup(key) {
  if (openGroups.has(key)) return;
  openGroups.add(key);
  persist();
}

/** Genau diese Gruppen öffnen (Projektdatei). */
export function setOpenGroups(keys) {
  openGroups.clear();
  for (const key of keys) openGroups.add(String(key));
  persist();
}

/** Alle Gruppen zuklappen, auch den Abschnitt "Basemap". */
export function collapseLayerGroups() {
  openGroups.clear();
  persist();
}

/**
 * Beim Start von "Tell’s Auge" offen: Schweiz und swisstopo (ihre
 * Untergruppen bleiben zu). "Hintergrund Modelle" (Basemap) bleibt zu.
 */
export const DEFAULT_OPEN_GROUPS = Object.freeze(['group:Switzerland', 'group:Switzerland/swisstopo']);

/** Alle Gruppen auf die Startvorgabe zurücksetzen (`DEFAULT_OPEN_GROUPS`). */
export function resetLayerGroups() {
  openGroups.clear();
  for (const key of DEFAULT_OPEN_GROUPS) openGroups.add(key);
  persist();
}
