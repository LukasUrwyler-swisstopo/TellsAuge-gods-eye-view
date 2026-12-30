/**
 * @file Aus dem Contents Pane entfernte Katalog-Layer (rechte Maustaste ▸
 * "Layer entfernen"), z.B. swisstopo-Layer. Sie sind ausgeschaltet und ohne
 * Zeile, bis man sie zuunterst im Contents Pane wieder einfügt oder sie sonst
 * eingeschaltet werden (z.B. "Zoom to Asset"). Gilt für die Sitzung und in der
 * Projektdatei. Temporäre und importierte Layer stehen nicht hier: sie werden
 * gelöscht.
 * @module ui/layerPanel/removedLayers
 */

export function createRemovedLayers() {
  const ids = new Set();
  const listeners = new Set();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    get size() {
      return ids.size;
    },
    has: (id) => ids.has(id),
    list: () => [...ids],
    add(id) {
      if (ids.has(id)) return;
      ids.add(id);
      notify();
    },
    /** Wieder eingeschaltete Layer zurücknehmen, ohne Meldung (der Aufrufer zeichnet gerade). */
    reclaim(enabledIds) {
      for (const id of enabledIds) ids.delete(id);
    },
    /** Genau diese Layer (Projektdatei); ohne Angabe: alle wieder einfügen. */
    set(next = []) {
      if (!ids.size && !next.length) return;
      ids.clear();
      for (const id of next) ids.add(String(id));
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const removedLayers = createRemovedLayers();
