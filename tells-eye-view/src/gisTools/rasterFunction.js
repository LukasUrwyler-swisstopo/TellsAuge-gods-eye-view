import { mercatorTileBounds, mercatorTileLattice } from '../data/lv95.js';
import { cogBox, gridFromBand } from '../data/cogBands.js';
import { PLAUSIBLE_HEIGHTS } from '../data/cogReader.js';
import { metresPerDegree } from '../data/rasterGrid.js';
import { crsSync, transformBox } from '../data/crsRegistry.js';
import { createBandTileCache, needsZoom, tooCoarse } from '../import/styledRaster.js';
import { chooseCogLevel } from '../layers/swissSpecialFlights/model.js';
import { maskGrid } from './rasterSources.js';
import { terrainDerivative } from './terrain.js';
import { pointInRing } from './zonal.js';

/**
 * @file Dynamische Raster-Funktion (wie die Raster Functions in ArcGIS):
 * Hillshade, Neigung und Exposition werden nicht vorab für ein Gebiet
 * gerechnet, sondern je Kachel aus dem Eingangsraster, das gerade gebraucht
 * wird: für die Anzeige aus der passenden Übersichtsstufe des COG (beim
 * Hineinzoomen bis zur vollen Auflösung, z.B. 0.5 m), für den Export
 * blockweise in voller Auflösung. So geht jede Ausdehnung bis zum ganzen
 * Eingangsraster. Je Block bzw. Kachel 1 Zelle Rand für das 3×3-Fenster.
 * @module gisTools/rasterFunction
 */

const TILE = 256;
const MAX_COG_TILES = 16;

/**
 * @param {{cog: object, crs: object, band?: number, fetchImpl: Function}} source Eingangsraster (COG)
 * @param {{mode: string, azimuth?: number, altitude?: number, zFactor?: number, multidirectional?: boolean}} params
 * @param {{clip?: number[], ring?: number[][]}} [options] `clip`: Ausdehnung in WGS 84 (sonst das
 *   ganze Raster), `ring`: Maske in WGS 84 (nur Zellen darin)
 */
