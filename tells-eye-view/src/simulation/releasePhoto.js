import { mercatorPixel } from '../app/introImagery.js';
import { nearestIndex } from './slideMotion.js';

/**
 * @file Farben der Abbruchmasse für die 3D-Animation: das Luftbild SWISSIMAGE
 * (swisstopo, neuster Stand) über dem Abbruchgebiet, entzerrt auf ein Quadrat
 * in den Koordinaten der Rechnung. Es zählen nur Bildpunkte im Abbruchgebiet;
 * daneben steht das am Rand gespiegelte Bild, damit weder Wald noch Wiese von
 * nebenan in die Masse gerät.
 * @module simulation/releasePhoto
 */

const URL_ROOT = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857';
const TILE = 256;
const MAX_LEVEL = 20;
const MAX_TILES = 49;
/** Bildpunkte je Seite (Zweierpotenz: verkleinerte Stufen gegen Flimmern). */
export const PHOTO = 1024;
/** Stützstellen je Seite für die Entzerrung. */
const NODES = 16;

/** Kachelstufe und Kachelbereich für ein Rechteck [W, S, E, N] in Grad mit der Breite `metres`. */
export function photoTiles([west, south, east, north], metres, size = PHOTO) {
  const wanted = Math.log2((156_543 * Math.cos((((south + north) / 2) * Math.PI) / 180)) / (metres / size));
  let z = Math.max(8, Math.min(MAX_LEVEL, Math.round(wanted)));
  for (; ; z -= 1) {
    const [left, top] = mercatorPixel(north, west, z).map((v) => Math.floor(v / TILE));
    const [right, bottom] = mercatorPixel(south, east, z).map((v) => Math.floor(v / TILE));
    const [cols, rows] = [right - left + 1, bottom - top + 1];
    if (cols * rows <= MAX_TILES || z <= 8) return { z, left, top, cols, rows };
  }
}

/**
 * Bildpunkte ausserhalb des Abbruchgebiets oder ohne Bild ersetzen (am Ort).
 * @param {Uint8ClampedArray} data RGBA, Alpha 0 = kein Bild
 * @param {(index: number) => boolean} inside
 * @returns {number[]|null} mittlere Farbe (0 … 1); null, wenn das Bild fehlt
 */
export function keepInside(data, size, inside) {
  const sum = [0, 0, 0];
  let [wanted, found] = [0, 0];
  const good = new Uint8Array(size * size);
  for (let i = 0; i < good.length; i += 1) {
    if (!inside(i)) continue;
    wanted += 1;
    const o = i * 4;
    // Ganz weiss ist SWISSIMAGE ausserhalb seines Gebiets.
    if (!data[o + 3] || Math.min(data[o], data[o + 1], data[o + 2]) > 253) continue;
    good[i] = 1;
    found += 1;
    for (let k = 0; k < 3; k += 1) sum[k] += data[o + k];
  }
  if (!found || found < 0.5 * wanted) return null;
  const near = nearestIndex((i) => good[i] === 1, size, size);
  /** Am nächsten Bildpunkt des Gebiets gespiegelt; reicht das hinten hinaus, weniger weit. */
  const mirrored = (i) => {
    const edge = near[i];
    const [x, y] = [edge % size, Math.floor(edge / size)];
    const [dx, dy] = [x - (i % size), y - Math.floor(i / size)];
    for (let share = 1; share > 0.05; share /= 2) {
      const [u, v] = [Math.round(x + dx * share), Math.round(y + dy * share)];
      if (u >= 0 && v >= 0 && u < size && v < size && good[v * size + u]) return v * size + u;
    }
    return edge;
  };
  for (let i = 0; i < good.length; i += 1) {
    if (good[i]) continue;
    const from = mirrored(i) * 4;
    for (let k = 0; k < 3; k += 1) data[i * 4 + k] = data[from + k];
    data[i * 4 + 3] = 255;
  }
  return sum.map((value) => value / found / 255);
}

const loadTile = (url, signal) =>
  new Promise((resolve) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    signal?.addEventListener('abort', () => {
      image.src = '';
      resolve(null);
    }, { once: true });
    image.src = url;
  });

