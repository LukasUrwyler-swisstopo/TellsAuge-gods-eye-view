/**
 * @file Darstellungsreihenfolge des Contents Pane, wie "Nach
 * Darstellungsreihenfolge auflisten" in ArcGIS Pro: Was in der Liste weiter
 * oben steht, wird im Viewer darüber gezeichnet.
 *
 * Ein Baum aus Group Layern und Layern (aus den Gruppen des Contents Pane,
 * ui/layerPanel.js `PANEL_GROUPS`). Verschoben wird nur unter Geschwistern:
 * ein Layer bleibt in seinem Group Layer, ein Group Layer in seinem
 * übergeordneten. Die eigene Reihenfolge wird je Group Layer im Browser
 * gemerkt; was sie nicht nennt (neue Layer), steht in der Vorgabe-Reihenfolge
 * dahinter.
 *
 * `rankOf(layerId)` gibt den Rang für die Darstellung (grösser = weiter oben);
 * die Rasterebenen fragen ihn über data/swissImageryOrder.js ab.
 * @module ui/layerPanel/drawOrder
 */

/** Wurzel des Baums: die obersten Group Layer. */
export const ROOT_KEY = 'root';
/** Ränge der Liste beginnen hier, über den festen Rängen ohne Layer-Id. */
export const DRAW_RANK_BASE = 100;
const STORAGE_KEY = 'gev:layer-draw-order:v1';

/** Schlüssel eines Group Layers aus seinem Pfad (wie die Überschriften). */
export const groupKey = (path) => `group:${path.join('/')}`;

function browserStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * @param {object} options
 * @param {Array<{id: string, path: string[]}>} options.entries Layer in
 *   Vorgabe-Reihenfolge mit dem Pfad ihrer Group Layer.
 * @param {string[]} [options.otherPath] Group Layer für unbekannte Layer.
 * @param {Array<[string, string]>} [options.movedGroups] Umbenannte oder
 *   verschobene Group Layer (alter, neuer Schlüssel) für gemerkte Reihenfolgen.
 * @param {Storage|null} [options.storage]
 */
