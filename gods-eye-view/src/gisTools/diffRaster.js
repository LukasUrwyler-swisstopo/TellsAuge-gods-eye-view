import { DIFF_CLASS_BREAKS, diffColor, diffLegend } from '../geoprocessing/dsmDiffLayer.js';
import { formatNumber } from '../i18n/index.js';
import { ringBbox } from './zonal.js';

/**
 * @file DSM-DIFF der Zonenstatistik: sammelt die Differenz-Blöcke (Input −
 * Bezug) innerhalb der Fläche zu einem Raster, ohne die Quellen ein zweites
 * Mal zu lesen, für die Karte im Bericht und für den Layer "DSM-DIFF".
 *
 * Hat das Gebiet mehr Zellen als erlaubt, wird auf ein ganzzahliges
 * Vielfaches der Zellgrösse gemittelt (Mittel der Zellen mit Daten, wie
 * `gdalwarp -r average`); die Kennzahlen rechnet zonal.js davon unabhängig
 * in voller Auflösung.
 * @module gisTools/diffRaster
 */

/** Spalten je Zeile, deren Zellmitte im Ring liegt: [von, bis) (wie pointInRing). */
function rowSpans(ring, y, originX, res, width) {
  const xs = [];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y) xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
  }
  xs.sort((a, b) => a - b);
  const column = (x) => Math.min(width, Math.max(0, Math.ceil((x - originX) / res - 0.5)));
  const spans = [];
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const from = column(xs[i]);
    const to = column(xs[i + 1]);
    if (to > from) spans.push([from, to]);
  }
  return spans;
}

/**
 * @param {{ring: number[][], res: number, maxCells: number, maxSide?: number}} options
 *   `ring` im System der Blöcke, `res` ihre Zellgrösse.
 */
export function createDiffCollector({ ring, res, maxCells, maxSide = Infinity }) {
  const [minX, minY, maxX, maxY] = ringBbox(ring);
  const sideOf = (length, k) => Math.ceil(length / (k * res)) + 1;
  let factor = 1;
  while (
    sideOf(maxX - minX, factor) * sideOf(maxY - minY, factor) > maxCells ||
    Math.max(sideOf(maxX - minX, factor), sideOf(maxY - minY, factor)) > maxSide
  )
    factor += 1;
  const cell = factor * res;
  let grid = null;
  let counts = null;

  /** Gitter am ersten Block ausrichten: seine Zellen bleiben ganz. */
  function start(block) {
    const originX = block.originX - Math.ceil((block.originX - minX) / res - 1e-6) * res;
    const originY = block.originY + Math.ceil((maxY - block.originY) / res - 1e-6) * res;
    const width = Math.max(1, Math.ceil((maxX - originX) / cell - 1e-6));
    const height = Math.max(1, Math.ceil((originY - minY) / cell - 1e-6));
    grid = { originX, originY, width, height, res: cell, values: new Float32Array(width * height).fill(NaN) };
    if (factor > 1) counts = new Uint32Array(width * height);
  }

  return {
    factor,
    /** Einen Block mit Differenzwerten hinzunehmen (NaN = keine Daten). */
    add(block) {
      if (!grid) start(block);
      const colOffset = Math.round((block.originX - grid.originX) / res);
      const rowOffset = Math.round((grid.originY - block.originY) / res);
      for (let row = 0; row < block.height; row += 1) {
        const targetRow = Math.floor((row + rowOffset) / factor);
        if (targetRow < 0 || targetRow >= grid.height) continue;
        for (const [from, to] of rowSpans(ring, block.originY - (row + 0.5) * res, block.originX, res, block.width))
          for (let col = from; col < to; col += 1) {
            const value = block.values[row * block.width + col];
            if (value !== value) continue;
            const targetCol = Math.floor((col + colOffset) / factor);
            if (targetCol < 0 || targetCol >= grid.width) continue;
            const i = targetRow * grid.width + targetCol;
            if (!counts) grid.values[i] = value;
            else {
              // Laufendes Mittel: ohne zweites Raster für die Summen.
              counts[i] += 1;
              grid.values[i] = counts[i] === 1 ? value : grid.values[i] + (value - grid.values[i]) / counts[i];
            }
          }
      }
    },
    /** Das Raster, oder null ohne Block. */
    result: () => grid,
  };
}

/** Ausdehnung eines Rasters [Emin, Nmin, Emax, Nmax]. */
export const gridExtent = ({ originX, originY, width, height, res }) => [originX, originY - height * res, originX + width * res, originY];

/** Das Raster in den Farben des Layers DSM-DIFF (RGBA; |Δh| < 1 m durchsichtig). */
export function diffRgba({ width, height, values }) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < values.length; i += 1) {
    const color = diffColor(values[i]);
    if (!color) continue;
    rgba.set(color, i * 4);
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

/** Das Raster als PNG (data:-Adresse) für Pop-up und PDF; null ohne Canvas. */
export function diffImage(grid) {
  const canvas = globalThis.document?.createElement?.('canvas');
  const context = canvas?.getContext?.('2d');
  if (!context) return null;
  canvas.width = grid.width;
  canvas.height = grid.height;
  const image = context.createImageData(grid.width, grid.height);
  image.data.set(diffRgba(grid));
  context.putImageData(image, 0, 0);
  return canvas.toDataURL('image/png');
}

/** Legende als Farbstreifen: Farbfelder und dazwischen die Klassengrenzen (m). */
export function diffLegendStrip() {
  const n = (value) => formatNumber(value);
  return {
    cells: diffLegend().map(({ color, label }) => ({ color, label })),
    breaks: [...[...DIFF_CLASS_BREAKS].reverse().map((value) => `−${n(value)}`), ...DIFF_CLASS_BREAKS.map((value) => `+${n(value)}`)],
  };
}
