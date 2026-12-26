import { cogBox, createBandSampler } from '../data/cogBands.js';
import { crsSync } from '../data/crsRegistry.js';
import { bilinearAt } from '../data/rasterGrid.js';

/**
 * @file Höhen eines Rasters (Import, Ergebnis oder Asset, jedes
 * Koordinatensystem) an einzelnen Punkten, für Höhenprofil und
 * Punkt-Zeitreihe: volle Auflösung, bilinear, nur die nötigen Kacheln.
 * @module gisTools/sourceSampler
 */

/**
 * @param {{getCog: Function, fetchImpl: Function}} ctx
 * @param {object} source aus rasterSources.js
 * @param {{lon: number, lat: number}[]} points
 * @returns {Promise<number[]>} NaN = keine Daten
 */
export async function sampleHeights(ctx, source, points, { signal, onProgress = () => {} } = {}) {
  if (source.kind === 'grid') {
    const { grid } = source;
    const crs = crsSync(grid.epsg || 2056);
    const pixel = (c, r) => (c < 0 || r < 0 || c >= grid.width || r >= grid.height ? Number.NaN : grid.values[r * grid.width + c]);
    return points.map(({ lon, lat }) => {
      const [x, y] = crs.forward(lon, lat);
      return bilinearAt(pixel, (x - grid.originX) / grid.res - 0.5, (grid.originY - y) / grid.res - 0.5);
    });
  }
  const { cog, crs, fetchImpl } =
    source.kind === 'asset' ? { cog: await ctx.getCog(source.asset.href), crs: crsSync(2056), fetchImpl: ctx.fetchImpl } : { ...source.source, fetchImpl: source.source.fetchImpl || ctx.fetchImpl };
  const [x0, y0, x1, y1] = cogBox(cog);
  const placed = points.map(({ lon, lat }) => crs.forward(lon, lat));
  const inside = ([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  const sampler = createBandSampler(cog, 0, 0, { fetchImpl, signal });
  await sampler.prefetchAt(placed.filter(inside), (done, total) => onProgress(done / Math.max(1, total)));
  return placed.map((point) => (inside(point) ? sampler.sample(...point) : Number.NaN));
}
