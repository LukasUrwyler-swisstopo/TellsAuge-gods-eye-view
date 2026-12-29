import { rampRgb } from '../../data/colorRamps.js';

/**
 * @file Übersicht der Höhenlayer (gröber als `minLevel`): Dort müsste das
 * Kartenbild Hunderte von 1-km-Dateien lesen. Die Farbe kommt deshalb aus
 * einem groben, weltweiten Geländemodell, die Schattierung aus dem amtlichen
 * Relief des jeweiligen Modells (WMTS swisstopo). So ist der Layer in jedem
 * Massstab nach Höhe eingefärbt; Werkzeuge, Info-XYZ und Export verwenden
 * immer die Originalwerte.
 *
 * Quelle: Terrain Tiles (Mapzen/Tilezen) auf AWS Open Data, Format
 * "terrarium": Höhe = R · 256 + G + B / 256 − 32768 m. Stichprobe gegen
 * swissALTI3D (12.2026, Stufe 13): Median 0 bis 3 m, auf Gletschern 21 m.
 * @module layers/swissHeights/overview
 */

const TILE = 256;
const TERRAIN_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
export const OVERVIEW_CREDIT = 'Terrain Tiles (Mapzen, AWS Open Data)';
const CACHE = 300;

/** Höhen (m) aus den RGBA-Werten einer terrarium-Kachel. */
export function decodeTerrarium(rgba) {
  const heights = new Float32Array(rgba.length / 4);
  for (let i = 0; i < heights.length; i += 1) heights[i] = rgba[i * 4] * 256 + rgba[i * 4 + 1] + rgba[i * 4 + 2] / 256 - 32768;
  return heights;
}

/** Höhenfarbe mal Helligkeit des Reliefs, gleich gemischt wie die Originalhöhen; ohne Relief leer. */
export function overviewRgba(heights, relief, style, [lo, hi]) {
  const lut = Array.from({ length: 256 }, (_, i) => rampRgb(style.ramp, i / 255, style.invert));
  const rgba = new Uint8ClampedArray(heights.length * 4);
  for (let i = 0; i < heights.length; i += 1) {
    const at = i * 4;
    if (!relief[at + 3]) continue;
    const color = lut[Math.max(0, Math.min(255, Math.round(((heights[i] - lo) / (hi - lo || 1)) * 255)))];
    const light = 1 - style.shade + style.shade * Math.min(1.25, (relief[at] / 255) * 1.25);
    for (let band = 0; band < 3; band += 1) rgba[at + band] = color[band] * light;
    rgba[at + 3] = relief[at + 3];
  }
  return rgba;
}

/** Web-Mercator-Kacheln einer Stufe über einem Rechteck in Grad, höchstens `max`. */
export function overviewTiles([west, south, east, north], max = 6) {
  const rowAt = (lat, n) => ((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  for (let level = 13; level >= 0; level -= 1) {
    const n = 2 ** level;
    const box = { x0: ((west + 180) / 360) * n, x1: ((east + 180) / 360) * n, y0: rowAt(north, n), y1: rowAt(south, n) };
    const across = Math.floor(box.x1) - Math.floor(box.x0) + 1;
    const down = Math.floor(box.y1) - Math.floor(box.y0) + 1;
    if (across * down > max) continue;
    return Array.from({ length: across * down }, (_, i) => ({ x: Math.floor(box.x0) + (i % across), y: Math.floor(box.y0) + Math.floor(i / across), level, box }));
  }
  return [];
}

export function createHeightOverview({ relief, fetchImpl, createCanvas }) {
  const cache = new Map();

  async function pixels(url) {
    const response = await fetchImpl(url);
    if (response.status === 400 || response.status === 404 || response.status === 204) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const image = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const context = createCanvas(TILE, TILE).getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    image.close?.();
    return context.getImageData(0, 0, TILE, TILE).data;
  }
  function heightsAt(x, y, level) {
    const key = `${level}/${x}/${y}`;
    let pending = cache.get(key);
    if (!pending) {
      pending = pixels(`${TERRAIN_URL}/${key}.png`).then((data) => data && decodeTerrarium(data));
      cache.set(key, pending);
      pending.catch(() => cache.delete(key));
      if (cache.size > CACHE) cache.delete(cache.keys().next().value);
    }
    return pending;
  }

  return {
    /** Eine Kachel als RGBA, oder null (ausserhalb der Schweiz). */
    async tile(x, y, level, style, range) {
      const [heights, light] = await Promise.all([heightsAt(x, y, level), pixels(`https://wmts.geo.admin.ch/1.0.0/${relief}/default/current/3857/${level}/${x}/${y}.png`)]);
      return heights && light ? overviewRgba(heights, light, style, range) : null;
    },
    /** Tiefste und höchste Höhe in einem Rechteck (Grad), oder null. */
    async range(box) {
      let lo = Infinity;
      let hi = -Infinity;
      await Promise.all(
        overviewTiles(box).map(async ({ x, y, level, box: { x0, x1, y0, y1 } }) => {
          const heights = await heightsAt(x, y, level);
          if (!heights) return;
          const inside = (from, to, at) => [Math.max(0, Math.floor((from - at) * TILE)), Math.min(TILE, Math.ceil((to - at) * TILE))];
          const [c0, c1] = inside(x0, x1, x);
          const [r0, r1] = inside(y0, y1, y);
          for (let row = r0; row < r1; row += 2)
            for (let col = c0; col < c1; col += 2) {
              const value = heights[row * TILE + col];
              if (value < lo) lo = value;
              if (value > hi) hi = value;
            }
        }),
      );
      return hi >= lo ? [lo, hi] : null;
    },
    clear() {
      const count = cache.size;
      cache.clear();
      return count;
    },
  };
}
