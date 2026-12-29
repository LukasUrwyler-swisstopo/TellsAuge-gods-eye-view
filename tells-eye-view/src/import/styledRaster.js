import * as Cesium from 'cesium';
import { WEB_MERCATOR } from '../data/webMercatorScheme.js';
import { mercatorTileBounds, mercatorTileLattice } from '../data/lv95.js';
import { bandCount, bandStats, cogBox, readBandTile, typeRange } from '../data/cogBands.js';
import { rampRgb } from '../data/colorRamps.js';
import { MEASURE_STYLES } from './heightRaster.js';
import { chooseCogLevel } from '../layers/swissSpecialFlights/model.js';

/**
 * @file Darstellung importierter Raster (jedes Koordinatensystem, 8/16/32
 * Bit, ein oder mehrere Bänder) als Cesium-Imagery mit einer Symbolisierung
 * wie in ArcGIS Pro: RGB-Komposit aus drei Bändern oder ein Band mit
 * Farbverlauf; Streckung (keine, Min–Max, 2–98 %, ±2σ, eigene Werte), DRA
 * (Streckung aus dem Kartenausschnitt), Gamma, Helligkeit, Kontrast.
 * Gemalt wird in Web-Mercator-Kacheln: Knoten alle 8 Pixel streng in das
 * System des Rasters gerechnet, dazwischen bilinear (wie die
 * Spezialbefliegungen, rasterLayer.js).
 * @module import/styledRaster
 */

const TILE = 256;
const MAX_COG_TILES = 16;
const FLAT_RGB = [176, 176, 176];
export const STRETCHES = Object.freeze(['none', 'minmax', 'percent', 'stddev', 'custom']);

/**
 * Die Vorgabe-Symbolisierung eines Rasters.
 * @param {object} cog geöffnetes COG
 * @param {{heights?: boolean, measure?: string|null}} [options] `measure`:
 *   Exposition und Neigung mit festem Bereich (heightRaster.js MEASURE_STYLES)
 */
export function defaultStyle(cog, { heights = false, measure = null } = {}) {
  const bands = bandCount(cog);
  const eightBit = cog.bits === 8;
  if (bands >= 3)
    return { mode: 'rgb', bands: [0, 1, 2], stretch: eightBit ? 'none' : 'percent', min: [], max: [], gamma: 1, brightness: 0, contrast: 0, ramp: 'gray', invert: false, dra: false };
  const fixed = eightBit ? null : MEASURE_STYLES[measure];
  const palette = cog.palette && bands === 1;
  return {
    mode: 'single',
    bands: [0],
    stretch: fixed ? 'custom' : eightBit ? 'none' : 'percent',
    ...(fixed ? { custom: [[...fixed.range]] } : {}),
    min: [],
    max: [],
    gamma: 1,
    brightness: 0,
    contrast: 0,
    ramp: palette ? 'palette' : fixed ? fixed.ramp : heights ? 'height' : 'gray',
    invert: fixed?.invert ?? false,
    dra: false,
  };
}

/** Die Bänder, die eine Symbolisierung braucht. */
export const styleBands = (style) => (style.mode === 'rgb' ? style.bands.slice(0, 3) : [style.bands[0] ?? 0]);

/**
 * Min/Max je Kanal aus den Kennzahlen eines Bands nach der Streckung.
 * @returns {[number, number]}
 */
export function stretchRange(stats, stretch, range = null, custom = null) {
  if (stretch === 'custom' && custom && Number.isFinite(custom[0]) && Number.isFinite(custom[1]) && custom[1] > custom[0]) return custom;
  if (stretch === 'none' && range) return range;
  if (!stats) return range || [0, 1];
  if (stretch === 'percent') return stats.p98 > stats.p2 ? [stats.p2, stats.p98] : [stats.min, stats.max];
  if (stretch === 'stddev') return [Math.max(stats.min, stats.mean - 2 * stats.std), Math.min(stats.max, stats.mean + 2 * stats.std)];
  return stats.max > stats.min ? [stats.min, stats.max] : [stats.min, stats.min + 1];
}

