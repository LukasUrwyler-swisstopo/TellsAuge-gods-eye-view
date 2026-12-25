/**
 * @file Stapelreihenfolge der Imagery-Ebenen, unabhängig von der Reihenfolge
 * des Einschaltens.
 *
 * Eine Ebene mit Layer-Id folgt der Darstellungsreihenfolge des Contents
 * Pane (ui/layerPanel/drawOrder.js, über `setDrawRankProvider`): weiter oben
 * in der Liste = darüber gezeichnet. Ohne Layer-Id oder ohne Liste gilt der
 * feste Rang: Grundkarten zuunterst, darüber die Raster der
 * Spezialbefliegungen, darüber das Niederschlagsradar; Werkzeuge (Swipe)
 * zuoberst. Ebenen ganz ohne Rang (andere Teile der App) bleiben, wo sie sind.
 * @module data/swissImageryOrder
 */

export const SWISS_IMAGERY_RANK = Object.freeze({
  /** SWISSIMAGE, Landeskarte, Reliefschattierungen. */
  base: 0,
  /** Hillshade und Orthofoto-Mosaike der Spezialbefliegungen. */
  survey: 1,
  /** Niederschlagsradar. */
  radar: 2,
  /** Werkzeuge über allen Ebenen der Liste (Swipe). */
  tool: 1e6,
});

let rankProvider = null;
/** Sammlungen, in die gerankte Ebenen kamen (zum Umsortieren). */
const collections = new Set();
/** Wer von Änderungen der Sammlungen hören will (die 2D-Karte). */
const changeListeners = new Set();
const notifyChange = () => {
  for (const listener of [...changeListeners]) {
    try {
      listener();
    } catch (error) {
      console.warn('[Imagery] listener failed:', error);
    }
  }
};

/** Eine Sammlung merken und ihre Änderungen weitermelden (einmal je Sammlung). */
function track(collection) {
  if (!collection || collections.has(collection)) return;
  collections.add(collection);
  for (const name of ['layerAdded', 'layerRemoved', 'layerMoved', 'layerShownOrHidden'])
    collection[name]?.addEventListener?.(notifyChange);
}

/**
 * Bei jeder Änderung der gerankten Sammlungen (Ebene dazu, weg, verschoben,
 * gezeigt/versteckt) benachrichtigen; gibt das Abmelden zurück.
 */
export function onRankedImageryChange(listener) {
  if (typeof listener !== 'function') return () => {};
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

/**
 * Die Imagery-Ebenen mit Layer-Id aus allen gemerkten Sammlungen, mit ihrem
 * Rang (für die 2D-Karte, die dieselben Kachelquellen zeigt).
 * @returns {Array<{layer: object, layerId: string, rank: number}>}
 */
export function rankedImageryLayers() {
  const found = [];
  for (const collection of [...collections]) {
    if (!collection || collection.isDestroyed?.()) {
      collections.delete(collection);
      continue;
    }
    for (let index = 0; index < collection.length; index += 1) {
      const layer = collection.get(index);
      const rank = imageryRank(layer);
      if (layer?.gevDrawLayerId && typeof rank === 'number') found.push({ layer, layerId: layer.gevDrawLayerId, rank });
    }
  }
  return found;
}

/**
 * Den Rang je Layer-Id liefern (Darstellungsreihenfolge des Contents Pane);
 * null schaltet zurück auf die festen Ränge.
 * @param {((layerId: string) => number|null)|null} provider
 */
export function setDrawRankProvider(provider) {
  rankProvider = typeof provider === 'function' ? provider : null;
}

/**
 * Rang eines Layers in der Darstellungsreihenfolge des Contents Pane
 * (grösser = weiter oben), null ohne Rang. Data-Info und Info-XYZ ordnen
 * ihre Abschnitte danach: der oberste, sichtbare Layer zuerst.
 */
export function drawRankOf(layerId) {
  if (!layerId || !rankProvider) return null;
  try {
    const rank = rankProvider(layerId);
    return Number.isFinite(rank) ? rank : null;
  } catch {
    return null;
  }
}

/** Der gültige Rang einer Imagery-Ebene, oder undefined (ohne Rang). */
export function imageryRank(layer) {
  const id = layer?.gevDrawLayerId;
  if (id && rankProvider) {
    const rank = rankProvider(id);
    if (Number.isFinite(rank)) return rank + (layer.gevDrawOffset || 0);
  }
  return typeof layer?.gevSwissRank === 'number' ? layer.gevSwissRank : undefined;
}

/**
 * Eine Imagery-Ebene gemäss ihrem Rang einfügen: unter die erste Ebene mit
 * höherem Rang, sonst zuoberst.
 * @param {object} collection Cesium-`ImageryLayerCollection`.
 * @param {object} layer Cesium-`ImageryLayer`.
 * @param {number} rank Fester Rang (`SWISS_IMAGERY_RANK`), wenn die Liste fehlt.
 * @param {{layerId?: string, offset?: number}} [options] Layer-Id im Contents
 *   Pane und Versatz (0 … <1) mehrerer Ebenen eines Layers.
 */
export function addRankedImageryLayer(collection, layer, rank, { layerId = null, offset = 0 } = {}) {
  layer.gevSwissRank = rank;
  if (layerId) {
    layer.gevDrawLayerId = layerId;
    layer.gevDrawOffset = Math.min(0.999, Math.max(0, Number(offset) || 0));
  }
  track(collection);
  const own = imageryRank(layer);
  for (let index = 0; index < collection.length; index += 1) {
    const other = imageryRank(collection.get(index));
    if (typeof other === 'number' && other > own) {
      collection.add(layer, index);
      return layer;
    }
  }
  collection.add(layer);
  return layer;
}

/**
 * Die gerankten Ebenen einer Sammlung nach ihrem aktuellen Rang ordnen
 * (Einfügesortierung mit `lower`, damit Cesium nur Verschiebungen meldet).
 * Ungerankte Ebenen werden übersprungen.
 * @returns {number} Anzahl Verschiebungen.
 */
export function resortRankedImagery(collection) {
  if (!collection || collection.isDestroyed?.() || typeof collection.lower !== 'function') return 0;
  let moves = 0;
  for (let i = 1; i < collection.length; i += 1) {
    const layer = collection.get(i);
    const rank = imageryRank(layer);
    if (typeof rank !== 'number') continue;
    let index = i;
    for (;;) {
      let below = index - 1;
      while (below >= 0 && typeof imageryRank(collection.get(below)) !== 'number') below -= 1;
      if (below < 0 || imageryRank(collection.get(below)) <= rank) break;
      while (index > below) {
        collection.lower(layer);
        index -= 1;
        moves += 1;
      }
    }
  }
  return moves;
}

/** Alle bekannten Sammlungen neu ordnen (nach einer Änderung der Liste). */
export function resortAllRankedImagery() {
  let moves = 0;
  for (const collection of [...collections]) {
    if (!collection || collection.isDestroyed?.()) {
      collections.delete(collection);
      continue;
    }
    moves += resortRankedImagery(collection);
  }
  return moves;
}