/**
 * @param {object} options
 * @param {{originX, originY, width, height, res}} options.box Gitter der Rechnung
 * @param {Float32Array} options.scar Dicke der Abbruchmasse je Zelle
 * @param {(x: number, y: number) => number[]} options.inverse Koordinaten → Länge, Breite
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{size: number, box: number[], data: Uint8ClampedArray, mean: number[]}|null>}
 *   `box`: [xMin, yMin, xMax, yMax]; null ohne Luftbild (Ausland, kein Netz)
 */
export async function loadReleasePhoto({ box: { originX, originY, width, res }, scar, inverse, signal }) {
  let [c0, r0, c1, r1] = [Infinity, Infinity, -1, -1];
  for (let i = 0; i < scar.length; i += 1) {
    if (!(scar[i] > 0)) continue;
    const row = Math.floor(i / width);
    const col = i - row * width;
    [c0, r0, c1, r1] = [Math.min(c0, col), Math.min(r0, row), Math.max(c1, col), Math.max(r1, row)];
  }
  if (c1 < 0) return null;
  const box = [originX + c0 * res, originY - (r1 + 1) * res, originX + (c1 + 1) * res, originY - r0 * res];
  const [spanX, spanY] = [box[2] - box[0], box[3] - box[1]];
  // Länge und Breite an Stützstellen, dazwischen linear.
  const nodes = [];
  for (let j = 0; j <= NODES; j += 1) for (let i = 0; i <= NODES; i += 1) nodes.push(inverse(box[0] + (spanX * i) / NODES, box[3] - (spanY * j) / NODES));
  const lons = nodes.map((p) => p[0]);
  const lats = nodes.map((p) => p[1]);
  const { z, left, top, cols, rows } = photoTiles([Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)], Math.max(spanX, spanY));
  const canvas = document.createElement('canvas');
  canvas.width = cols * TILE;
  canvas.height = rows * TILE;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  await Promise.all(
    Array.from({ length: cols * rows }, async (_, n) => {
      const [col, row] = [n % cols, Math.floor(n / cols)];
      const image = await loadTile(`${URL_ROOT}/${z}/${left + col}/${top + row}.jpeg`, signal);
      if (image) context.drawImage(image, col * TILE, row * TILE);
    }),
  );
  if (signal?.aborted) return null;
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const places = nodes.map(([lon, lat]) => {
    const [x, y] = mercatorPixel(lat, lon, z);
    return [x - left * TILE, y - top * TILE];
  });
  const data = new Uint8ClampedArray(PHOTO * PHOTO * 4);
  for (let row = 0; row < PHOTO; row += 1) {
    const fy = ((row + 0.5) / PHOTO) * NODES;
    const j = Math.floor(fy);
    const v = fy - j;
    for (let col = 0; col < PHOTO; col += 1) {
      const fx = ((col + 0.5) / PHOTO) * NODES;
      const i = Math.floor(fx);
      const u = fx - i;
      const n = j * (NODES + 1) + i;
      const at = (axis) => (places[n][axis] * (1 - u) + places[n + 1][axis] * u) * (1 - v) + (places[n + NODES + 1][axis] * (1 - u) + places[n + NODES + 2][axis] * u) * v;
      // Bilinear zwischen den vier Bildpunkten.
      const px = Math.max(0, Math.min(canvas.width - 1.001, at(0) - 0.5));
      const py = Math.max(0, Math.min(canvas.height - 1.001, at(1) - 0.5));
      const [x, y] = [Math.floor(px), Math.floor(py)];
      const [a, b] = [px - x, py - y];
      const p = (y * canvas.width + x) * 4;
      const q = p + canvas.width * 4;
      const o = (row * PHOTO + col) * 4;
      if (!pixels[p + 3] || !pixels[p + 7] || !pixels[q + 3] || !pixels[q + 7]) continue;
      for (let k = 0; k < 3; k += 1) data[o + k] = (pixels[p + k] * (1 - a) + pixels[p + 4 + k] * a) * (1 - b) + (pixels[q + k] * (1 - a) + pixels[q + 4 + k] * a) * b;
      data[o + 3] = 255;
    }
  }
  const mean = keepInside(data, PHOTO, (i) => {
    const row = Math.floor(i / PHOTO);
    const c = c0 + Math.floor((((i - row * PHOTO + 0.5) / PHOTO) * spanX) / res);
    const r = r0 + Math.floor((((row + 0.5) / PHOTO) * spanY) / res);
    return scar[r * width + c] > 0;
  });
  return mean ? { size: PHOTO, box, data, mean } : null;
}