export function createDrawOrder({
  entries = [],
  otherPath = ['Other layers'],
  movedGroups = [],
  storage = browserStorage(),
} = {}) {
  /** Kinder je Knoten in der Vorgabe-Reihenfolge. */
  const defaults = new Map([[ROOT_KEY, []]]);
  const parents = new Map();
  const kinds = new Map();
  const listeners = new Set();
  let flatCache = null;

  function addChild(parent, key, kind) {
    if (parents.has(key)) return;
    parents.set(key, parent);
    kinds.set(key, kind);
    if (!defaults.has(parent)) defaults.set(parent, []);
    defaults.get(parent).push(key);
    if (kind === 'group' && !defaults.has(key)) defaults.set(key, []);
  }
  function addLayer(id, path) {
    let parent = ROOT_KEY;
    for (let level = 0; level < path.length; level += 1) {
      const key = groupKey(path.slice(0, level + 1));
      addChild(parent, key, 'group');
      parent = key;
    }
    addChild(parent, id, 'layer');
  }
  for (const { id, path } of entries) addLayer(id, path?.length ? path : otherPath);

  function readStored() {
    try {
      const stored = JSON.parse(storage?.getItem(STORAGE_KEY) || '{}');
      if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
      const clean = {};
      for (const [parent, list] of Object.entries(stored))
        if (Array.isArray(list)) clean[parent] = list.map(String);
      return clean;
    } catch {
      return {};
    }
  }
  /**
   * Gemerkte Reihenfolgen auf verschobene Group Layer umschreiben: am alten
   * Platz steht der neue Vorfahr unter demselben Group Layer; die Reihenfolge
   * der verschobenen untereinander gilt in ihrem neuen Group Layer weiter.
   */
  function migrate(stored) {
    const renamed = new Map(movedGroups);
    const out = {};
    for (const [oldParent, list] of Object.entries(stored)) {
      const parent = renamed.get(oldParent) ?? oldParent;
      const next = [];
      for (const oldKey of list) {
        let key = renamed.get(oldKey) ?? oldKey;
        while (key !== oldKey && parents.has(key) && parents.get(key) !== parent) {
          const inner = parents.get(key);
          if (inner === ROOT_KEY) break;
          if (!stored[inner]) (out[inner] ??= []).push(key);
          key = inner;
        }
        if (!next.includes(key)) next.push(key);
      }
      out[parent] = next;
    }
    return out;
  }
  let user = migrate(readStored());

  function persist() {
    try {
      if (Object.keys(user).length) storage?.setItem(STORAGE_KEY, JSON.stringify(user));
      else storage?.removeItem(STORAGE_KEY);
    } catch {
      /* Speicher nicht verfügbar: die Reihenfolge gilt für diese Sitzung. */
    }
  }

  function notify() {
    flatCache = null;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        console.warn('[DrawOrder] listener failed:', error);
      }
    }
  }

  /** Die Kinder eines Knotens, oberstes zuerst. */
  function children(parent) {
    const list = defaults.get(parent) || [];
    const stored = user[parent];
    if (!stored?.length) return [...list];
    const index = new Map(stored.map((key, position) => [key, position]));
    const at = (key) => (index.has(key) ? index.get(key) : stored.length + list.indexOf(key));
    return [...list].sort((a, b) => at(a) - at(b));
  }

  /** Alle Layer-Ids in Darstellungsreihenfolge (oberster zuerst). */
  function flat() {
    if (flatCache) return flatCache;
    const out = [];
    const walk = (parent) => {
      for (const key of children(parent)) {
        if (kinds.get(key) === 'layer') out.push(key);
        else walk(key);
      }
    };
    walk(ROOT_KEY);
    flatCache = out;
    return out;
  }

  /** Einen unbekannten Layer aufnehmen (unter `otherPath`). */
  function ensure(id) {
    if (parents.has(id)) return;
    addLayer(id, otherPath);
    flatCache = null;
  }

  function commit(parent, list) {
    user = { ...user, [parent]: list };
    persist();
    notify();
  }

  /**
   * Einen Layer oder Group Layer vor bzw. hinter ein Geschwister legen.
   * Ein Ziel unter einem anderen Group Layer wird abgelehnt.
   * @returns {boolean} ob sich etwas geändert hat
   */
  function move(key, { before = null, after = null } = {}) {
    const parent = parents.get(key);
    const target = before ?? after;
    if (!parent || !target || target === key || parents.get(target) !== parent) return false;
    const current = children(parent);
    const list = current.filter((entry) => entry !== key);
    let index = list.indexOf(target);
    if (index < 0) return false;
    if (!before) index += 1;
    list.splice(index, 0, key);
    if (list.every((entry, position) => entry === current[position])) return false;
    commit(parent, list);
    return true;
  }

  return {
    children,
    flat,
    ensure,
    /** Position eines Layers in der Liste (unbekannte kommen ans Ende). */
    indexOf(id) {
      ensure(id);
      return flat().indexOf(id);
    },
    /** Rang für die Darstellung (oben = grösser), null für Layer ausserhalb der Liste. */
    rankOf(id) {
      if (kinds.get(id) !== 'layer') return null;
      const list = flat();
      const index = list.indexOf(id);
      return index < 0 ? null : DRAW_RANK_BASE + (list.length - index);
    },
    parentOf: (key) => parents.get(key) ?? null,
    kindOf: (key) => kinds.get(key) ?? null,
    move,
    /**
     * Um ein sichtbares Geschwister nach oben (−1) oder unten (+1) schieben
     * (Tastatur: Alt+↑/↓). `isVisible` überspringt verborgene Geschwister.
     */
    moveBy(key, delta, isVisible = () => true) {
      const parent = parents.get(key);
      if (!parent || !delta) return false;
      const visible = children(parent).filter((entry) => entry === key || isVisible(entry));
      const index = visible.indexOf(key);
      const target = visible[index + Math.sign(delta)];
      if (index < 0 || !target) return false;
      return move(key, delta < 0 ? { before: target } : { after: target });
    },
    /** Ob eine eigene Reihenfolge gilt. */
    get customized() {
      return Object.keys(user).length > 0;
    },
    /** Zurück zur Vorgabe-Reihenfolge. */
    reset() {
      if (!Object.keys(user).length) return false;
      user = {};
      persist();
      notify();
      return true;
    },
    /** Die eigene Reihenfolge als Wert (Projektdatei). */
    snapshot: () => structuredClone(user),
    restore(saved) {
      const clean = {};
      for (const [parent, list] of Object.entries(saved ?? {})) if (Array.isArray(list)) clean[parent] = list.map(String);
      user = migrate(clean);
      persist();
      notify();
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