export function createTerrainFunction(source, params, { clip = null, ring = null } = {}) {
  const { cog, crs, band = 0, fetchImpl } = source;
  const tiles = createBandTileCache(cog, fetchImpl, 512);
  const own = cogBox(cog);
  const wgs = crsSync(4326);
  const full = transformBox(own, crs, wgs);
  const bbox = clip && full ? [Math.max(full[0], clip[0]), Math.max(full[1], clip[1]), Math.min(full[2], clip[2]), Math.min(full[3], clip[3])] : full;
  const clipBox = clip ? transformBox(bbox, wgs, crs) : own;
  const { valid = null, heights = false } = params;
  const hidden = (v) => (heights && (v < PLAUSIBLE_HEIGHTS[0] || v > PLAUSIBLE_HEIGHTS[1])) || (valid !== null && ((valid[0] !== null && v < valid[0]) || (valid[1] !== null && v > valid[1])));
  const maskIn = (system) => ring?.map(([lon, lat]) => system.forward(lon, lat)) ?? null;
  const ownMask = maskIn(crs);
  /** Zellgrösse in Metern [Ost-West, Nord-Süd] je Zeile; `top`: Oberkante der Zeile 0. */
  const cellSizeOf = (system, top, sx, sy) => (row) => {
    if (!system.geographic) return [sx, sy];
    const [mx, my] = metresPerDegree(top - (row + 0.5) * sy);
    return [sx * mx, sy * my];
  };

  /** Werte eines Fensters einer COG-Stufe (Spalten c0…c1, Zeilen r0…r1, mit Rand). */
  async function window(levelIndex, c0, r0, c1, r1) {
    const level = cog.levels[levelIndex];
    const width = c1 - c0 + 1;
    const height = r1 - r0 + 1;
    const values = new Float32Array(width * height).fill(Number.NaN);
    const tx0 = Math.max(0, Math.floor(c0 / level.tileWidth));
    const tx1 = Math.min(Math.ceil(level.width / level.tileWidth) - 1, Math.floor(c1 / level.tileWidth));
    const ty0 = Math.max(0, Math.floor(r0 / level.tileHeight));
    const ty1 = Math.min(Math.ceil(level.height / level.tileHeight) - 1, Math.floor(r1 / level.tileHeight));
    const jobs = [];
    for (let ty = ty0; ty <= ty1; ty += 1) for (let tx = tx0; tx <= tx1; tx += 1) jobs.push(tiles(levelIndex, tx, ty, band).then((data) => ({ tx, ty, data })));
    for (const { tx, ty, data } of await Promise.all(jobs)) {
      if (!data) continue;
      for (let y = 0; y < level.tileHeight; y += 1) {
        const row = ty * level.tileHeight + y - r0;
        if (row < 0 || row >= height) continue;
        for (let x = 0; x < level.tileWidth; x += 1) {
          const col = tx * level.tileWidth + x - c0;
          if (col < 0 || col >= width) continue;
          const v = data[y * level.tileWidth + x];
          if (!hidden(v)) values[row * width + col] = v;
        }
      }
    }
    return { values, width, height };
  }

  /** Eine Web-Mercator-Kachel: abgeleitete Werte je Pixel (NaN = nichts). */
  async function tileValues(x, y, level) {
    const bounds = mercatorTileBounds(x, y, level);
    if (!bbox || bounds[0] > bbox[2] || bounds[2] < bbox[0] || bounds[1] > bbox[3] || bounds[3] < bbox[1]) return null;
    const lattice = mercatorTileLattice(x, y, level, TILE, 8, crs.forward);
    if (lattice.eastMin > clipBox[2] || lattice.eastMax < clipBox[0] || lattice.northMin > clipBox[3] || lattice.northMax < clipBox[1]) return null;
    let levelIndex = chooseCogLevel(cog.levels, (lattice.eastMax - lattice.eastMin) / TILE);
    let span = null;
    let count = 0;
    for (; levelIndex < cog.levels.length; levelIndex += 1) {
      const stage = cog.levels[levelIndex];
      const sy = stage.pixelSizeY ?? stage.pixelSize;
      const c0 = Math.floor((Math.max(own[0], lattice.eastMin) - cog.originX) / stage.pixelSize) - 1;
      const c1 = Math.floor((Math.min(own[2], lattice.eastMax) - cog.originX) / stage.pixelSize) + 1;
      const r0 = Math.floor((cog.originY - Math.min(own[3], lattice.northMax)) / sy) - 1;
      const r1 = Math.floor((cog.originY - Math.max(own[1], lattice.northMin)) / sy) + 1;
      span = { stage, sy, c0, c1, r0, r1 };
      count = (Math.floor(c1 / stage.tileWidth) - Math.floor(c0 / stage.tileWidth) + 1) * (Math.floor(r1 / stage.tileHeight) - Math.floor(r0 / stage.tileHeight) + 1);
      if (count <= MAX_COG_TILES || levelIndex === cog.levels.length - 1) break;
    }
    const { stage, sy, c0, c1, r0, r1 } = span;
    if (c1 < c0 || r1 < r0) return null;
    if (needsZoom(cog) && tooCoarse(stage, (lattice.eastMax - lattice.eastMin) / TILE)) return null;
    const win = await window(levelIndex, c0, r0, c1, r1);
    const derived = terrainDerivative({ values: win.values, width: win.width, height: win.height, cellSize: cellSizeOf(crs, cog.originY - r0 * sy, stage.pixelSize, sy) }, params);
    const { step, nodes, eastAt, northAt } = lattice;
    const out = new Float32Array(TILE * TILE).fill(Number.NaN);
    let any = false;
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
        if (e < clipBox[0] || e > clipBox[2] || n < clipBox[1] || n > clipBox[3] || (ownMask && !pointInRing(e, n, ownMask))) continue;
        const col = Math.floor((e - cog.originX) / stage.pixelSize) - c0;
        const row = Math.floor((cog.originY - n) / sy) - r0;
        if (col < 0 || row < 0 || col >= win.width || row >= win.height) continue;
        const v = derived[row * win.width + col];
        if (Number.isFinite(v)) {
          out[py * TILE + px] = v;
          any = true;
        }
      }
    }
    return any ? out : null;
  }

  /**
   * Ein Block in voller Auflösung im System `target` (Export), mit 1 Zelle
   * Rand für das Fenster, der danach wegfällt.
   * @param {{originX, originY, width, height, res}} block
   */
  async function computeBlock(block, target, { signal } = {}) {
    const margin = { originX: block.originX - block.res, originY: block.originY + block.res, width: block.width + 2, height: block.height + 2, res: block.res };
    const box = [margin.originX, margin.originY - margin.height * margin.res, margin.originX + margin.width * margin.res, margin.originY];
    let values;
    try {
      ({ values } = await gridFromBand({ cog, crs, band }, target, box, margin.res, { fetchImpl, signal, grid: margin, maxCells: Infinity, heights }));
    } catch (error) {
      if (error?.code === 'no-data') return new Float32Array(block.width * block.height).fill(Number.NaN);
      throw error;
    }
    if (valid) for (let i = 0; i < values.length; i += 1) if (hidden(values[i])) values[i] = Number.NaN;
    const derived = terrainDerivative({ values, width: margin.width, height: margin.height, cellSize: cellSizeOf(target, margin.originY, margin.res, margin.res) }, params);
    const out = new Float32Array(block.width * block.height);
    for (let row = 0; row < block.height; row += 1) out.set(derived.subarray((row + 1) * margin.width + 1, (row + 1) * margin.width + 1 + block.width), row * block.width);
    const mask = maskIn(target);
    return mask ? maskGrid({ ...block, values: out }, { maskRing: mask }).values : out;
  }

  /** Info-XYZ: der Wert der Funktion an (x, y) im System des Eingangs (volle Auflösung). */
  async function valueAt(x, y) {
    const stage = cog.levels[0];
    const sy = stage.pixelSizeY ?? stage.pixelSize;
    const col = Math.floor((x - cog.originX) / stage.pixelSize);
    const row = Math.floor((cog.originY - y) / sy);
    if (col < 0 || row < 0 || col >= stage.width || row >= stage.height) return null;
    if (x < clipBox[0] || x > clipBox[2] || y < clipBox[1] || y > clipBox[3] || (ownMask && !pointInRing(x, y, ownMask))) return null;
    const win = await window(0, col - 1, row - 1, col + 1, row + 1);
    const derived = terrainDerivative({ values: win.values, width: 3, height: 3, cellSize: cellSizeOf(crs, cog.originY - (row - 1) * sy, stage.pixelSize, sy) }, params);
    return derived[4];
  }

  return {
    crs,
    bbox,
    valueAt,
    /** Natürliche Zellgrösse des Eingangs (Einheit seines Systems). */
    nativeRes: cog.pixelSize,
    /** Obere linke Ecke des Eingangs: der Export liegt auf seinem Gitter. */
    origin: [cog.originX, cog.originY],
    /** Ausdehnung im System des Eingangs (Export "Ganzer Layer"). */
    box: clipBox,
    tileValues,
    computeBlock,
  };
}