/**
 * Löst die Streckung einer Symbolisierung auf (Kennzahlen einmal je Band
 * und Gebiet): gibt eine Kopie mit `min`/`max` je Kanal zurück.
 * @param {{box?: number[], cache?: Map, fetchImpl?: Function}} [options]
 *   `box` (System des Rasters): DRA-Ausschnitt.
 */
export async function resolveStyle(cog, style, { box = null, cache = new Map(), fetchImpl } = {}) {
  const bands = styleBands(style);
  const range = typeRange(cog);
  const min = [];
  const max = [];
  for (let k = 0; k < bands.length; k += 1) {
    let stats = null;
    if (!(style.stretch === 'none' && range) && style.stretch !== 'custom') {
      const key = `${bands[k]}|${box ? box.map((v) => Math.round(v * 1000) / 1000).join(',') : 'all'}`;
      if (!cache.has(key)) cache.set(key, bandStats(cog, bands[k], { box, fetchImpl }).catch(() => null));
      stats = await cache.get(key);
    }
    const [lo, hi] = stretchRange(stats, style.stretch, range, style.custom?.[k] ?? style.custom?.[0] ?? null);
    min.push(lo);
    max.push(hi);
  }
  return { ...style, min, max };
}

/** Ein Wert → 0…1 nach Streckung, Kontrast, Helligkeit und Gamma. */
export function toneValue(value, lo, hi, { gamma = 1, brightness = 0, contrast = 0 } = {}) {
  let t = (value - lo) / (hi - lo || 1);
  t = (t - 0.5) * (1 + contrast / 100) + 0.5 + brightness / 100;
  t = Math.min(1, Math.max(0, t));
  return gamma !== 1 ? t ** (1 / gamma) : t;
}

/** So viele Kacheln bleiben je Import geladen. */
const TILE_CACHE = 384;

/**
 * Grosse Datei ohne (genügend) Übersichtsstufen: Schon die gröbste Stufe hat
 * mehr Kacheln, als Platz haben. Ganz herausgezoomt läse der Browser die ganze
 * Datei, immer wieder, und bliebe hängen; sie erscheint darum erst beim
 * Hineinzoomen. Beispiel: swissALTI3D des Swiss Data Cube (14848 × 14848 Pixel).
 */
export function needsZoom(cog) {
  const last = cog?.levels?.at(-1);
  return Boolean(last) && Math.ceil(last.width / last.tileWidth) * Math.ceil(last.height / last.tileHeight) > TILE_CACHE;
}

/** So viele COG-Kacheln liest eine Kartenkachel höchstens, wenn es keine gröbere Stufe gibt. */
const MAX_FULL_TILES = 36;
/**
 * Ist die Zoomstufe für eine Datei ohne Übersichtsstufen zu grob? Massgebend
 * ist die Grösse der Kartenkachel, nicht wie viele COG-Kacheln gerade sie
 * trifft: Sonst fehlten mitten im Bild einzelne Kartenkacheln.
 * @param {object} stage gröbste Stufe
 * @param {number} tilePixel Pixelgrösse der Kartenkachel im System des Rasters
 */
export function tooCoarse(stage, tilePixel) {
  // Mosaik aus vielen Dateien (data/swissHeightMosaic.js): eigene Grenze.
  if (stage.coarsestMapTile) return tilePixel * TILE > stage.coarsestMapTile;
  const count = (size, pixel) => Math.ceil((tilePixel * TILE) / (size * pixel)) + 1;
  return count(stage.tileWidth, stage.pixelSize) * count(stage.tileHeight, stage.pixelSizeY ?? stage.pixelSize) > MAX_FULL_TILES;
}

/** Kacheln je Band, einmal geladen (über alle Darstellungen eines Imports). */
export function createBandTileCache(cog, fetchImpl, limit = TILE_CACHE) {
  const tiles = new Map();
  return (levelIndex, tx, ty, band) => {
    const key = `${levelIndex}|${tx}|${ty}|${band}`;
    if (tiles.has(key)) {
      const hit = tiles.get(key);
      tiles.delete(key);
      tiles.set(key, hit);
      return hit;
    }
    const pending = readBandTile(cog, levelIndex, tx, ty, band, { fetchImpl }).catch(() => null);
    tiles.set(key, pending);
    if (tiles.size > limit) tiles.delete(tiles.keys().next().value);
    return pending;
  };
}

