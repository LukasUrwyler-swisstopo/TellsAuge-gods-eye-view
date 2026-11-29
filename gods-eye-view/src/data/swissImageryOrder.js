/**
 * @file Stapelreihenfolge der Schweizer Imagery-Ebenen, unabhängig von der
 * Reihenfolge des Einschaltens: Grundkarten zuunterst, darüber die Raster der
 * Spezialbefliegungen, zuoberst das Niederschlagsradar.
 * @module data/swissImageryOrder
 */

export const SWISS_IMAGERY_RANK = Object.freeze({
  /** SWISSIMAGE, Landeskarte, Reliefschattierungen. */
  base: 0,
  /** Hillshade und Orthofoto-Mosaike der Spezialbefliegungen. */
  survey: 1,
  /** Niederschlagsradar. */
  radar: 2,
});

/**
 * Eine Imagery-Ebene gemäss ihrem Rang einfügen: unter die erste Ebene mit
 * höherem Rang, sonst zuoberst. Ebenen ohne Rang (andere Teile der App)
 * bleiben, wo sie sind.
 * @param {object} collection Cesium-`ImageryLayerCollection`.
 * @param {object} layer Cesium-`ImageryLayer`.
 * @param {number} rank Wert aus `SWISS_IMAGERY_RANK`.
 */
export function addRankedImageryLayer(collection, layer, rank) {
  layer.gevSwissRank = rank;
  for (let index = 0; index < collection.length; index += 1) {
    const other = collection.get(index).gevSwissRank;
    if (typeof other === 'number' && other > rank) {
      collection.add(layer, index);
      return layer;
    }
  }
  collection.add(layer);
  return layer;
}
