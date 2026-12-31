import { mercatorPixel } from '../app/introImagery.js';
import { readCogTile } from '../data/cogReader.js';

/**
 * @file Farben für Splats, deren Punktwolke kein RGB hat (swisstopo bis 2025):
 * aus dem Orthofoto derselben Befliegung (COG) oder aus SWISSIMAGE. Gelesen
 * werden nur die Kacheln unter den Punkten, in der Stufe, die zum Punktabstand passt.
 * Ein Orthofoto kennt nur die Sicht von oben: Senkrechte Wände und die Unterseite
 * von Bäumen erhalten die Farbe der Kante darüber.
 * @module gisTools/splatColors
 */

const MAX_TILES = 400;
const PARALLEL = 6;
const TILE = 256;
const SWISSIMAGE = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857';

/** Punkte nach Kachel ordnen und jede Kachel einmal lesen. */
async function paint(groups, load, take, { signal, onProgress }) {
  const list = [...groups];
  let [next, done, painted] = [0, 0, 0];
  let trouble = null;
  const worker = async () => {
    for (let i = next++; i < list.length; i = next++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const [key, points] = list[i];
      let tile = null;
      try {
        tile = await load(key);
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        trouble = error;
      }
      if (tile) for (const p of points) painted += take(tile, key, p);
      done += 1;
      onProgress(done / list.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, list.length) }, worker));
  if (!painted && trouble) throw trouble;
  return painted;
}

const groupBy = (count, keyOf) => {
  const groups = new Map();
  for (let i = 0; i < count; i += 1) {
    const key = keyOf(i);
    if (key < 0) continue;
    const list = groups.get(key);
    if (list) list.push(i);
    else groups.set(key, [i]);
  }
  return groups;
};

/** Farbe einer Kachel (RGBA) übernehmen; 0, wo das Bild leer ist. */
function put(rgb, i, data, o) {
  if (!data[o + 3]) return 0;
  rgb[i * 4] = data[o];
  rgb[i * 4 + 1] = data[o + 1];
  rgb[i * 4 + 2] = data[o + 2];
  rgb[i * 4 + 3] = 255;
  return 1;
}

/**
 * Farben aus einem Orthofoto-COG im selben Bezugssystem wie die Splats.
 * @returns {Promise<{rgb: Uint8Array, share: number}>} RGBA je Splat (Alpha 0 = kein Bild) und Anteil mit Farbe
 */
export async function colorsFromCog(cog, { count, pos, origin, spacing }, { fetchImpl, signal, onProgress = () => {}, readTile = readCogTile } = {}) {
  const rgb = new Uint8Array(count * 4);
  let groups;
  let level;
  let stage;
  const at = (i) => {
    const col = Math.floor((pos[i * 3] + origin[0] - cog.originX) / stage.pixelSize);
    const row = Math.floor((cog.originY - pos[i * 3 + 1] - origin[1]) / stage.pixelSize);
    return col < 0 || row < 0 || col >= stage.width || row >= stage.height ? null : [col, row];
  };
  // Gröbste Stufe, deren Bildpunkte noch feiner als der Punktabstand sind; bei zu vielen Kacheln gröber.
  level = Math.max(0, cog.levels.findLastIndex((entry) => entry.pixelSize <= Math.max(spacing, cog.levels[0].pixelSize)));
  for (; ; level += 1) {
    stage = cog.levels[level];
    groups = groupBy(count, (i) => {
      const cell = at(i);
      return cell ? Math.floor(cell[1] / stage.tileHeight) * 65536 + Math.floor(cell[0] / stage.tileWidth) : -1;
    });
    if (groups.size <= MAX_TILES || level + 1 >= cog.levels.length) break;
  }
  const painted = await paint(
    groups,
    (key) => readTile(cog, level, key % 65536, Math.floor(key / 65536), { fetchImpl, signal, bands: 'rgb' }),
    (data, _key, i) => {
      const [col, row] = at(i);
      return put(rgb, i, data, ((row % stage.tileHeight) * stage.tileWidth + (col % stage.tileWidth)) * 4);
    },
    { signal, onProgress },
  );
  return { rgb, share: painted / count };
}

/** Eine Kachel als RGBA; Weiss ist SWISSIMAGE ausserhalb seines Gebiets. */
async function loadPhotoTile(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) return null;
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = new OffscreenCanvas(TILE, TILE);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const { data } = context.getImageData(0, 0, TILE, TILE);
  for (let o = 0; o < data.length; o += 4) if (Math.min(data[o], data[o + 1], data[o + 2]) > 253) data[o + 3] = 0;
  return data;
}

/**
 * Farben aus SWISSIMAGE (neuster Stand, nicht das Datum der Punktwolke).
 * @param {(x: number, y: number) => number[]} inverse Koordinaten → Länge, Breite
 */
export async function colorsFromSwissimage({ count, pos, origin, spacing }, inverse, { signal, onProgress = () => {}, loadTile = loadPhotoTile } = {}) {
  const rgb = new Uint8Array(count * 4);
  const [, latitude] = inverse(origin[0], origin[1]);
  let z = Math.max(8, Math.min(20, Math.ceil(Math.log2((156_543 * Math.cos((latitude * Math.PI) / 180)) / spacing))));
  // Weltpixel der Stufe 20, für gröbere Stufen geteilt.
  const world = new Float64Array(count * 2);
  for (let i = 0; i < count; i += 1) {
    const [lon, lat] = inverse(pos[i * 3] + origin[0], pos[i * 3 + 1] + origin[1]);
    world.set(mercatorPixel(lat, lon, 20), i * 2);
  }
  let groups;
  let scale;
  for (; ; z -= 1) {
    scale = 2 ** (z - 20);
    groups = groupBy(count, (i) => Math.floor((world[i * 2 + 1] * scale) / TILE) * 2 ** 20 + Math.floor((world[i * 2] * scale) / TILE));
    if (groups.size <= MAX_TILES || z <= 8) break;
  }
  const painted = await paint(
    groups,
    (key) => loadTile(`${SWISSIMAGE}/${z}/${key % 2 ** 20}/${Math.floor(key / 2 ** 20)}.jpeg`, signal),
    (data, _key, i) => put(rgb, i, data, ((Math.floor(world[i * 2 + 1] * scale) % TILE) * TILE + (Math.floor(world[i * 2] * scale) % TILE)) * 4),
    { signal, onProgress },
  );
  return { rgb, share: painted / count };
}
