import * as Cesium from 'cesium';
import { mercatorTileBounds, mercatorTileLattice } from '../data/lv95.js';
import { LV95_FRAME } from '../data/cloudFrame.js';
import { rampRgb } from '../data/colorRamps.js';
import { readCopcBox, readCopcHeader } from '../layers/swissSpecialFlights/pointCloudLayer.js';
import { IMPORTED_LAYERS_ID } from '../import/importedLayers.js';

/**
 * @file Punktwolken in der 2D-Karte (Draufsicht): je Web-Mercator-Kachel die
 * COPC-Knoten im Kachelgebiet bis zum Punktabstand der Kachel (ausgedünnt,
 * höchstens `MAX_TILE_POINTS`), je Pixel der höchste Punkt, gefärbt im
 * Höhenverlauf der DSM-Raster (tief dunkelgrün bis hoch eisblau, über die
 * Höhen der ganzen Datei). Ab Stufe `MIN_LEVEL`; darunter wären es zu viele
 * Knoten. Die Kacheln gehen wie die anderen Ebenen über `cesiumTileSource`
 * in die 2D-Karte (map2dView.js). Quelle der Punktwolken: die eingeschalteten
 * Punktwolken-Ebenen (Jahr der Zeitachse) und importierte COPC.
 * @module map2d/pointCloud2d
 */

const TILE = 256;
export const MIN_LEVEL = 13;
const MAX_TILE_POINTS = 600_000;

/** Die Punktwolken, die gerade zu sehen sind (Ebenen und Importe). */
export function collectClouds2d(dataManager, wanted = () => true) {
  const clouds = [];
  for (const [id, entry] of dataManager?.layers ?? []) {
    const module = entry?.module;
    if (module?.settingsKind === 'pointcloud' && wanted(id) && dataManager.isEnabled?.(id)) clouds.push(...(module.clouds2d?.() ?? []));
  }
  const imports = dataManager?.layers?.get(IMPORTED_LAYERS_ID)?.module;
  if (imports && wanted(IMPORTED_LAYERS_ID) && dataManager.isEnabled?.(IMPORTED_LAYERS_ID)) for (const cloud of imports.pointClouds?.() ?? []) clouds.push(...(cloud.module.clouds2d?.() ?? []));
  return clouds;
}

/**
 * Affine Abbildung System der Datei (LV95 …) → Pixel einer Kachel aus drei Ecken des Gitters
 * (innerhalb einer Kachel ab Stufe 13 weit unter einem Pixel genau).
 */
export function lv95ToPixel(lattice) {
  const { nodes, step, eastAt, northAt } = lattice;
  const last = nodes - 1;
  const p0 = [eastAt[0], northAt[0]];
  const px = [eastAt[last], northAt[last]];
  const py = [eastAt[last * nodes], northAt[last * nodes]];
  const span = last * step;
  // Pixel (u, v) = A · (e − e0, n − n0); Spalten von A aus den Kantenvektoren.
  const ax = [(px[0] - p0[0]) / span, (px[1] - p0[1]) / span];
  const ay = [(py[0] - p0[0]) / span, (py[1] - p0[1]) / span];
  const det = ax[0] * ay[1] - ay[0] * ax[1];
  return (east, north) => {
    const de = east - p0[0];
    const dn = north - p0[1];
    return [(de * ay[1] - dn * ay[0]) / det + 0.5, (dn * ax[0] - de * ax[1]) / det + 0.5];
  };
}

/**
 * Kachelquelle (Schnittstelle eines Cesium-Imagery-Providers) für die 2D-Karte.
 * @param {{getClouds: () => Array<{id: string, href: string, bbox?: number[], fetchImpl?: Function}>}} options
 */
export function createPointCloud2dProvider({ getClouds, createCanvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }) }) {
  const headers = new Map();
  const headerOf = (cloud) => {
    if (!headers.has(cloud.href))
      headers.set(
        cloud.href,
        readCopcHeader(cloud.href, cloud.fetchImpl).catch((error) => {
          headers.delete(cloud.href);
          throw error;
        }),
      );
    return headers.get(cloud.href);
  };
  return {
    tilingScheme: new Cesium.WebMercatorTilingScheme(),
    tileWidth: TILE,
    tileHeight: TILE,
    minimumLevel: 0,
    maximumLevel: 22,
    credit: undefined,
    async requestImage(x, y, level) {
      if (level < MIN_LEVEL) return null;
      const bounds = mercatorTileBounds(x, y, level);
      const clouds = getClouds().filter((cloud) => !cloud.bbox || !(cloud.bbox[0] > bounds[2] || cloud.bbox[2] < bounds[0] || cloud.bbox[1] > bounds[3] || cloud.bbox[3] < bounds[1]));
      if (!clouds.length) return null;
      const top = new Float32Array(TILE * TILE).fill(-Infinity);
      const scale = new Float32Array(TILE * TILE);
      const spread = level >= 19 ? 1 : 0;
      let any = false;
      for (const cloud of clouds) {
        // Die Kachel im Bezugssystem dieser Datei.
        const lattice = mercatorTileLattice(x, y, level, TILE, 32, (cloud.frame ?? LV95_FRAME).crs.forward);
        const box = [lattice.eastMin, lattice.northMin, lattice.eastMax, lattice.northMax];
        const pixelSize = (lattice.eastMax - lattice.eastMin) / TILE;
        const toPixel = lv95ToPixel(lattice);
        let header;
        try {
          header = await headerOf(cloud);
        } catch {
          continue;
        }
        const zMin = header.min[2];
        const zRange = Math.max(1, header.max[2] - header.min[2]);
        try {
          await readCopcBox(cloud.href, box, {
            spacing: pixelSize,
            maxPoints: MAX_TILE_POINTS,
            thin: true,
            fetchImpl: cloud.fetchImpl,
            onPoints: (xs, ys, zs, cls, count) => {
              for (let i = 0; i < count; i += 1) {
                if (cls[i] === 7 || cls[i] === 18) continue; // Rauschen
                const [u, v] = toPixel(xs[i], ys[i]);
                const cu = Math.floor(u);
                const cv = Math.floor(v);
                for (let dv = -spread; dv <= spread; dv += 1)
                  for (let du = -spread; du <= spread; du += 1) {
                    const pu = cu + du;
                    const pv = cv + dv;
                    if (pu < 0 || pv < 0 || pu >= TILE || pv >= TILE) continue;
                    const k = pv * TILE + pu;
                    if (zs[i] > top[k]) {
                      top[k] = zs[i];
                      scale[k] = (zs[i] - zMin) / zRange;
                      any = true;
                    }
                  }
              }
            },
          });
        } catch (error) {
          if (error?.code !== 'too-many-points') console.warn('[2D] point cloud tile failed:', error);
        }
      }
      if (!any) return null;
      const canvas = createCanvas(TILE, TILE);
      const context = canvas.getContext('2d');
      const image = context.createImageData(TILE, TILE);
      for (let k = 0; k < top.length; k += 1) {
        if (top[k] === -Infinity) continue;
        const [r, g, b] = rampRgb('height', scale[k]);
        image.data[k * 4] = r;
        image.data[k * 4 + 1] = g;
        image.data[k * 4 + 2] = b;
        image.data[k * 4 + 3] = 255;
      }
      context.putImageData(image, 0, 0);
      return canvas;
    },
  };
}
