import { t } from '../i18n/index.js';
import { crsSync, transformBox, workCrsFor } from '../data/crsRegistry.js';
import { cogBox } from '../data/cogBands.js';
import { gridAnchor, sameRes } from '../data/rasterGrid.js';
import { convertRes } from '../export/exportDialog.js';
import { gridBboxWgs84, loadSourceGrid } from '../gisTools/rasterSources.js';
import { MAX_DIFF_PIXELS, alignedGrid, cogExtent, diffStatistics, intersectBbox } from './dsmDiff.js';

/**
 * @file DSM-Differenz mit importierten oder berechneten Rastern, in jedem
 * Koordinatensystem: beide Raster werden auf ein gemeinsames Gitter im
 * Rechensystem (LV95 in der Schweiz, sonst UTM) bilinear umgerechnet und
 * Zelle für Zelle abgezogen. Zwei LV95-COG rechnet weiterhin dsmDiff.js
 * streifenweise. Höhenbezüge (z.B. EGM96 und LN02) werden nicht umgerechnet.
 * @module geoprocessing/mixedDiff
 */

const lv95 = () => crsSync(2056);

/** Ausdehnung einer Quelle in Grad. */
export function sourceBox(source, cog = null) {
  if (source.kind === 'grid') return gridBboxWgs84(source.grid);
  if (source.kind === 'import') return source.source.bbox;
  return cog ? transformBox(cogExtent(cog), lv95(), crsSync(4326)) : null;
}

/** Ausdehnung einer Quelle im Rechensystem. */
function boxIn(source, cog, work) {
  if (source.kind === 'grid') {
    const { grid } = source;
    return transformBox([grid.originX, grid.originY - grid.height * grid.res, grid.originX + grid.width * grid.res, grid.originY], crsSync(grid.epsg || 2056), work);
  }
  return source.kind === 'import' ? transformBox(cogBox(source.source.cog), source.source.crs, work) : transformBox(cogExtent(cog), lv95(), work);
}

/** Zellgrösse einer Quelle in Metern (Importe in Grad umgerechnet, auf cm gerundet). */
export function sourceRes(source, cog = null) {
  if (source.kind === 'grid') return source.grid.res;
  if (source.kind === 'asset') return cog.pixelSize;
  const { cog: own, crs, bbox } = source.source;
  return crs.geographic ? Math.round(convertRes(own.pixelSize, crs, lv95(), (bbox[1] + bbox[3]) / 2) * 100) / 100 : own.pixelSize;
}

/** Ob dsmDiff.js die Quelle direkt lesen kann: COG in LV95 mit quadratischen Zellen. */
export function lv95Cog(source, cog = null) {
  if (source.kind === 'asset') return cog;
  if (source.kind !== 'import' || source.source.crs.epsg !== 2056) return null;
  const own = source.source.cog;
  return sameRes(own.levels?.[0]?.pixelSizeY ?? own.pixelSize, own.pixelSize) ? own : null;
}

/**
 * Das Rechengebiet zweier Quellen: Überlappung im Rechensystem, auf Wunsch
 * mit dem Ausschnitt `view` (Grad) geschnitten.
 * @param {{source: object, cog?: object}} a
 * @param {{source: object, cog?: object}} b
 * @returns {{work: object, bbox: number[]|null, native: number}}
 */
export function diffArea(a, b, view = null) {
  const native = Math.max(sourceRes(a.source, a.cog), sourceRes(b.source, b.cog));
  const shared = intersectBbox(sourceBox(a.source, a.cog), sourceBox(b.source, b.cog));
  const work = workCrsFor(shared);
  let bbox = shared && intersectBbox(boxIn(a.source, a.cog, work), boxIn(b.source, b.cog, work));
  if (bbox && view) {
    const cut = transformBox(view, crsSync(4326), work);
    bbox = cut && intersectBbox(bbox, cut);
  }
  return { work, bbox, native };
}

/** Quelle A minus Quelle B auf dem Gitter von `diffArea` mit Zellgrösse `res`. */
export async function computeMixedDiff(ctx, { a, b, work, bbox, res, signal, onProgress = () => {} }) {
  // In der Auflösung eines Eingangs im selben System gilt dessen Gitter.
  const own = [a, b]
    .map(({ source, cog }) => (source.kind === 'grid' ? { grid: source.grid, res: source.grid.res, epsg: source.grid.epsg || 2056 } : source.kind === 'import' ? { grid: source.source.cog, res: source.source.cog.pixelSize, epsg: source.source.crs.epsg } : { grid: cog, res: cog.pixelSize, epsg: 2056 }))
    .find((entry) => entry.epsg === work.epsg && sameRes(entry.res, res));
  const { originX, originY, width, height } = alignedGrid(bbox, res, own ? gridAnchor(own.grid, own.res, res) : undefined);
  if (!width || !height) throw new Error(t('The two DSMs do not overlap here'));
  if (width * height > MAX_DIFF_PIXELS) throw new Error(t('The area is too large. Zoom in or choose a larger cell size.'));
  const grid = { originX, originY, width, height, res };
  const shares = [0, 0];
  const load = ({ source }, i) =>
    loadSourceGrid(ctx, source, { work, bbox }, {
      grid,
      edge: 'nan',
      signal,
      onProgress: (share) => {
        shares[i] = share;
        onProgress(((shares[0] + shares[1]) / 2) * 0.95, 'load');
      },
    });
  const [first, second] = await Promise.all([load(a, 0), load(b, 1)]);
  const values = first.values;
  for (let i = 0; i < values.length; i += 1) values[i] -= second.values[i];
  onProgress(1, 'done');
  return { ...grid, epsg: work.epsg, values, stats: diffStatistics(values, res) };
}