/**
 * Eine Web-Mercator-Kachel als RGBA, oder null (nichts zu sehen).
 * @param {{cog, crs, style, tiles, bbox}} source `style` mit aufgelösten min/max.
 */
export async function paintStyledTile({ cog, crs, style, tiles, bbox }, x, y, level) {
  const bounds = mercatorTileBounds(x, y, level);
  if (bbox && (bounds[0] > bbox[2] || bounds[2] < bbox[0] || bounds[1] > bbox[3] || bounds[3] < bbox[1])) return null;
  const lattice = mercatorTileLattice(x, y, level, TILE, 8, crs.forward);
  const box = cogBox(cog);
  if (lattice.eastMin > box[2] || lattice.eastMax < box[0] || lattice.northMin > box[3] || lattice.northMax < box[1]) return null;
  const tilePixel = (lattice.eastMax - lattice.eastMin) / TILE;
  // Stufe passend zur Kachel; bei zu vielen COG-Kacheln gröber.
  let levelIndex = chooseCogLevel(cog.levels, tilePixel);
  let window = null;
  for (; levelIndex < cog.levels.length; levelIndex += 1) {
    const stage = cog.levels[levelIndex];
    const sy = stage.pixelSizeY ?? stage.pixelSize;
    const across = Math.ceil(stage.width / stage.tileWidth);
    const down = Math.ceil(stage.height / stage.tileHeight);
    const tx0 = Math.max(0, Math.floor((Math.max(box[0], lattice.eastMin) - cog.originX) / stage.pixelSize / stage.tileWidth));
    const tx1 = Math.min(across - 1, Math.floor((Math.min(box[2], lattice.eastMax) - cog.originX) / stage.pixelSize / stage.tileWidth));
    const ty0 = Math.max(0, Math.floor((cog.originY - Math.min(box[3], lattice.northMax)) / sy / stage.tileHeight));
    const ty1 = Math.min(down - 1, Math.floor((cog.originY - Math.max(box[1], lattice.northMin)) / sy / stage.tileHeight));
    window = { stage, sy, tx0, tx1, ty0, ty1 };
    if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) <= MAX_COG_TILES || levelIndex === cog.levels.length - 1) break;
  }
  const { stage, sy, tx0, tx1, ty0, ty1 } = window;
  if (tx1 < tx0 || ty1 < ty0) return null;
  if (needsZoom(cog) && tooCoarse(stage, tilePixel)) return null;
  const bands = styleBands(style);
  const across = tx1 - tx0 + 1;
  const loaded = await Promise.all(
    bands.map((band) =>
      Promise.all(Array.from({ length: across * (ty1 - ty0 + 1) }, (_, i) => tiles(levelIndex, tx0 + (i % across), ty0 + Math.floor(i / across), band))),
    ),
  );
  const { step, nodes, eastAt, northAt } = lattice;
  const rgba = new Uint8ClampedArray(TILE * TILE * 4);
  const tone = { gamma: style.gamma ?? 1, brightness: style.brightness ?? 0, contrast: style.contrast ?? 0 };
  let painted = false;
  for (let py = 0; py < TILE; py += 1) {
    const r = Math.floor(py / step);
    const fy = (py - r * step) / step;
    for (let px = 0; px < TILE; px += 1) {
      const c = Math.floor(px / step);
      const fx = (px - c * step) / step;
      const i00 = r * nodes + c;
      const i01 = i00 + nodes;
      const e = (eastAt[i00] * (1 - fx) + eastAt[i00 + 1] * fx) * (1 - fy) + (eastAt[i01] * (1 - fx) + eastAt[i01 + 1] * fx) * fy;
      const n = (northAt[i00] * (1 - fx) + northAt[i00 + 1] * fx) * (1 - fy) + (northAt[i01] * (1 - fx) + northAt[i01 + 1] * fx) * fy;
      const col = Math.floor((e - cog.originX) / stage.pixelSize);
      const row = Math.floor((cog.originY - n) / sy);
      if (col < 0 || row < 0 || col >= stage.width || row >= stage.height) continue;
      const tx = Math.floor(col / stage.tileWidth);
      const ty = Math.floor(row / stage.tileHeight);
      if (tx < tx0 || tx > tx1 || ty < ty0 || ty > ty1) continue;
      const slot = (ty - ty0) * across + (tx - tx0);
      const offset = (row - ty * stage.tileHeight) * stage.tileWidth + (col - tx * stage.tileWidth);
      const target = (py * TILE + px) * 4;
      if (style.mode === 'rgb') {
        let ok = true;
        for (let k = 0; k < 3; k += 1) {
          const data = loaded[k][slot];
          const v = data ? data[offset] : Number.NaN;
          if (!Number.isFinite(v) || (cog.noData != null && v === cog.noData)) {
            ok = false;
            break;
          }
          rgba[target + k] = 255 * toneValue(v, style.min[k], style.max[k], tone);
        }
        if (!ok) continue;
      } else {
        const data = loaded[0][slot];
        const v = data ? data[offset] : Number.NaN;
        if (!Number.isFinite(v) || (cog.noData != null && v === cog.noData)) continue;
        // Exposition: ebene Zellen tragen −1 und haben keine Richtung (grau).
        const [cr, cg, cb] = style.ramp === 'palette' && cog.palette ? cog.palette.subarray(v * 3, v * 3 + 3) : style.ramp === 'aspect' && v < 0 ? FLAT_RGB : rampRgb(style.ramp, toneValue(v, style.min[0], style.max[0], tone), style.invert);
        rgba[target] = cr;
        rgba[target + 1] = cg;
        rgba[target + 2] = cb;
      }
      rgba[target + 3] = 255;
      painted = true;
    }
  }
  return painted ? rgba : null;
}

const defaultCanvas = (width, height) => {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

/**
 * Ein Import als Cesium-Imagery-Provider mit fester (aufgelöster)
 * Symbolisierung; eine neue Darstellung = ein neuer Provider (Cesium behält
 * gemalte Kacheln), die geladenen Bandkacheln (`tiles`) bleiben.
 * @param {{cog, crs, style, tiles, bbox: number[], maximumLevel: number, credit?: string, onPainted?: Function, onError?: Function}} options
 */
export function createStyledProvider({ cog, crs, style, tiles, bbox, maximumLevel = 21, credit = 'Import', onPainted, onError, createCanvas = defaultCanvas }) {
  const empty = createCanvas(TILE, TILE);
  // Ohne Kontext käme das Canvas als schwarze statt durchsichtige Textur an.
  empty.getContext('2d');
  return {
    tilingScheme: WEB_MERCATOR,
    rectangle: Cesium.Rectangle.fromDegrees(bbox[0], Math.max(-85, bbox[1]), bbox[2], Math.min(85, bbox[3])),
    tileWidth: TILE,
    tileHeight: TILE,
    minimumLevel: 0,
    maximumLevel,
    tileDiscardPolicy: undefined,
    errorEvent: new Cesium.Event(),
    credit: new Cesium.Credit(credit),
    proxy: undefined,
    hasAlphaChannel: true,
    getTileCredits: () => undefined,
    pickFeatures: () => undefined,
    async requestImage(x, y, level) {
      let rgba = null;
      try {
        rgba = await paintStyledTile({ cog, crs, style, tiles, bbox }, x, y, level);
      } catch (error) {
        onError?.(error);
      }
      if (!rgba) return empty;
      onPainted?.();
      const canvas = createCanvas(TILE, TILE);
      const context = canvas.getContext('2d');
      const pixels = context.createImageData(TILE, TILE);
      pixels.data.set(rgba);
      context.putImageData(pixels, 0, 0);
      return canvas;
    },
  };
}
